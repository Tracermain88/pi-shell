/**
 * ============================================================
 * 【模块说明】分层式模型执行轨迹解析引擎（src/utils/traceAnalyzer.ts）
 * 【核心设计】
 *   100% 源自 Pi 原生消息流（get_messages）、实时工具表（liveTools）、会话树（get_tree）
 *   与工作区原生环境扫描，零造假、零额外 Token 消耗。
 * 【分层架构（消灭冗余平铺卡片）】
 *   - 第一层（Phase 分组）：按模型的行动轮次 / 思考意图 / update_steps 阶段自动聚合成清晰阶段；
 *   - 第二层（紧凑动作行）：自动折叠连续重复重试（如同类失败 ×3），仅保留「短来源标 + 人话动作 + 耗时」；
 *   - 同时捕捉模型 API 限流/异常（stopReason === 'error'）与涉及文件读写清单，一目了然。
 * ============================================================
 */
import type {
  LiveToolExecution,
  PiAgentMessage,
  PiEnvironmentSnapshot,
  PiThinkingContent,
  PiToolCallContent,
  PiTreeNode,
} from '../types/pi';
import type { TraceJumpAnchor } from '../types/trace';

/** 轨迹步骤来源大类 */
export type TraceSourceCategory = 'pi_core' | 'mcp' | 'skill' | 'rule' | 'extension' | 'system';

/** 单条紧凑执行动作（第二层节点） */
export interface TraceStepItem {
  /** 唯一键 */
  id: string;
  /** 全局顺序步号 */
  stepNo: number;
  /** 来源大类 */
  category: TraceSourceCategory;
  /** 极简短来源标（如 Pi / MCP·playwright / Skill / 模型） */
  originTag: string;
  /** 精简动作标签（兼容外部引用） */
  actionBadge: string;
  /** 具体来源说明 */
  sourceLabel: string;
  /** 清晰单行人话动作摘要 */
  summary: string;
  /** 可选底层细节（如完整路径或原始工具名，悬停/报错展开可见） */
  detail?: string;
  /** 执行状态 */
  status: 'running' | 'done' | 'error' | 'info';
  /** 累计耗时（毫秒） */
  durationMs?: number;
  /** 连续重复同类调用折叠次数（默认 1，>1 时展示 ×N 避免刷屏） */
  repeatCount: number;
  /** 报错提示片段 */
  errorSnippet?: string;
  /** 关联的主消息数组下标（用于点击跳转定位） */
  messageIndex?: number;
  /** 关联的工具调用 ID（用于精准定位到 ToolCallCard） */
  toolCallId?: string;
  /** 关联的全量分层轨迹节点 ID（供简版抽屉「详情 ↗」直达全景检查器） */
  nodeId?: string;
  /** 耗时是否来源于历史时间戳推算（UI 可加 ~ 前缀） */
  isDurationEstimated?: boolean;
  /** 完整跳转锚点（支持已压缩归档步骤跳转至主聊天流的压缩摘要卡） */
  jumpAnchor?: TraceJumpAnchor;
  /** 时间戳（毫秒） */
  timestamp?: number;
}

/** 分组阶段节点（第一层节点） */
export interface TracePhaseGroup {
  id: string;
  /** 阶段序号（从 1 开始） */
  phaseNo: number;
  /** 简洁阶段标题（来自思考意图、update_steps 当前阶段或动作归纳） */
  title: string;
  /** 本阶段下属动作行（已做同类连续折叠） */
  items: TraceStepItem[];
  /** 本阶段合计原始步骤数 */
  rawStepCount: number;
  /** 本阶段状态 */
  status: 'running' | 'done' | 'error' | 'info';
  /** 本阶段累计耗时（毫秒） */
  totalDurationMs: number;
}

/** 能力点亮状态项（对比“待命”与“已点亮”） */
export interface CapabilityCheckItem {
  id: string;
  kind: 'mcp' | 'skill' | 'rule';
  name: string;
  hint?: string;
  status: 'hit' | 'assembled' | 'standby' | 'disabled';
  hitCount: number;
  meta?: string;
}

/** 文件变更记录 */
export interface TraceFileEntry {
  path: string;
  basename: string;
  action: 'read' | 'write' | 'edit';
  count: number;
}

/** 完整分层执行轨迹报告 */
export interface ExecutionTraceReport {
  /** 第一层分组列表（供层级竖线时间轴渲染） */
  phases: TracePhaseGroup[];
  /** 扁平化步骤列表（供步数角标与快捷统计使用） */
  steps: TraceStepItem[];
  /** 各来源命中计数 */
  counts: {
    total: number;
    piCore: number;
    mcp: number;
    skill: number;
    extension: number;
    errors: number;
  };
  /** 能力点亮对比清单 */
  capabilities: CapabilityCheckItem[];
  /** 读取过的文件清单 */
  readFiles: TraceFileEntry[];
  /** 新建或修改过的文件清单 */
  modifiedFiles: TraceFileEntry[];
  /** 思考推理轮次 */
  thinkingCount: number;
  /** 当前视角的用户提问预览 */
  turnPromptPreview?: string;
}

export const PI_CORE_TOOLS = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'grep',
  'find',
  'ls',
  'tool_search',
  'codemode',
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
]);

export const PLAN_TOOLS = new Set(['update_steps', 'update_plan', 'todo_write']);

export function getBaseName(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = cleaned.split('/').filter(Boolean);
  return parts[parts.length - 1] || rawPath;
}

export function extractSkillNameFromPath(
  rawPath: string,
  envSnapshot: PiEnvironmentSnapshot | null
): string {
  const normTarget = rawPath.replace(/\\/g, '/').toLowerCase();
  if (envSnapshot?.skills) {
    const matched = envSnapshot.skills.find((s) => {
      const sNorm = s.filePath.replace(/\\/g, '/').toLowerCase();
      return sNorm === normTarget || normTarget.endsWith(`/${s.name.toLowerCase()}/skill.md`);
    });
    if (matched) return matched.name;
  }
  const parts = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1].toLowerCase() === 'skill.md') {
    return parts[parts.length - 2];
  }
  return getBaseName(rawPath);
}

/** 从思考文本中提取一句极简阶段意图标题 */
export function extractBriefThinkingIntent(thinking: string): string {
  const cleaned = (thinking || '').trim();
  if (!cleaned) return '';
  const boldMatches = Array.from(cleaned.matchAll(/\*\*([^*\n]{2,40})\*\*/g));
  if (boldMatches.length > 0) {
    const first = boldMatches[0][1].trim();
    if (first) return first.length > 30 ? `${first.slice(0, 30)}…` : first;
  }
  const firstLine = cleaned
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim())
    .find((l) => l.length >= 3);
  if (!firstLine) return '';
  return firstLine.length > 30 ? `${firstLine.slice(0, 30)}…` : firstLine;
}

/** 翻译常见 MCP 工具名为简洁人话动作 */
export function describeMcpAction(
  server: string,
  subTool: string,
  args: Record<string, unknown>
): { actionBadge: string; summary: string; detail?: string } {
  const isBrowser =
    server.toLowerCase().includes('playwright') ||
    server.toLowerCase().includes('chrome') ||
    server.toLowerCase().includes('browser') ||
    subTool.startsWith('browser_');
  const badge = isBrowser ? '浏览器' : 'MCP';

  const url = typeof args.url === 'string' ? args.url : '';
  const element = typeof args.element === 'string' ? args.element : '';
  const ref = typeof args.ref === 'string' ? args.ref : '';
  const text = typeof args.text === 'string' ? args.text : '';
  const filename = typeof args.filename === 'string' ? args.filename : '';

  switch (subTool) {
    case 'browser_navigate':
      return { actionBadge: badge, summary: url ? `打开 ${url}` : '打开网页', detail: subTool };
    case 'browser_navigate_back':
      return { actionBadge: badge, summary: '返回上一页', detail: subTool };
    case 'browser_snapshot':
      return { actionBadge: badge, summary: '读取页面结构', detail: subTool };
    case 'browser_take_screenshot':
      return {
        actionBadge: badge,
        summary: filename ? `截图 ${getBaseName(filename)}` : '页面截图',
        detail: subTool,
      };
    case 'browser_click':
      return {
        actionBadge: badge,
        summary: element ? `点击「${element}」` : ref ? `点击元素 ${ref}` : '点击页面元素',
        detail: subTool,
      };
    case 'browser_type':
    case 'browser_fill_form':
      return {
        actionBadge: badge,
        summary: element ? `填写「${element}」` : text ? `输入「${text.slice(0, 20)}」` : '填写表单',
        detail: subTool,
      };
    case 'browser_console_messages':
      return { actionBadge: badge, summary: '检查控制台报错', detail: subTool };
    case 'browser_network_requests':
    case 'browser_network_request':
      return { actionBadge: badge, summary: '检查网络请求', detail: subTool };
    case 'browser_evaluate':
    case 'browser_run_code_unsafe':
      return { actionBadge: badge, summary: '在页面执行脚本', detail: subTool };
    case 'browser_resize':
      return {
        actionBadge: badge,
        summary: `调整视口 ${args.width || '?'}×${args.height || '?'}`,
        detail: subTool,
      };
    case 'browser_wait_for':
      return { actionBadge: badge, summary: '等待页面就绪', detail: subTool };
    case 'browser_tabs':
      return { actionBadge: badge, summary: '管理浏览器标签页', detail: subTool };
    case 'browser_close':
      return { actionBadge: badge, summary: '关闭浏览器标签', detail: subTool };
    default:
      return { actionBadge: badge, summary: subTool, detail: subTool };
  }
}

export function extractResultText(msg?: PiAgentMessage): string {
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
  }
  return '';
}

export function extractUserMessageText(msg: PiAgentMessage): string {
  const raw =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .map((b) => (b.type === 'text' ? b.text : ''))
            .join('\n')
        : '';
  return raw
    .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
    .trim();
}

/** 折叠同一阶段内连续重复的同类动作（如连续 3 次执行同一失败脚本合并为 1 行 ×3） */
function collapseConsecutiveItems(rawItems: TraceStepItem[]): TraceStepItem[] {
  const collapsed: TraceStepItem[] = [];
  for (const item of rawItems) {
    const prev = collapsed[collapsed.length - 1];
    if (
      prev &&
      prev.category === item.category &&
      prev.originTag === item.originTag &&
      prev.summary === item.summary &&
      prev.status === item.status &&
      prev.status !== 'running'
    ) {
      prev.repeatCount += item.repeatCount;
      prev.durationMs =
        typeof prev.durationMs === 'number' || typeof item.durationMs === 'number'
          ? (prev.durationMs || 0) + (item.durationMs || 0)
          : undefined;
      if (item.errorSnippet) prev.errorSnippet = item.errorSnippet;
      if (item.toolCallId) prev.toolCallId = item.toolCallId;
      if (typeof item.messageIndex === 'number') prev.messageIndex = item.messageIndex;
    } else {
      collapsed.push({ ...item });
    }
  }
  return collapsed;
}

/** 根据某阶段下的动作自动归纳一句干净中文标题（兜底无思考意图时使用） */
function inferPhaseTitle(items: TraceStepItem[], phaseNo: number): string {
  if (items.length === 0) return `阶段 ${phaseNo}`;
  if (items.some((i) => i.category === 'skill')) return '查阅技能指引';
  if (items.some((i) => i.category === 'mcp') && items.some((i) => i.actionBadge === '检索')) {
    return '检索并调用外部能力';
  }
  if (items.some((i) => i.category === 'mcp')) return '浏览器 / MCP 操作';
  if (items.some((i) => i.actionBadge === '写文件' || i.actionBadge === '改代码')) {
    return '编写与修改代码';
  }
  if (items.some((i) => i.actionBadge === '跑命令')) return '运行命令与验证';
  if (items.some((i) => i.actionBadge === '读文件' || i.actionBadge === '查目录')) {
    return '读取与探查工作区';
  }
  if (items.every((i) => i.originTag === '模型' && i.status === 'error')) {
    return '模型服务响应异常';
  }
  return items[0].summary.slice(0, 26);
}

/** 将连续相同错误阶段（例如模型连续限流重试 2 次）也折叠成一个干净阶段 */
function mergeAdjacentSystemErrorPhases(groups: TracePhaseGroup[]): TracePhaseGroup[] {
  const merged: TracePhaseGroup[] = [];
  for (const g of groups) {
    const prev = merged[merged.length - 1];
    const isPureModelError =
      g.items.length === 1 && g.items[0].originTag === '模型' && g.items[0].status === 'error';
    const prevIsSameModelError =
      prev &&
      prev.items.length === 1 &&
      prev.items[0].originTag === '模型' &&
      prev.items[0].status === 'error' &&
      prev.items[0].errorSnippet === g.items[0].errorSnippet;

    if (isPureModelError && prevIsSameModelError) {
      prev.items[0].repeatCount += g.items[0].repeatCount;
      prev.rawStepCount += g.rawStepCount;
      continue;
    }
    merged.push(g);
  }
  merged.forEach((g, idx) => {
    g.phaseNo = idx + 1;
  });
  return merged;
}

/** 扁平化遍历树节点系统事件 */
function collectTreeSystemEvents(
  nodes: PiTreeNode[]
): Array<{ type: string; detail: string; timestamp?: number }> {
  const events: Array<{ type: string; detail: string; timestamp?: number }> = [];
  const visit = (node: PiTreeNode) => {
    const e = node.entry;
    if (e.type === 'model_change') {
      const ts = Date.parse(e.timestamp);
      events.push({
        type: 'model_change',
        detail: `${e.provider || ''}/${e.modelId || ''}`.replace(/^\/|\/$/g, ''),
        timestamp: Number.isNaN(ts) ? undefined : ts,
      });
    } else if (e.type === 'thinking_level_change' && e.thinkingLevel) {
      const ts = Date.parse(e.timestamp);
      events.push({
        type: 'thinking_level_change',
        detail: `思考强度调为 ${e.thinkingLevel}`,
        timestamp: Number.isNaN(ts) ? undefined : ts,
      });
    }
    for (const child of node.children) visit(child);
  };
  for (const root of nodes) visit(root);
  return events;
}

/**
 * 核心入口：将 Pi 原生会话消息与实时运行状态解析为「分层执行轨迹报告」
 */
export function buildExecutionTrace(params: {
  messages: PiAgentMessage[];
  streamingMessage: PiAgentMessage | null;
  liveTools: Record<string, LiveToolExecution>;
  tree: PiTreeNode[];
  envSnapshot: PiEnvironmentSnapshot | null;
  scope: 'current_turn' | 'full_session';
}): ExecutionTraceReport {
  const { messages, streamingMessage, liveTools, tree, envSnapshot, scope } = params;

  const combined: Array<{ msg: PiAgentMessage; origIndex: number; isStreaming: boolean }> =
    messages.map((msg, origIndex) => ({ msg, origIndex, isStreaming: false }));
  if (streamingMessage) {
    combined.push({ msg: streamingMessage, origIndex: messages.length, isStreaming: true });
  }

  const toolResultById = new Map<string, { text: string; isError: boolean }>();
  for (const m of messages) {
    if (m.role === 'toolResult' && m.toolCallId) {
      toolResultById.set(m.toolCallId, {
        text: extractResultText(m),
        isError: Boolean(m.isError),
      });
    }
  }

  let startIndex = 0;
  let turnPromptPreview: string | undefined;
  let turnStartTimestamp: number | undefined;

  if (scope === 'current_turn') {
    for (let i = combined.length - 1; i >= 0; i--) {
      if (combined[i].msg.role === 'user') {
        startIndex = i;
        turnPromptPreview = extractUserMessageText(combined[i].msg).slice(0, 60);
        turnStartTimestamp = combined[i].msg.timestamp;
        break;
      }
    }
  } else {
    const firstUser = combined.find((c) => c.msg.role === 'user');
    if (firstUser) {
      turnPromptPreview = extractUserMessageText(firstUser.msg).slice(0, 60);
    }
  }

  const scopedItems = combined.slice(startIndex);

  const flatSteps: TraceStepItem[] = [];
  const rawPhases: TracePhaseGroup[] = [];
  const mcpHits = new Map<string, number>();
  const skillHits = new Map<string, number>();
  const ruleHits = new Map<string, number>();
  const readFileMap = new Map<string, TraceFileEntry>();
  const modFileMap = new Map<string, TraceFileEntry>();

  let piCoreCount = 0;
  let mcpCount = 0;
  let skillCount = 0;
  let extensionCount = 0;
  let errorCount = 0;
  let thinkingCount = 0;
  let activePlanStageTitle = '';

  const pushFile = (
    map: Map<string, TraceFileEntry>,
    rawPath: string,
    action: 'read' | 'write' | 'edit'
  ) => {
    const clean = rawPath.trim();
    if (!clean) return;
    const key = clean.replace(/\\/g, '/').toLowerCase();
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
      if (action === 'write') prev.action = 'write';
    } else {
      map.set(key, { path: clean, basename: getBaseName(clean), action, count: 1 });
    }
  };

  const pushPhaseGroup = (titleHint: string, groupItems: TraceStepItem[], groupId: string) => {
    if (groupItems.length === 0) return;
    const collapsed = collapseConsecutiveItems(groupItems);
    const totalDurationMs = groupItems.reduce((acc, s) => acc + (s.durationMs || 0), 0);
    const hasRunning = collapsed.some((s) => s.status === 'running');
    const hasError = collapsed.some((s) => s.status === 'error');
    const allInfo = collapsed.every((s) => s.status === 'info');

    rawPhases.push({
      id: groupId,
      phaseNo: rawPhases.length + 1,
      title: titleHint || inferPhaseTitle(collapsed, rawPhases.length + 1),
      items: collapsed,
      rawStepCount: groupItems.length,
      status: hasRunning ? 'running' : hasError ? 'error' : allInfo ? 'info' : 'done',
      totalDurationMs,
    });
  };

  for (const item of scopedItems) {
    const { msg, origIndex, isStreaming } = item;

    // 1. 用户显式触发 /skill:<name>
    if (msg.role === 'user') {
      const text = extractUserMessageText(msg);
      const skillCmd = text.match(/^\/skill:([a-zA-Z0-9_-]+)/);
      if (skillCmd?.[1]) {
        const sName = skillCmd[1];
        skillHits.set(sName.toLowerCase(), (skillHits.get(sName.toLowerCase()) || 0) + 1);
        skillCount += 1;
        const step: TraceStepItem = {
          id: `user-skill-${origIndex}`,
          stepNo: flatSteps.length + 1,
          category: 'skill',
          originTag: 'Skill',
          actionBadge: '显式 Skill',
          sourceLabel: `Skill · ${sName}`,
          summary: `加载技能 /skill:${sName}`,
          status: 'done',
          repeatCount: 1,
          messageIndex: origIndex,
          timestamp: msg.timestamp,
        };
        flatSteps.push(step);
        pushPhaseGroup(`加载技能 ${sName}`, [step], `phase-user-skill-${origIndex}`);
      }
      continue;
    }

    // 2. 上下文压缩事件
    if (msg.role === 'compactionSummary') {
      const step: TraceStepItem = {
        id: `compact-${origIndex}`,
        stepNo: flatSteps.length + 1,
        category: 'system',
        originTag: '内核',
        actionBadge: '压缩',
        sourceLabel: 'Pi 内核 · compaction',
        summary: `压缩旧上下文（压缩前约 ${msg.tokensBefore ?? '?'} tokens）`,
        status: 'info',
        repeatCount: 1,
        messageIndex: origIndex,
        timestamp: msg.timestamp,
      };
      flatSteps.push(step);
      pushPhaseGroup('上下文压缩', [step], `phase-compact-${origIndex}`);
      continue;
    }

    // 3. 直接执行的终端命令
    if (msg.role === 'bashExecution') {
      const isErr = typeof msg.exitCode === 'number' && msg.exitCode !== 0;
      if (isErr) errorCount += 1;
      piCoreCount += 1;
      const step: TraceStepItem = {
        id: `bash-exec-${origIndex}`,
        stepNo: flatSteps.length + 1,
        category: 'pi_core',
        originTag: 'Pi',
        actionBadge: '跑命令',
        sourceLabel: 'Pi 内置 · bash',
        summary: msg.command ? `$ ${msg.command.slice(0, 56)}` : '执行终端命令',
        detail: typeof msg.exitCode === 'number' ? `exit ${msg.exitCode}` : undefined,
        status: isErr ? 'error' : 'done',
        repeatCount: 1,
        messageIndex: origIndex,
        timestamp: msg.timestamp,
      };
      flatSteps.push(step);
      pushPhaseGroup('执行终端命令', [step], `phase-bash-${origIndex}`);
      continue;
    }

    // 4. 助手消息：解析为清晰的一个阶段组
    if (msg.role === 'assistant') {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const phaseItems: TraceStepItem[] = [];
      let thinkingIntent = '';

      for (const block of blocks) {
        if (block.type === 'thinking' && (block as PiThinkingContent).thinking?.trim()) {
          thinkingCount += 1;
          if (!thinkingIntent) {
            thinkingIntent = extractBriefThinkingIntent((block as PiThinkingContent).thinking);
          }
          continue;
        }
        if (block.type !== 'toolCall') continue;

        const tc = block as PiToolCallContent;
        const args = tc.arguments || {};
        const name = tc.name || 'unknown';

        // 4.0 高层任务拆解工具 update_steps：提炼当前阶段名，不作为杂乱底层工具刷屏
        if (PLAN_TOOLS.has(name)) {
          const rawList = Array.isArray(args.steps)
            ? args.steps
            : Array.isArray(args.plan)
              ? args.plan
              : [];
          const active = (rawList as Array<{ title?: string; status?: string }>).find(
            (s) => s?.status === 'in_progress'
          );
          if (active?.title) {
            activePlanStageTitle = active.title.trim();
          }
          continue;
        }

        const live = liveTools[tc.id];
        const persisted = toolResultById.get(tc.id);
        const status: 'running' | 'done' | 'error' = live
          ? live.status
          : persisted
            ? persisted.isError
              ? 'error'
              : 'done'
            : isStreaming
              ? 'running'
              : 'done';

        const resultText = live?.outputText || persisted?.text || '';
        const errorSnippet =
          status === 'error'
            ? resultText.trim().split('\n')[0]?.slice(0, 120) || '工具返回错误'
            : undefined;
        if (status === 'error') errorCount += 1;

        const targetPath =
          typeof args.path === 'string'
            ? args.path
            : typeof args.file_path === 'string'
              ? args.file_path
              : typeof args.file === 'string'
                ? args.file
                : '';

        let step: TraceStepItem;

        // 4a. MCP 命名空间工具
        if (name.startsWith('mcp__')) {
          const rest = name.slice('mcp__'.length);
          const sepIdx = rest.indexOf('__');
          const server = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
          const subTool = sepIdx >= 0 ? rest.slice(sepIdx + 2) : name;
          const desc = describeMcpAction(server, subTool, args);

          mcpHits.set(server.toLowerCase(), (mcpHits.get(server.toLowerCase()) || 0) + 1);
          mcpCount += 1;

          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'mcp',
            originTag: `MCP·${server}`,
            actionBadge: desc.actionBadge,
            sourceLabel: `MCP · ${server}`,
            summary: desc.summary,
            detail: desc.detail,
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else if (name === 'read' && /(^|[\\/])skill\.md$/i.test(targetPath)) {
          // 4b. 读取 Skill 指南
          const skillName = extractSkillNameFromPath(targetPath, envSnapshot);
          skillHits.set(skillName.toLowerCase(), (skillHits.get(skillName.toLowerCase()) || 0) + 1);
          skillCount += 1;
          pushFile(readFileMap, targetPath, 'read');

          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'skill',
            originTag: 'Skill',
            actionBadge: '读 Skill',
            sourceLabel: `Skill · ${skillName}`,
            summary: `查阅技能 ${skillName}`,
            detail: targetPath,
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else if (
          name === 'read' &&
          (/(^|[\\/])(agents|claude)\.md$/i.test(targetPath) ||
            /[\\/]\.agents[\\/]rules[\\/]/i.test(targetPath))
        ) {
          // 4c. 读取规则文件
          const base = getBaseName(targetPath);
          ruleHits.set(base.toLowerCase(), (ruleHits.get(base.toLowerCase()) || 0) + 1);
          piCoreCount += 1;
          pushFile(readFileMap, targetPath, 'read');

          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'rule',
            originTag: '规则',
            actionBadge: '读规则',
            sourceLabel: 'Pi 内置 · read',
            summary: `查阅规则 ${base}`,
            detail: targetPath,
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else if (name === 'tool_search') {
          const query =
            typeof args.query === 'string'
              ? args.query
              : typeof args.pattern === 'string'
                ? args.pattern
                : '';
          piCoreCount += 1;
          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'pi_core',
            originTag: 'Pi',
            actionBadge: '检索',
            sourceLabel: 'Pi 内置 · tool_search',
            summary: query ? `检索工具「${query.slice(0, 28)}」` : '按需检索延迟工具',
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else if (name === 'codemode') {
          const code = typeof args.code === 'string' ? args.code : '';
          if (envSnapshot?.mcpServers && code) {
            for (const srv of envSnapshot.mcpServers) {
              if (
                code.includes(`mcp__${srv.name}`) ||
                code.includes(`"${srv.name}"`) ||
                code.includes(`'${srv.name}'`)
              ) {
                mcpHits.set(srv.name.toLowerCase(), (mcpHits.get(srv.name.toLowerCase()) || 0) + 1);
              }
            }
          }
          piCoreCount += 1;
          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'pi_core',
            originTag: 'Pi',
            actionBadge: '脚本',
            sourceLabel: 'Pi 内置 · codemode',
            summary: '执行组合工具脚本',
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else if (PI_CORE_TOOLS.has(name)) {
          piCoreCount += 1;
          let actionBadge = '内置';
          let summary = name;
          if (name === 'read') {
            actionBadge = '读文件';
            summary = targetPath ? `读取 ${getBaseName(targetPath)}` : '读取文件';
            if (targetPath) pushFile(readFileMap, targetPath, 'read');
          } else if (name === 'write') {
            actionBadge = '写文件';
            summary = targetPath ? `写入 ${getBaseName(targetPath)}` : '写入文件';
            if (targetPath) pushFile(modFileMap, targetPath, 'write');
          } else if (name === 'edit') {
            actionBadge = '改代码';
            summary = targetPath ? `修改 ${getBaseName(targetPath)}` : '编辑文件';
            if (targetPath) pushFile(modFileMap, targetPath, 'edit');
          } else if (name === 'bash') {
            actionBadge = '跑命令';
            const cmd = typeof args.command === 'string' ? args.command.trim() : '';
            summary = cmd ? `$ ${cmd.slice(0, 48)}` : '执行命令';
          } else {
            actionBadge = '查目录';
            const q =
              typeof args.pattern === 'string'
                ? args.pattern
                : typeof args.query === 'string'
                  ? args.query
                  : targetPath;
            summary = q ? `${name}: ${q.slice(0, 38)}` : `检索工作区 (${name})`;
          }

          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'pi_core',
            originTag: 'Pi',
            actionBadge,
            sourceLabel: `Pi 内置 · ${name}`,
            summary,
            detail: targetPath || undefined,
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else if (name.startsWith('builtin_browser_')) {
          // 4e-2. Pi Shell 客户端右侧内置浏览器原生工具
          extensionCount += 1;
          let summary = '操作右侧内置浏览器';
          if (name === 'builtin_browser_open') {
            const target =
              (typeof args.filePath === 'string' && getBaseName(args.filePath)) ||
              (typeof args.url === 'string' && args.url) ||
              '页面';
            summary = `在右侧内置浏览器打开 ${target}`;
          } else if (name === 'builtin_browser_eval') {
            summary = '在内置浏览器执行脚本';
          } else if (name === 'builtin_browser_screenshot') {
            summary = '截取内置浏览器画面';
          } else if (name === 'builtin_browser_console') {
            summary = '读取内置浏览器控制台';
          } else if (name === 'builtin_browser_close') {
            summary = '关闭右侧内置浏览器';
          }
          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'extension',
            originTag: '内置浏览器',
            actionBadge: '内置浏览器',
            sourceLabel: `Pi Shell · ${name}`,
            summary,
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        } else {
          // 4f. 自定义扩展工具
          extensionCount += 1;
          step = {
            id: tc.id || `tc-${origIndex}-${flatSteps.length}`,
            stepNo: flatSteps.length + 1,
            category: 'extension',
            originTag: '扩展',
            actionBadge: '扩展',
            sourceLabel: `扩展 · ${name}`,
            summary: `调用 ${name}`,
            status,
            durationMs: live?.durationMs,
            repeatCount: 1,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          };
        }

        flatSteps.push(step);
        phaseItems.push(step);
      }

      // 4.5 同步记录模型 API 拥堵/报错（不再让报错计数显示 0 误导用户）
      if (msg.stopReason === 'error' && msg.errorMessage) {
        errorCount += 1;
        const isHighDemand = /high demand|rate limit|overloaded|429|503/i.test(msg.errorMessage);
        const errStep: TraceStepItem = {
          id: `api-err-${origIndex}`,
          stepNo: flatSteps.length + 1,
          category: 'system',
          originTag: '模型',
          actionBadge: '限流',
          sourceLabel: msg.model || '模型接口',
          summary: isHighDemand ? '模型服务端临时拥堵（自动重试）' : '模型接口返回异常',
          errorSnippet: msg.errorMessage.slice(0, 140),
          status: 'error',
          repeatCount: 1,
          messageIndex: origIndex,
          timestamp: msg.timestamp,
        };
        flatSteps.push(errStep);
        phaseItems.push(errStep);
      }

      if (phaseItems.length > 0) {
        // 每轮优先采用本轮真实思考意图或精准动作归纳，避免同一阶段名在多轮中重复出现
        const isPureModelErr = phaseItems.every(
          (s) => s.originTag === '模型' && s.status === 'error'
        );
        const titleHint = isPureModelErr
          ? '模型服务响应异常'
          : thinkingIntent ||
            (activePlanStageTitle &&
            !rawPhases.some((g) => g.title === activePlanStageTitle)
              ? activePlanStageTitle
              : '');
        pushPhaseGroup(titleHint, phaseItems, `phase-asst-${origIndex}`);
      }
    }
  }

  // 5. 会话树系统切换事件（仅保留全会话视角或当前轮次之后的有效变更）
  if (tree.length > 0) {
    const sysEvents = collectTreeSystemEvents(tree);
    const sysSteps: TraceStepItem[] = [];
    for (let i = 0; i < sysEvents.length; i++) {
      const ev = sysEvents[i];
      if (
        scope === 'current_turn' &&
        turnStartTimestamp &&
        ev.timestamp &&
        ev.timestamp < turnStartTimestamp
      ) {
        continue;
      }
      if (i === 0 && ev.type === 'model_change' && scope === 'full_session') {
        continue;
      }
      const step: TraceStepItem = {
        id: `tree-sys-${ev.type}-${i}`,
        stepNo: flatSteps.length + 1,
        category: 'system',
        originTag: '状态',
        actionBadge: ev.type === 'model_change' ? '换模型' : '调思考',
        sourceLabel: 'Pi 会话状态',
        summary: ev.type === 'model_change' ? `切模型至 ${ev.detail}` : ev.detail,
        status: 'info',
        repeatCount: 1,
        timestamp: ev.timestamp,
      };
      flatSteps.push(step);
      sysSteps.push(step);
    }
    if (sysSteps.length > 0) {
      pushPhaseGroup('会话参数变更', sysSteps, 'phase-tree-sys');
    }
  }

  const phases = mergeAdjacentSystemErrorPhases(rawPhases);

  // 6. 能力点亮体检清单（单源展示，不再和环境快照重复铺排）
  const capabilities: CapabilityCheckItem[] = [];
  const seenMcp = new Set<string>();
  const seenSkill = new Set<string>();

  if (envSnapshot) {
    for (const srv of envSnapshot.mcpServers) {
      const key = srv.name.toLowerCase();
      seenMcp.add(key);
      const hits = mcpHits.get(key) || 0;
      capabilities.push({
        id: `mcp:${srv.name}`,
        kind: 'mcp',
        name: srv.name,
        hint: srv.description || srv.target,
        status: !srv.enabled ? 'disabled' : hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: srv.exposure,
      });
    }

    for (const sk of envSnapshot.skills) {
      const key = sk.name.toLowerCase();
      seenSkill.add(key);
      const hits = skillHits.get(key) || 0;
      capabilities.push({
        id: `skill:${sk.name}`,
        kind: 'skill',
        name: sk.name,
        hint: sk.description || sk.filePath,
        status: hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: sk.scope === 'global' ? '全局' : '项目',
      });
    }

    for (const rf of envSnapshot.ruleFiles) {
      const baseKey = getBaseName(rf.filePath).toLowerCase();
      const hits = ruleHits.get(baseKey) || 0;
      capabilities.push({
        id: `rule:${rf.filePath}`,
        kind: 'rule',
        name: rf.label,
        hint: rf.filePath,
        status: hits > 0 ? 'hit' : 'assembled',
        hitCount: hits,
        meta: rf.scope === 'global' ? '全局' : '项目',
      });
    }
  }

  for (const [mcpKey, hits] of mcpHits.entries()) {
    if (!seenMcp.has(mcpKey)) {
      capabilities.push({
        id: `mcp-rt:${mcpKey}`,
        kind: 'mcp',
        name: mcpKey,
        status: 'hit',
        hitCount: hits,
      });
    }
  }
  for (const [skillKey, hits] of skillHits.entries()) {
    if (!seenSkill.has(skillKey)) {
      capabilities.push({
        id: `skill-rt:${skillKey}`,
        kind: 'skill',
        name: skillKey,
        status: 'hit',
        hitCount: hits,
      });
    }
  }

  return {
    phases,
    steps: flatSteps,
    counts: {
      total: flatSteps.length,
      piCore: piCoreCount,
      mcp: mcpCount,
      skill: skillCount,
      extension: extensionCount,
      errors: errorCount,
    },
    capabilities,
    readFiles: Array.from(readFileMap.values()),
    modifiedFiles: Array.from(modFileMap.values()),
    thinkingCount,
    turnPromptPreview,
  };
}
