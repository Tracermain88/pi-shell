/**
 * ============================================================
 * 【模块说明】实时流事件遥测状态机（src/utils/liveTelemetryStore.ts）
 * 【核心职责】
 *   1. 在前端内存中维护按 sessionId 隔离的实时遥测账本（LRU 最多保留 5 个会话桶），
 *      彻底杜绝跨会话串味与长时运行内存泄漏；
 *   2. 消费 Pi 原生 JSON/RPC 实时流事件（message_*、tool_execution_*、auto_retry_*、
 *      summarization_retry_*、compaction_*、extension_error、bash_execution_update），
 *      捕获持久化 .jsonl 中缺失的精确 TTFT、思考耗时、工具官方单调耗时与瞬态重试异常；
 *   3. 输出轻量不可变快照（SessionLiveTelemetrySnapshot），供归并引擎与落盘节点精准缝合。
 * ============================================================
 */

import type { PiAgentMessage, PiUsage } from '../types/pi';
import type {
  LiveAssistantTelemetry,
  LiveToolTelemetry,
  LiveTransientEvent,
  SessionLiveTelemetrySnapshot,
} from '../types/trace';

/** 遥测事件调用上下文（支持单测注入确定性时钟与当前锚点） */
export interface TelemetryEventContext {
  /** 当前已落盘的活跃叶子节点 ID，用于将不落盘瞬态事件精准锚定到对应轮次 */
  anchorAfterEntryId?: string | null;
  /** anchorAfterEntryId 的兼容别名 */
  leafId?: string | null;
  /** 单调时钟毫秒数（缺省使用 performance.now()） */
  nowMono?: number;
  /** 挂钟时间戳毫秒数（缺省使用 Date.now()） */
  nowWall?: number;
}

/** 单个会话桶的内部可变状态 */
interface SessionTelemetryBucket {
  sessionId: string;
  version: number;
  activeAssistant: LiveAssistantTelemetry | null;
  /** 当前流式助手的首次内容 delta 单调时钟（用于精确计算生成段 tok/s） */
  activeFirstTokenMono: number | null;
  /** 当前未闭合的思考块开始单调时钟 */
  activeThinkingStartMono: number | null;
  assistantByKey: Record<string, LiveAssistantTelemetry>;
  assistantList: LiveAssistantTelemetry[];
  toolsByCallId: Record<string, LiveToolTelemetry>;
  transientEvents: LiveTransientEvent[];
  /** 每个会话内单调递增的事件序号，用于生成唯一瞬态事件 ID */
  seq: number;
}

const DEFAULT_SESSION_KEY = '__default__';
const MAX_ASSISTANT_HISTORY = 240;
const MAX_TRANSIENT_EVENTS = 160;

/** 跨环境获取高精度单调时钟（浏览器与 Node 均兼容） */
function getNowMono(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override)) return override;
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/** 跨环境获取挂钟时间戳 */
function getNowWall(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override)) return override;
  return Date.now();
}

/** 归一化 sessionId，防止空字符串造成错乱 */
function normalizeSessionId(sessionId?: string | null): string {
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : '';
  return trimmed || DEFAULT_SESSION_KEY;
}

/** 提取锚点 entryId */
function resolveAnchorId(context?: TelemetryEventContext): string | null {
  if (!context) return null;
  if (typeof context.anchorAfterEntryId === 'string' && context.anchorAfterEntryId) {
    return context.anchorAfterEntryId;
  }
  if (typeof context.leafId === 'string' && context.leafId) {
    return context.leafId;
  }
  return null;
}

/** 从工具 partialResult / result 对象中安全提取可读文本 */
function extractToolPayloadText(payload: unknown): string {
  if (typeof payload === 'string') return payload;
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  if (typeof record.text === 'string') return record.text;
  if (typeof record.output === 'string') return record.output;
  if (Array.isArray(record.content)) {
    const parts: string[] = [];
    for (const block of record.content) {
      if (block && typeof block === 'object' && (block as Record<string, unknown>).type === 'text') {
        const t = (block as Record<string, unknown>).text;
        if (typeof t === 'string') parts.push(t);
      }
    }
    return parts.join('\n');
  }
  return '';
}

/** 格式化延迟毫秒为友好中文秒数 */
function formatDelayLabel(delayMs?: number): string {
  if (typeof delayMs !== 'number' || !Number.isFinite(delayMs) || delayMs <= 0) return '';
  if (delayMs < 1000) return `${Math.round(delayMs)}ms`;
  return `${(delayMs / 1000).toFixed(1)}s`;
}

/** 格式化压缩原因中文文案 */
function formatCompactionReason(reason?: string): string {
  switch (reason) {
    case 'manual':
      return '手动触发 (/compact)';
    case 'threshold':
      return '达到上下文阈值自动触发';
    case 'overflow':
      return '上下文溢出紧急恢复';
    default:
      return reason ? `原因: ${reason}` : '自动上下文瘦身';
  }
}

/** 安全提取 Usage 对象 */
function pickUsage(raw: unknown): PiUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as Record<string, unknown>;
  if (
    typeof u.input !== 'number' &&
    typeof u.output !== 'number' &&
    typeof u.totalTokens !== 'number'
  ) {
    return undefined;
  }
  const rawCost = (u.cost && typeof u.cost === 'object' ? u.cost : {}) as Record<string, unknown>;
  return {
    input: typeof u.input === 'number' ? u.input : 0,
    output: typeof u.output === 'number' ? u.output : 0,
    cacheRead: typeof u.cacheRead === 'number' ? u.cacheRead : 0,
    cacheWrite: typeof u.cacheWrite === 'number' ? u.cacheWrite : 0,
    cacheWrite1h: typeof u.cacheWrite1h === 'number' ? u.cacheWrite1h : undefined,
    reasoning: typeof u.reasoning === 'number' ? u.reasoning : undefined,
    totalTokens:
      typeof u.totalTokens === 'number'
        ? u.totalTokens
        : (typeof u.input === 'number' ? u.input : 0) +
          (typeof u.output === 'number' ? u.output : 0) +
          (typeof u.cacheRead === 'number' ? u.cacheRead : 0) +
          (typeof u.cacheWrite === 'number' ? u.cacheWrite : 0),
    cost: {
      input: typeof rawCost.input === 'number' ? rawCost.input : 0,
      output: typeof rawCost.output === 'number' ? rawCost.output : 0,
      cacheRead: typeof rawCost.cacheRead === 'number' ? rawCost.cacheRead : 0,
      cacheWrite: typeof rawCost.cacheWrite === 'number' ? rawCost.cacheWrite : 0,
      total: typeof rawCost.total === 'number' ? rawCost.total : 0,
      totalFromProvider:
        typeof rawCost.totalFromProvider === 'boolean' ? rawCost.totalFromProvider : undefined,
    },
  };
}

/** 创建空会话遥测快照 */
export function createEmptyTelemetrySnapshot(sessionId: string): SessionLiveTelemetrySnapshot {
  return {
    sessionId: normalizeSessionId(sessionId),
    version: 0,
    activeAssistant: null,
    assistantByKey: {},
    assistantList: [],
    toolsByCallId: {},
    transientEvents: [],
  };
}

/**
 * 按 sessionId 隔离的 LRU 实时遥测状态机
 * 默认最多缓存最近 5 个活跃会话桶，超限时自动淘汰最久未访问的会话桶。
 */
export class LiveTelemetryStore {
  private readonly maxSessions: number;
  private readonly buckets = new Map<string, SessionTelemetryBucket>();

  constructor(options?: { maxSessions?: number }) {
    this.maxSessions = Math.max(1, options?.maxSessions ?? 5);
  }

  /** 读取并刷新 LRU 顺序；若不存在则创建新桶并按需淘汰最老桶 */
  private touchBucket(sessionId: string): SessionTelemetryBucket {
    const id = normalizeSessionId(sessionId);
    const existing = this.buckets.get(id);
    if (existing) {
      // 删除后重新插入到 Map 末尾，维持 O(1) LRU 顺序
      this.buckets.delete(id);
      this.buckets.set(id, existing);
      return existing;
    }

    const bucket: SessionTelemetryBucket = {
      sessionId: id,
      version: 0,
      activeAssistant: null,
      activeFirstTokenMono: null,
      activeThinkingStartMono: null,
      assistantByKey: {},
      assistantList: [],
      toolsByCallId: {},
      transientEvents: [],
      seq: 0,
    };
    this.buckets.set(id, bucket);

    // 超过最大会话桶数时，淘汰队头最久未用的会话桶
    while (this.buckets.size > this.maxSessions) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }

    return bucket;
  }

  /** 返回当前 LRU 队列中保留的全部 sessionId（从最老到最新） */
  public getTrackedSessionIds(): string[] {
    return Array.from(this.buckets.keys());
  }

  /** 清理指定会话的内存遥测桶 */
  public clearSession(sessionId: string): void {
    const id = normalizeSessionId(sessionId);
    this.buckets.delete(id);
  }

  /** 清空全部会话桶 */
  public clearAll(): void {
    this.buckets.clear();
  }

  /** 获取指定会话的不可变遥测快照（无记录时返回稳定空快照，不额外建桶占 LRU 名额） */
  public getSnapshot(sessionId: string): SessionLiveTelemetrySnapshot {
    const id = normalizeSessionId(sessionId);
    const bucket = this.buckets.get(id);
    if (!bucket) {
      return createEmptyTelemetrySnapshot(id);
    }
    // 访问已有桶时刷新其 LRU 活跃度
    this.buckets.delete(id);
    this.buckets.set(id, bucket);

    return {
      sessionId: bucket.sessionId,
      version: bucket.version,
      activeAssistant: bucket.activeAssistant ? { ...bucket.activeAssistant } : null,
      assistantByKey: { ...bucket.assistantByKey },
      assistantList: bucket.assistantList.slice(),
      toolsByCallId: { ...bucket.toolsByCallId },
      transientEvents: bucket.transientEvents.slice(),
    };
  }

  /** 1. 消费 message_start 事件 */
  public onMessageStart(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const msg = event.message as PiAgentMessage | undefined;
    if (!msg || msg.role !== 'assistant') return;

    const bucket = this.touchBucket(sessionId);
    const nowMono = getNowMono(context?.nowMono);
    const nowWall = getNowWall(context?.nowWall);
    const anchorId = resolveAnchorId(context);
    const key =
      typeof msg.responseId === 'string' && msg.responseId
        ? msg.responseId
        : `ts:${typeof msg.timestamp === 'number' ? msg.timestamp : nowWall}`;

    bucket.activeAssistant = {
      key,
      startMono: nowMono,
      wallTimestamp: nowWall,
      messageTimestamp: typeof msg.timestamp === 'number' ? msg.timestamp : undefined,
      ttftMs: null,
      thinkingDurationMs: 0,
      generationDurationMs: 0,
      tokensPerSecond: null,
      streamCharCount: 0,
      isStreaming: true,
      responseId: typeof msg.responseId === 'string' && msg.responseId ? msg.responseId : undefined,
      model: typeof msg.model === 'string' ? msg.model : undefined,
      usage: pickUsage(msg.usage),
      anchorAfterEntryId: anchorId,
    };
    bucket.activeFirstTokenMono = null;
    bucket.activeThinkingStartMono = null;
    bucket.version += 1;
  }

  /** 2. 消费 message_update 流式增量事件 */
  public onMessageUpdate(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const ame = event.assistantMessageEvent as Record<string, unknown> | undefined;
    if (!ame || typeof ame !== 'object') return;

    const bucket = this.touchBucket(sessionId);
    const nowMono = getNowMono(context?.nowMono);
    const nowWall = getNowWall(context?.nowWall);

    if (!bucket.activeAssistant) {
      bucket.activeAssistant = {
        key: `live:${nowWall}`,
        startMono: nowMono,
        wallTimestamp: nowWall,
        ttftMs: null,
        thinkingDurationMs: 0,
        generationDurationMs: 0,
        tokensPerSecond: null,
        streamCharCount: 0,
        isStreaming: true,
        anchorAfterEntryId: resolveAnchorId(context),
      };
      bucket.activeFirstTokenMono = null;
      bucket.activeThinkingStartMono = null;
    }

    const active = bucket.activeAssistant;
    const subType = String(ame.type || '');
    const lockFirstToken = () => {
      if (active.ttftMs === null) {
        active.ttftMs = Math.max(0, Math.round(nowMono - active.startMono));
        bucket.activeFirstTokenMono = nowMono;
      }
    };

    if (subType === 'thinking_start') {
      bucket.activeThinkingStartMono = nowMono;
    } else if (subType === 'thinking_delta') {
      if (bucket.activeThinkingStartMono === null) {
        bucket.activeThinkingStartMono = nowMono;
      }
      const delta = typeof ame.delta === 'string' ? ame.delta : '';
      if (delta.length > 0) {
        lockFirstToken();
        active.streamCharCount += delta.length;
      }
    } else if (subType === 'thinking_end') {
      if (bucket.activeThinkingStartMono !== null) {
        active.thinkingDurationMs += Math.max(0, Math.round(nowMono - bucket.activeThinkingStartMono));
        bucket.activeThinkingStartMono = null;
      }
    } else if (subType === 'text_delta') {
      const delta = typeof ame.delta === 'string' ? ame.delta : '';
      if (delta.length > 0) {
        lockFirstToken();
        active.streamCharCount += delta.length;
      }
    } else if (subType === 'toolcall_start') {
      lockFirstToken();
    } else if (subType === 'toolcall_delta') {
      const delta = typeof ame.delta === 'string' ? ame.delta : '';
      if (delta.length > 0) {
        lockFirstToken();
        active.streamCharCount += delta.length;
      }
    }

    const latestUsage = pickUsage(event.usage);
    if (latestUsage) {
      active.usage = latestUsage;
    }

    active.generationDurationMs = Math.max(0, Math.round(nowMono - active.startMono));
    const tpsAnchor = bucket.activeFirstTokenMono ?? active.startMono;
    const elapsedSec = Math.max((nowMono - tpsAnchor) / 1000, 0.25);
    const reportedOutput = active.usage?.output ?? 0;
    const approxOutput = Math.round(active.streamCharCount / 2.6);
    const effectiveOutput = reportedOutput > 0 ? reportedOutput : approxOutput;
    if (effectiveOutput >= 4) {
      active.tokensPerSecond = Math.max(1, Math.round(effectiveOutput / elapsedSec));
    }

    bucket.version += 1;
  }

  /** 3. 消费 message_end 事件，锁定本条助手回复的精确遥测并归档待缝合 */
  public onMessageEnd(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const finalMsg = event.message as PiAgentMessage | undefined;
    if (!finalMsg || finalMsg.role !== 'assistant') return;

    const bucket = this.touchBucket(sessionId);
    const nowMono = getNowMono(context?.nowMono);
    const nowWall = getNowWall(context?.nowWall);
    const prev = bucket.activeAssistant;

    // 闭合可能尚未收到 thinking_end 的思考计时区间
    let thinkingDurationMs = prev?.thinkingDurationMs ?? 0;
    if (bucket.activeThinkingStartMono !== null) {
      thinkingDurationMs += Math.max(0, Math.round(nowMono - bucket.activeThinkingStartMono));
      bucket.activeThinkingStartMono = null;
    }

    const measuredDuration = prev ? Math.max(0, Math.round(nowMono - prev.startMono)) : null;
    const finalDuration =
      typeof finalMsg.durationMs === 'number' && finalMsg.durationMs >= 0
        ? Math.round(finalMsg.durationMs)
        : measuredDuration;

    const finalUsage = pickUsage(finalMsg.usage) ?? prev?.usage;
    const outTokens = finalUsage?.output ?? 0;
    let finalTps = prev?.tokensPerSecond ?? null;
    if (outTokens > 0) {
      const startAnchor = bucket.activeFirstTokenMono ?? prev?.startMono ?? null;
      const elapsedSec =
        startAnchor !== null
          ? Math.max((nowMono - startAnchor) / 1000, 0.15)
          : finalDuration && finalDuration > 0
            ? Math.max(finalDuration / 1000, 0.15)
            : null;
      if (elapsedSec !== null) {
        finalTps = Math.max(1, Math.round(outTokens / elapsedSec));
      }
    }

    const responseId =
      typeof finalMsg.responseId === 'string' && finalMsg.responseId.trim()
        ? finalMsg.responseId.trim()
        : prev?.responseId;
    const msgTs = typeof finalMsg.timestamp === 'number' ? finalMsg.timestamp : prev?.messageTimestamp;
    const primaryKey = responseId || (msgTs !== undefined ? `ts:${msgTs}` : `wall:${nowWall}`);

    const finalized: LiveAssistantTelemetry = {
      key: primaryKey,
      startMono: prev?.startMono ?? nowMono,
      wallTimestamp: prev?.wallTimestamp ?? nowWall,
      messageTimestamp: msgTs,
      ttftMs: prev?.ttftMs ?? null,
      thinkingDurationMs,
      generationDurationMs: finalDuration,
      tokensPerSecond: finalTps,
      streamCharCount: prev?.streamCharCount ?? 0,
      isStreaming: false,
      responseId,
      model: typeof finalMsg.model === 'string' ? finalMsg.model : prev?.model,
      usage: finalUsage,
      anchorAfterEntryId: prev?.anchorAfterEntryId ?? resolveAnchorId(context),
    };

    if (responseId) {
      bucket.assistantByKey[responseId] = finalized;
    }
    if (typeof msgTs === 'number') {
      bucket.assistantByKey[`ts:${msgTs}`] = finalized;
    }
    bucket.assistantByKey[primaryKey] = finalized;

    bucket.assistantList.push(finalized);
    if (bucket.assistantList.length > MAX_ASSISTANT_HISTORY) {
      bucket.assistantList.splice(0, bucket.assistantList.length - MAX_ASSISTANT_HISTORY);
    }

    bucket.activeAssistant = null;
    bucket.activeFirstTokenMono = null;
    bucket.version += 1;
  }

  /** 4. 消费 tool_execution_start 事件 */
  public onToolStart(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : '';
    if (!toolCallId) return;

    const bucket = this.touchBucket(sessionId);
    const nowMono = getNowMono(context?.nowMono);
    const nowWall = getNowWall(context?.nowWall);

    bucket.toolsByCallId[toolCallId] = {
      toolCallId,
      toolName: typeof event.toolName === 'string' ? event.toolName : 'tool',
      args:
        event.args && typeof event.args === 'object'
          ? (event.args as Record<string, unknown>)
          : {},
      status: 'running',
      startMono: nowMono,
      startedAt: nowWall,
      isDurationOfficial: false,
      partialOutput: '',
      isError: false,
    };
    bucket.version += 1;
  }

  /** 5. 消费 tool_execution_update 局部输出事件 */
  public onToolUpdate(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : '';
    if (!toolCallId) return;

    const bucket = this.touchBucket(sessionId);
    const nowMono = getNowMono(context?.nowMono);
    const nowWall = getNowWall(context?.nowWall);
    const existing = bucket.toolsByCallId[toolCallId];
    const nextText = extractToolPayloadText(event.partialResult);

    if (!existing) {
      bucket.toolsByCallId[toolCallId] = {
        toolCallId,
        toolName: typeof event.toolName === 'string' ? event.toolName : 'tool',
        args:
          event.args && typeof event.args === 'object'
            ? (event.args as Record<string, unknown>)
            : {},
        status: 'running',
        startMono: nowMono,
        startedAt: nowWall,
        isDurationOfficial: false,
        partialOutput: nextText,
        isError: false,
      };
    } else {
      bucket.toolsByCallId[toolCallId] = {
        ...existing,
        partialOutput: nextText || existing.partialOutput,
      };
    }
    bucket.version += 1;
  }

  /** 6. 消费 tool_execution_end 事件，锁定官方单调耗时或本地回退耗时 */
  public onToolEnd(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : '';
    if (!toolCallId) return;

    const bucket = this.touchBucket(sessionId);
    const nowMono = getNowMono(context?.nowMono);
    const nowWall = getNowWall(context?.nowWall);
    const existing = bucket.toolsByCallId[toolCallId];
    const isError = Boolean(event.isError);
    const hasOfficialDuration =
      typeof event.durationMs === 'number' &&
      Number.isFinite(event.durationMs) &&
      event.durationMs >= 0;
    const durationMs = hasOfficialDuration
      ? Math.round(event.durationMs as number)
      : existing
        ? Math.max(0, Math.round(nowMono - existing.startMono))
        : undefined;
    const finalText = extractToolPayloadText(event.result);

    bucket.toolsByCallId[toolCallId] = {
      toolCallId,
      toolName:
        typeof event.toolName === 'string'
          ? event.toolName
          : existing?.toolName || 'tool',
      args: existing?.args || {},
      status: isError ? 'error' : 'done',
      startMono: existing?.startMono ?? nowMono,
      startedAt: existing?.startedAt ?? nowWall,
      endedAt: nowWall,
      durationMs,
      isDurationOfficial: hasOfficialDuration,
      partialOutput: finalText || existing?.partialOutput || '',
      finalResult: event.result,
      isError,
    };
    bucket.version += 1;
  }

  /** 7. 消费 auto_retry_start 事件 */
  public onRetryStart(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const attempt = typeof event.attempt === 'number' ? event.attempt : 1;
    const maxAttempts = typeof event.maxAttempts === 'number' ? event.maxAttempts : undefined;
    const delayMs = typeof event.delayMs === 'number' ? event.delayMs : undefined;
    const errorMessage =
      typeof event.errorMessage === 'string' ? event.errorMessage : undefined;

    const delayPart = delayMs ? `，等待 ${formatDelayLabel(delayMs)} 后` : '，正在';
    const progressPart = maxAttempts ? `第 ${attempt}/${maxAttempts} 次重试` : `第 ${attempt} 次重试`;
    const reasonBrief = errorMessage ? ` (${errorMessage.slice(0, 48)})` : '';

    this.pushTransientEvent(bucket, {
      id: `transient-retry-${++bucket.seq}`,
      kind: 'auto_retry',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status: 'running',
      title: `接口临时波动${reasonBrief}${delayPart}${progressPart}`,
      detail: errorMessage,
      attempt,
      maxAttempts,
      delayMs,
      errorMessage,
      rawEvents: [{ ...event }],
    });
  }

  /** 8. 消费 auto_retry_end 事件，与最近的进行中重试条目无缝合并 */
  public onRetryEnd(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const success = Boolean(event.success);
    const attempt = typeof event.attempt === 'number' ? event.attempt : undefined;
    const finalError = typeof event.finalError === 'string' ? event.finalError : undefined;

    // 逆向查找最近一条尚未结束的 auto_retry
    for (let i = bucket.transientEvents.length - 1; i >= 0; i--) {
      const target = bucket.transientEvents[i];
      if (target.kind === 'auto_retry' && target.status === 'running') {
        const usedAttempt = attempt ?? target.attempt ?? 1;
        const delayPart = target.delayMs ? `等待 ${formatDelayLabel(target.delayMs)} 后` : '';
        const errTag = target.errorMessage ? ` (${target.errorMessage.slice(0, 40)})` : '';
        bucket.transientEvents[i] = {
          ...target,
          status: success ? 'done' : 'error',
          attempt: usedAttempt,
          retrySuccess: success,
          finalError,
          title: success
            ? `接口临时波动${errTag}，${delayPart}第 ${usedAttempt} 次重试成功`
            : `自动重试 ${usedAttempt} 次后仍失败${finalError ? `：${finalError.slice(0, 64)}` : ''}`,
          detail: finalError || target.detail,
          rawEvents: [...target.rawEvents, { ...event }],
        };
        bucket.version += 1;
        return;
      }
    }

    // 若未捕获到对应的 retry_start，仍独立补录结果
    this.pushTransientEvent(bucket, {
      id: `transient-retry-${++bucket.seq}`,
      kind: 'auto_retry',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status: success ? 'done' : 'error',
      title: success
        ? `自动重试成功（第 ${attempt ?? 1} 次）`
        : `自动重试失败${finalError ? `：${finalError.slice(0, 64)}` : ''}`,
      detail: finalError,
      attempt,
      retrySuccess: success,
      finalError,
      rawEvents: [{ ...event }],
    });
  }

  /** 9. 消费摘要重试事件（summarization_retry_scheduled / attempt_start / finished） */
  public onSummarizationRetry(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const evType = String(event.type || '');

    if (evType === 'summarization_retry_finished') {
      for (let i = bucket.transientEvents.length - 1; i >= 0; i--) {
        const target = bucket.transientEvents[i];
        if (target.kind === 'summarization_retry' && target.status === 'running') {
          bucket.transientEvents[i] = {
            ...target,
            status: 'done',
            retrySuccess: true,
            title: target.title.replace(/正在重试|计划重试/, '重试完成'),
            rawEvents: [...target.rawEvents, { ...event }],
          };
          bucket.version += 1;
          return;
        }
      }
      return;
    }

    if (evType === 'summarization_retry_attempt_start') {
      const sourceLabel = event.source === 'branchSummary' ? '分支摘要' : '上下文压缩';
      for (let i = bucket.transientEvents.length - 1; i >= 0; i--) {
        const target = bucket.transientEvents[i];
        if (target.kind === 'summarization_retry' && target.status === 'running') {
          bucket.transientEvents[i] = {
            ...target,
            retrySource: typeof event.source === 'string' ? event.source : target.retrySource,
            compactionReason:
              typeof event.reason === 'string' ? event.reason : target.compactionReason,
            title: `${sourceLabel}正在重试（第 ${target.attempt ?? 1} 次）`,
            rawEvents: [...target.rawEvents, { ...event }],
          };
          bucket.version += 1;
          return;
        }
      }
      this.pushTransientEvent(bucket, {
        id: `transient-sum-retry-${++bucket.seq}`,
        kind: 'summarization_retry',
        timestamp: nowWall,
        anchorAfterEntryId: resolveAnchorId(context),
        status: 'running',
        title: `${sourceLabel}正在重试`,
        retrySource: typeof event.source === 'string' ? event.source : undefined,
        compactionReason: typeof event.reason === 'string' ? event.reason : undefined,
        rawEvents: [{ ...event }],
      });
      return;
    }

    // summarization_retry_scheduled
    const attempt = typeof event.attempt === 'number' ? event.attempt : 1;
    const maxAttempts = typeof event.maxAttempts === 'number' ? event.maxAttempts : undefined;
    const delayMs = typeof event.delayMs === 'number' ? event.delayMs : undefined;
    const errorMessage =
      typeof event.errorMessage === 'string' ? event.errorMessage : undefined;

    this.pushTransientEvent(bucket, {
      id: `transient-sum-retry-${++bucket.seq}`,
      kind: 'summarization_retry',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status: 'running',
      title: `摘要生成波动，计划 ${formatDelayLabel(delayMs) || '稍后'} 第 ${attempt}${maxAttempts ? `/${maxAttempts}` : ''} 次重试`,
      detail: errorMessage,
      attempt,
      maxAttempts,
      delayMs,
      errorMessage,
      rawEvents: [{ ...event }],
    });
  }

  /** 10. 消费 compaction_start 事件 */
  public onCompactionStart(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const reason = typeof event.reason === 'string' ? event.reason : undefined;

    this.pushTransientEvent(bucket, {
      id: `transient-compact-${++bucket.seq}`,
      kind: 'compaction_transient',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status: 'running',
      title: `正在压缩上下文（${formatCompactionReason(reason)}）`,
      compactionReason: reason,
      rawEvents: [{ ...event }],
    });
  }

  /** 11. 消费 compaction_end 事件（保留 reason、estimatedTokensAfter 以及失败/中止信息） */
  public onCompactionEnd(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const reason = typeof event.reason === 'string' ? event.reason : undefined;
    const aborted = Boolean(event.aborted);
    const willRetry = Boolean(event.willRetry);
    const errorMessage =
      typeof event.errorMessage === 'string' ? event.errorMessage : undefined;
    const result =
      event.result && typeof event.result === 'object'
        ? (event.result as Record<string, unknown>)
        : null;
    const tokensBefore =
      result && typeof result.tokensBefore === 'number' ? result.tokensBefore : undefined;
    const estimatedTokensAfter =
      result && typeof result.estimatedTokensAfter === 'number'
        ? result.estimatedTokensAfter
        : undefined;

    const status: LiveTransientEvent['status'] = result
      ? 'done'
      : aborted
        ? 'warning'
        : 'error';
    const title = result
      ? `上下文瘦身完成（${formatCompactionReason(reason)}）`
      : aborted
        ? `上下文压缩已中止（${formatCompactionReason(reason)}）`
        : `上下文压缩失败${errorMessage ? `：${errorMessage.slice(0, 64)}` : ''}`;

    for (let i = bucket.transientEvents.length - 1; i >= 0; i--) {
      const target = bucket.transientEvents[i];
      if (target.kind === 'compaction_transient' && target.status === 'running') {
        bucket.transientEvents[i] = {
          ...target,
          status,
          title,
          detail: errorMessage || target.detail,
          compactionReason: reason || target.compactionReason,
          tokensBefore,
          estimatedTokensAfter,
          aborted,
          willRetry,
          errorMessage,
          rawEvents: [...target.rawEvents, { ...event }],
        };
        bucket.version += 1;
        return;
      }
    }

    this.pushTransientEvent(bucket, {
      id: `transient-compact-${++bucket.seq}`,
      kind: 'compaction_transient',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status,
      title,
      detail: errorMessage,
      compactionReason: reason,
      tokensBefore,
      estimatedTokensAfter,
      aborted,
      willRetry,
      errorMessage,
      rawEvents: [{ ...event }],
    });
  }

  /** 12. 消费 extension_error 扩展运行报错事件 */
  public onExtensionError(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const extensionPath =
      typeof event.extensionPath === 'string' ? event.extensionPath : undefined;
    const extensionEvent = typeof event.event === 'string' ? event.event : undefined;
    const error = typeof event.error === 'string' ? event.error : '未知扩展异常';

    this.pushTransientEvent(bucket, {
      id: `transient-ext-err-${++bucket.seq}`,
      kind: 'extension_error',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status: 'error',
      title: `扩展异常${extensionEvent ? ` (${extensionEvent})` : ''}：${error.slice(0, 72)}`,
      detail: error,
      extensionPath,
      extensionEvent,
      errorMessage: error,
      rawEvents: [{ ...event }],
    });
  }

  /** 13. 消费 RPC 直接命令 bash_execution_update 流式增量输出 */
  public onBashExecutionUpdate(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const delta = typeof event.delta === 'string' ? event.delta : '';
    if (!delta) return;
    const bucket = this.touchBucket(sessionId);
    const nowWall = getNowWall(context?.nowWall);
    const reqId = typeof event.id === 'string' ? event.id : 'direct-bash';

    for (let i = bucket.transientEvents.length - 1; i >= 0; i--) {
      const target = bucket.transientEvents[i];
      if (target.kind === 'bash_execution_update' && target.id === `transient-bash-${reqId}`) {
        const mergedDetail = `${target.detail || ''}${delta}`.slice(-16000);
        bucket.transientEvents[i] = {
          ...target,
          timestamp: nowWall,
          detail: mergedDetail,
          rawEvents: [...target.rawEvents.slice(-19), { ...event }],
        };
        bucket.version += 1;
        return;
      }
    }

    this.pushTransientEvent(bucket, {
      id: `transient-bash-${reqId}`,
      kind: 'bash_execution_update',
      timestamp: nowWall,
      anchorAfterEntryId: resolveAnchorId(context),
      status: 'running',
      title: '正在执行直接终端命令…',
      detail: delta.slice(-16000),
      rawEvents: [{ ...event }],
    });
  }

  /** 一站式 RPC 事件总入口，按事件 type 自动路由 */
  public ingestRpcEvent(
    sessionId: string,
    event: Record<string, unknown>,
    context?: TelemetryEventContext
  ): void {
    const type = String(event.type || '');
    switch (type) {
      case 'message_start':
        this.onMessageStart(sessionId, event, context);
        break;
      case 'message_update':
        this.onMessageUpdate(sessionId, event, context);
        break;
      case 'message_end':
        this.onMessageEnd(sessionId, event, context);
        break;
      case 'tool_execution_start':
        this.onToolStart(sessionId, event, context);
        break;
      case 'tool_execution_update':
        this.onToolUpdate(sessionId, event, context);
        break;
      case 'tool_execution_end':
        this.onToolEnd(sessionId, event, context);
        break;
      case 'auto_retry_start':
        this.onRetryStart(sessionId, event, context);
        break;
      case 'auto_retry_end':
        this.onRetryEnd(sessionId, event, context);
        break;
      case 'summarization_retry_scheduled':
      case 'summarization_retry_attempt_start':
      case 'summarization_retry_finished':
        this.onSummarizationRetry(sessionId, event, context);
        break;
      case 'compaction_start':
        this.onCompactionStart(sessionId, event, context);
        break;
      case 'compaction_end':
        this.onCompactionEnd(sessionId, event, context);
        break;
      case 'extension_error':
        this.onExtensionError(sessionId, event, context);
        break;
      case 'bash_execution_update':
        this.onBashExecutionUpdate(sessionId, event, context);
        break;
      case 'agent_end':
      case 'agent_settled': {
        // 中止或异常结束未补发 message_end 时，强制收口 activeAssistant 与运行中工具，避免轨迹永久停留在「实时中」
        const bucket = this.touchBucket(sessionId);
        let changed = false;
        if (bucket.activeAssistant) {
          bucket.activeAssistant = null;
          changed = true;
        }
        if (bucket.activeThinkingStartMono !== null) {
          bucket.activeThinkingStartMono = null;
          changed = true;
        }
        for (const id of Object.keys(bucket.toolsByCallId)) {
          const rec = bucket.toolsByCallId[id];
          if (rec && rec.status === 'running') {
            bucket.toolsByCallId[id] = { ...rec, status: 'done' };
            changed = true;
          }
        }
        if (changed) {
          bucket.version += 1;
        }
        break;
      }
      default:
        break;
    }
  }

  private pushTransientEvent(bucket: SessionTelemetryBucket, item: LiveTransientEvent): void {
    bucket.transientEvents.push(item);
    if (bucket.transientEvents.length > MAX_TRANSIENT_EVENTS) {
      bucket.transientEvents.splice(0, bucket.transientEvents.length - MAX_TRANSIENT_EVENTS);
    }
    bucket.version += 1;
  }
}

/** 全局默认单例（按 sessionId 隔离，LRU 最多保留最近 5 个会话） */
export const liveTelemetryStore = new LiveTelemetryStore({ maxSessions: 5 });
