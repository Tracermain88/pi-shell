/**
 * ============================================================
 * 【模块说明】Pi 多会话并发 Worker 进程池与桌面通知中心（electron/piWorkerPool.ts）
 * 【核心架构】
 *   1. 纯原生多会话并发：每个正在运行的后台会话独占一个原生 `pi --mode rpc` 子进程（PiRpcBridge），
 *      零私自篡改协议、零共享状态污染；切换会话或新建对话时，正在运行的会话自动转入后台继续执行，
 *      再次点回该会话直接 0ms 热接管，不中断推理与工具链！
 *   2. 内存自律与防泄漏：最多同时保留 5 个并发 Worker；后台任务完成后自动置为「已完成未读」绿点，
 *      若 30 秒内未被切回则优雅关闭后台子进程释放内存（结果已 100% 落盘至原生 .jsonl，随时无损回看）。
 *   3. Windows 原生桌面通知：当后台任务完成、前台长任务在窗口失焦时完成、或扩展等待用户确认时，
 *      发送系统原生通知，点击通知直接拉起窗口并精准跳入对应会话。
 * ============================================================
 */
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { BrowserWindow, Notification } from 'electron';
import { BridgeRuntimeInfo, PiRpcBridge } from './piRpcBridge';
import {
  buildPiLaunchOverridesForLoadout,
  getSessionLoadoutSignature,
  normalizeSessionLoadout,
  type SessionLoadout,
} from './skillsLibrary';
import {
  buildDefaultSessionLoadout,
  type DefaultSafetyMode,
  getConfiguredMcpServerNames,
  getSavedSessionLoadout,
  getSessionPreferences,
  saveSessionLoadout,
} from './updaterAndAuth';

export type WorkerBadgeStatus = 'running' | 'completed' | 'attention';

export interface WorkerSessionBadge {
  sessionId: string;
  sessionFile?: string;
  cwd: string;
  title: string;
  status: WorkerBadgeStatus;
  updatedAt: number;
}

export interface ActivateSessionOptions {
  cwd: string;
  sessionPath?: string;
  sessionId?: string;
  title?: string;
  isNew?: boolean;
  loadout?: SessionLoadout;
}

interface WorkerWidgetSnapshot {
  lines?: string[];
  placement?: 'aboveEditor' | 'belowEditor';
}

interface WorkerSlot {
  slotId: string;
  bridge: PiRpcBridge;
  cwd: string;
  sessionId: string;
  sessionFile?: string;
  title: string;
  isStreaming: boolean;
  isRunningBash: boolean;
  needsAttention: boolean;
  runStartedAt: number | null;
  lastActiveAt: number;
  idleGcTimer: NodeJS.Timeout | null;
  pendingDialogs: Map<string, Record<string, unknown>>;
  statuses: Map<string, string>;
  widgets: Map<string, WorkerWidgetSnapshot>;
  appliedLoadout: SessionLoadout;
  appliedLoadoutSig: string;
  appliedDefaultSafetyMode: DefaultSafetyMode;
}

const MAX_CONCURRENT_WORKERS = 5;
const IDLE_BACKGROUND_GC_MS = 30_000;

function normPathKey(p?: string): string {
  return (p || '').trim().replace(/\//g, '\\').toLowerCase();
}

export class PiWorkerPool extends EventEmitter {
  private activeSlot: WorkerSlot | null = null;
  private backgroundSlots = new Map<string, WorkerSlot>();
  /** 后台子进程 GC 回收后仍保留“已完成未读”绿点，直到用户点进该会话查看 */
  private unreadCompleted = new Map<string, WorkerSessionBadge>();
  private slotSeq = 0;
  private activationChain: Promise<unknown> = Promise.resolve();
  private notificationsEnabled = true;
  private getWindow: () => BrowserWindow | null;
  private iconPath: string;

  constructor(getWindow: () => BrowserWindow | null, iconPath: string) {
    super();
    this.getWindow = getWindow;
    this.iconPath = iconPath;
  }

  public setNotificationsEnabled(enabled: boolean): void {
    this.notificationsEnabled = Boolean(enabled);
  }

  public getNotificationsEnabled(): boolean {
    return this.notificationsEnabled;
  }

  /** 获取当前前台活跃 Worker 的运行态快照 */
  public getRuntimeInfo(): BridgeRuntimeInfo {
    if (this.activeSlot) {
      return this.activeSlot.bridge.getRuntimeInfo();
    }
    return {
      connected: false,
      cwd: process.cwd(),
      agentDir: '',
      piVersion: '检测中...',
    };
  }

  /** 获取当前前台活跃会话文件（供内核更新或配置热重载后无感恢复） */
  public getLastSessionPath(): string | undefined {
    return this.activeSlot?.sessionFile || this.activeSlot?.bridge.getLastSessionPath();
  }

  /** 获取当前前台活跃会话 ID */
  public getActiveSessionId(): string | null {
    return this.activeSlot?.sessionId || null;
  }

  /** 获取当前前台活跃 Worker 实际已生效的能力装载清单 */
  public getActiveLoadout(): SessionLoadout {
    if (this.activeSlot) {
      return normalizeSessionLoadout(this.activeSlot.appliedLoadout);
    }
    return buildDefaultSessionLoadout();
  }

  /**
   * 延迟生效提交入口（仅在用户真正发出消息前、且前端暂存清单与当前 Worker 已生效清单不一致时触发）：
   * - 若清单完全一致且 Worker 在线，0ms 直接跳过（绝不误重连、绝不破坏 Prompt 缓存）；
   * - 若存在变更，安全按 Pi 官方原生 CLI 参数重启该会话专属 Worker（历史会话通过 `--session` 原样续接），
   *   并持久化到该会话的专属记录中，互不干扰其他会话。
   */
  public applyActiveLoadout(
    loadout: SessionLoadout,
    opts?: { cwd?: string; sessionPath?: string; sessionId?: string; title?: string }
  ): Promise<{ runtime: BridgeRuntimeInfo; loadout: SessionLoadout; reloaded: boolean }> {
    const task = this.activationChain
      .catch(() => undefined)
      .then(() => this.applyActiveLoadoutInternal(loadout, opts));
    this.activationChain = task;
    return task;
  }

  private async applyActiveLoadoutInternal(
    rawLoadout: SessionLoadout,
    opts?: { cwd?: string; sessionPath?: string; sessionId?: string; title?: string }
  ): Promise<{ runtime: BridgeRuntimeInfo; loadout: SessionLoadout; reloaded: boolean }> {
    const norm = normalizeSessionLoadout(rawLoadout);
    const nextSig = getSessionLoadoutSignature(norm);
    const prev = this.activeSlot;

    if (prev && prev.bridge.getRuntimeInfo().connected && prev.appliedLoadoutSig === nextSig) {
      if (prev.sessionId || prev.sessionFile) {
        saveSessionLoadout(prev.sessionId, prev.sessionFile, norm);
      }
      return {
        runtime: prev.bridge.getRuntimeInfo(),
        loadout: norm,
        reloaded: false,
      };
    }

    if (prev && (prev.isStreaming || prev.isRunningBash)) {
      throw new Error('当前会话正在执行中，请等待本轮完成后再应用新的能力变更');
    }

    const targetCwd =
      opts?.cwd && fs.existsSync(opts.cwd)
        ? opts.cwd
        : prev?.cwd || process.cwd();
    const candidateFile = opts?.sessionPath || prev?.sessionFile;
    const targetSessionPath =
      candidateFile && fs.existsSync(candidateFile) ? candidateFile : undefined;
    const targetSessionId = opts?.sessionId || prev?.sessionId || undefined;
    const targetTitle = opts?.title || prev?.title || '新对话';

    if (targetSessionId || targetSessionPath) {
      saveSessionLoadout(targetSessionId, targetSessionPath, norm);
    }

    if (prev) {
      this.activeSlot = null;
      await prev.bridge.stop();
    }

    const freshSlot = await this.createAndStartSlot(
      targetCwd,
      targetSessionPath,
      targetTitle,
      norm
    );
    if (freshSlot.sessionId || freshSlot.sessionFile) {
      saveSessionLoadout(freshSlot.sessionId, freshSlot.sessionFile, norm);
    }
    this.activeSlot = freshSlot;
    const runtime = freshSlot.bridge.getRuntimeInfo();
    this.emit('runtime', runtime);
    this.emitPoolStatus();
    return { runtime, loadout: norm, reloaded: true };
  }

  /** 当前前台或任意后台 Worker 是否正在运行（用于判断是否可静默热重载） */
  public hasAnyRunningWorker(): boolean {
    if (this.activeSlot && (this.activeSlot.isStreaming || this.activeSlot.isRunningBash)) {
      return true;
    }
    for (const slot of this.backgroundSlots.values()) {
      if (slot.isStreaming || slot.isRunningBash) return true;
    }
    return false;
  }

  /** 当前活跃前台 Worker 是否正在运行 */
  public isActiveStreaming(): boolean {
    return Boolean(this.activeSlot && (this.activeSlot.isStreaming || this.activeSlot.isRunningBash));
  }

  /** 返回所有后台运行中、等待确认或已完成未读的会话状态徽章（供侧边栏展示呼吸点） */
  public getPoolBadges(): WorkerSessionBadge[] {
    const map = new Map<string, WorkerSessionBadge>();

    for (const [k, badge] of this.unreadCompleted.entries()) {
      map.set(k, badge);
    }

    const inspectSlot = (slot: WorkerSlot, isActive: boolean) => {
      if (!slot.sessionId && !slot.sessionFile) return;
      const key = slot.sessionId || normPathKey(slot.sessionFile);
      if (slot.needsAttention) {
        map.set(key, {
          sessionId: slot.sessionId,
          sessionFile: slot.sessionFile,
          cwd: slot.cwd,
          title: slot.title || '会话等待确认',
          status: 'attention',
          updatedAt: slot.lastActiveAt,
        });
      } else if (slot.isStreaming || slot.isRunningBash) {
        map.set(key, {
          sessionId: slot.sessionId,
          sessionFile: slot.sessionFile,
          cwd: slot.cwd,
          title: slot.title || '后台任务运行中',
          status: 'running',
          updatedAt: slot.lastActiveAt,
        });
      } else if (isActive) {
        map.delete(key);
      }
    };

    for (const slot of this.backgroundSlots.values()) {
      inspectSlot(slot, false);
    }
    if (this.activeSlot) {
      inspectSlot(this.activeSlot, true);
    }

    return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** 主动标记某会话已读（用户切入该会话时清除绿点） */
  public clearUnreadForSession(sessionId?: string, sessionFile?: string): void {
    let changed = false;
    if (sessionId && this.unreadCompleted.delete(sessionId)) {
      changed = true;
    }
    const fpKey = normPathKey(sessionFile);
    if (fpKey) {
      for (const [k, v] of this.unreadCompleted.entries()) {
        if (normPathKey(v.sessionFile) === fpKey) {
          this.unreadCompleted.delete(k);
          changed = true;
        }
      }
    }
    if (changed) {
      this.emitPoolStatus();
    }
  }

  /** 启动或直接绑定前台 Worker（兼容首次启动与重连） */
  public async start(cwd?: string, sessionPath?: string): Promise<BridgeRuntimeInfo> {
    const targetCwd = cwd || this.activeSlot?.cwd || process.cwd();
    return this.activateSession({
      cwd: targetCwd,
      sessionPath,
      isNew: !sessionPath,
    });
  }

  /**
   * 统一会话切换与新建入口（内部严格串行化，杜绝连点会话时的竞态与孤儿进程泄漏）：
   * - 若当前前台会话正在流式执行，将其无损转入后台并发池继续执行，绝不强杀！
   * - 若目标会话已在后台运行/驻留，0ms 提拔回前台无缝接管！
   * - 若当前前台会话空闲且同工作区，直接复用进程发送原生 switch_session / new_session（毫秒级切换）！
   */
  public activateSession(opts: ActivateSessionOptions): Promise<BridgeRuntimeInfo> {
    const task = this.activationChain
      .catch(() => undefined)
      .then(() => this.activateSessionInternal(opts));
    this.activationChain = task;
    return task;
  }

  private async activateSessionInternal(opts: ActivateSessionOptions): Promise<BridgeRuntimeInfo> {
    const targetCwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : this.activeSlot?.cwd || process.cwd();
    const targetFileKey = normPathKey(opts.sessionPath);
    const targetSessionId = opts.sessionId || '';
    const prefs = getSessionPreferences();
    const targetLoadout = opts.loadout
      ? normalizeSessionLoadout(opts.loadout)
      : !opts.isNew
        ? getSavedSessionLoadout(targetSessionId, opts.sessionPath) || buildDefaultSessionLoadout()
        : buildDefaultSessionLoadout();
    const targetLoadoutSig = getSessionLoadoutSignature(targetLoadout);

    // 清除目标会话的未读完成绿点
    this.clearUnreadForSession(targetSessionId, opts.sessionPath);

    // 1. 若目标会话就是当前前台会话且装载清单未变，直接返回现有运行态
    if (
      !opts.isNew &&
      this.activeSlot &&
      ((targetSessionId && this.activeSlot.sessionId === targetSessionId) ||
        (targetFileKey && normPathKey(this.activeSlot.sessionFile) === targetFileKey)) &&
      (!opts.loadout || this.activeSlot.appliedLoadoutSig === targetLoadoutSig)
    ) {
      this.activeSlot.needsAttention = false;
      this.emitPoolStatus();
      return this.activeSlot.bridge.getRuntimeInfo();
    }

    // 2. 先检查目标会话是否已在后台并发池中存活
    let promotedSlot: WorkerSlot | null = null;
    if (!opts.isNew) {
      for (const [key, slot] of this.backgroundSlots.entries()) {
        const hitId = Boolean(targetSessionId && slot.sessionId === targetSessionId);
        const hitFile = Boolean(targetFileKey && normPathKey(slot.sessionFile) === targetFileKey);
        if (hitId || hitFile) {
          promotedSlot = slot;
          this.backgroundSlots.delete(key);
          this.cancelIdleGc(slot);
          break;
        }
      }
    }

    // 3. 妥善安置原前台 Worker：在跑的转入后台池，空闲的可复用或释放
    const prevActive = this.activeSlot;
    if (promotedSlot) {
      if (prevActive) {
        if (prevActive.isStreaming || prevActive.isRunningBash) {
          this.parkSlotInBackground(prevActive);
        } else {
          this.activeSlot = null;
          void prevActive.bridge.stop();
        }
      }
      this.activeSlot = promotedSlot;
      promotedSlot.needsAttention = false;
      promotedSlot.lastActiveAt = Date.now();
      const rt = promotedSlot.bridge.getRuntimeInfo();
      this.emit('runtime', rt);
      // 提拔回前台后重放后台驻留期间的扩展状态栏（如 pi-shell-mode）、挂件与待确认弹窗，确保前后端状态 100% 同步
      for (const [statusKey, statusText] of promotedSlot.statuses.entries()) {
        this.emit('event', {
          type: 'extension_ui_request',
          id: `replay-status-${promotedSlot.slotId}-${statusKey}`,
          method: 'setStatus',
          statusKey,
          statusText,
        });
      }
      for (const [widgetKey, w] of promotedSlot.widgets.entries()) {
        this.emit('event', {
          type: 'extension_ui_request',
          id: `replay-widget-${promotedSlot.slotId}-${widgetKey}`,
          method: 'setWidget',
          widgetKey,
          widgetLines: w.lines,
          widgetPlacement: w.placement,
        });
      }
      for (const dlg of promotedSlot.pendingDialogs.values()) {
        this.emit('event', dlg);
      }
      this.emitPoolStatus();
      return rt;
    }

    // 4. 目标不在后台池：若原前台正在运行，先置空前台并转入后台（消除双重占位窗口），再新开 Worker
    if (prevActive && (prevActive.isStreaming || prevActive.isRunningBash)) {
      this.activeSlot = null;
      this.parkSlotInBackground(prevActive);
      const freshSlot = await this.createAndStartSlot(
        targetCwd,
        opts.isNew ? undefined : opts.sessionPath,
        opts.title,
        targetLoadout
      );
      this.activeSlot = freshSlot;
      this.emit('runtime', freshSlot.bridge.getRuntimeInfo());
      this.emitPoolStatus();
      return freshSlot.bridge.getRuntimeInfo();
    }

    // 5. 原前台空闲、同工作区、且能力装载清单与默认安全模式完全一致时：复用当前 Pi 进程毫秒级切换
    if (
      prevActive &&
      prevActive.bridge.getRuntimeInfo().connected &&
      normPathKey(prevActive.cwd) === normPathKey(targetCwd) &&
      prevActive.appliedLoadoutSig === targetLoadoutSig &&
      prevActive.appliedDefaultSafetyMode === prefs.defaultSafetyMode
    ) {
      const prevStatuses = new Map(prevActive.statuses);
      const prevWidgets = new Map(prevActive.widgets);
      const prevDialogs = new Map(prevActive.pendingDialogs);
      try {
        // 先清空旧会话缓存，以便捕获 switch_session / new_session 期间 session_start 钩子发出的最新 setStatus
        prevActive.pendingDialogs.clear();
        prevActive.statuses.clear();
        prevActive.widgets.clear();

        let switchRes: { cancelled?: boolean } | undefined;
        if (opts.isNew) {
          switchRes = await prevActive.bridge.sendCommand<{ cancelled?: boolean }>({
            type: 'new_session',
          });
        } else if (opts.sessionPath && fs.existsSync(opts.sessionPath)) {
          switchRes = await prevActive.bridge.sendCommand<{ cancelled?: boolean }>({
            type: 'switch_session',
            sessionPath: opts.sessionPath,
          });
        }
        if (switchRes?.cancelled) {
          prevActive.statuses = prevStatuses;
          prevActive.widgets = prevWidgets;
          prevActive.pendingDialogs = prevDialogs;
          return prevActive.bridge.getRuntimeInfo();
        }
        prevActive.sessionId = targetSessionId;
        prevActive.sessionFile = opts.isNew ? undefined : opts.sessionPath;
        prevActive.title = opts.title || (opts.isNew ? '新对话' : prevActive.title);
        prevActive.isStreaming = false;
        prevActive.isRunningBash = false;
        prevActive.needsAttention = false;
        prevActive.lastActiveAt = Date.now();
        await this.refreshSlotIdentity(prevActive);
        this.emitPoolStatus();
        return prevActive.bridge.getRuntimeInfo();
      } catch {
        // 复用切换失败时无感回退为新起子进程
      }
    }

    // 6. 跨工作区、能力清单变化或首次冷启动：安全停掉旧空闲 Worker，按目标装载启动新 Worker
    if (prevActive) {
      this.activeSlot = null;
      await prevActive.bridge.stop();
    }
    const freshSlot = await this.createAndStartSlot(
      targetCwd,
      opts.isNew ? undefined : opts.sessionPath,
      opts.title,
      targetLoadout
    );
    this.activeSlot = freshSlot;
    this.emit('runtime', freshSlot.bridge.getRuntimeInfo());
    this.emitPoolStatus();
    return freshSlot.bridge.getRuntimeInfo();
  }

  /** 向当前前台活跃 Worker 发送 Pi 原生 RPC 指令 */
  public async sendCommand<T = unknown>(
    command: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<T> {
    if (!this.activeSlot) {
      throw new Error('Pi 进程未连接，请点击重连或检查本机 pi 安装状态');
    }
    const slot = this.activeSlot;
    const cmdType = String(command.type || '');
    const prevStreaming = slot.isStreaming;

    if (cmdType === 'bash') {
      slot.isRunningBash = true;
      slot.runStartedAt = Date.now();
      slot.lastActiveAt = Date.now();
      this.emitPoolStatus();
    } else if (cmdType === 'prompt') {
      slot.isStreaming = true;
      if (!prevStreaming) {
        slot.runStartedAt = Date.now();
      }
      slot.lastActiveAt = Date.now();
      if (typeof command.message === 'string' && (!slot.title || slot.title === '新对话')) {
        const clean = command.message
          .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
          .trim();
        if (clean && !clean.startsWith('/')) {
          slot.title = clean.slice(0, 36);
        }
      }
      this.emitPoolStatus();
    }

    try {
      const result = await slot.bridge.sendCommand<T>(command, timeoutMs);

      // 捕获 get_state / new_session / switch_session / fork 后的真实 sessionId 与 sessionFile
      if (cmdType === 'get_state' && result && typeof result === 'object') {
        const st = result as {
          sessionId?: string;
          sessionFile?: string;
          sessionName?: string;
          isStreaming?: boolean;
        };
        if (st.sessionId) slot.sessionId = st.sessionId;
        if (st.sessionFile) slot.sessionFile = st.sessionFile;
        if (st.sessionName && st.sessionName.trim()) slot.title = st.sessionName.trim();
        if (typeof st.isStreaming === 'boolean') slot.isStreaming = st.isStreaming;
      } else if (cmdType === 'prompt' && result && typeof result === 'object') {
        // 按 Pi 官方 RPC 规范：扩展斜杠命令直接拦截处理时返回 { disposition: 'handled' }，不会触发 agent_settled
        const disp = (result as { disposition?: string }).disposition;
        if (disp === 'handled') {
          slot.isStreaming = prevStreaming;
          slot.runStartedAt = prevStreaming ? slot.runStartedAt : null;
          if (this.activeSlot !== slot && !slot.isStreaming && !slot.isRunningBash) {
            this.scheduleIdleGc(slot);
          }
          this.emitPoolStatus();
        }
      } else if (cmdType === 'set_session_name' && typeof command.name === 'string') {
        slot.title = command.name.trim() || slot.title;
      } else if (cmdType === 'bash') {
        slot.isRunningBash = false;
        slot.lastActiveAt = Date.now();
        if (this.activeSlot !== slot) {
          const badgeKey = slot.sessionId || normPathKey(slot.sessionFile) || slot.slotId;
          this.unreadCompleted.set(badgeKey, {
            sessionId: slot.sessionId,
            sessionFile: slot.sessionFile,
            cwd: slot.cwd,
            title: slot.title || '后台会话',
            status: 'completed',
            updatedAt: Date.now(),
          });
          this.scheduleIdleGc(slot);
          this.maybeShowDesktopNotification({
            title: 'Pi Shell · 终端命令已完成',
            body: `「${slot.title || '后台会话'}」中的命令已执行完毕，点击查看`,
            slot,
          });
        }
        this.emitPoolStatus();
      }

      return result;
    } catch (err) {
      if (cmdType === 'bash') {
        slot.isRunningBash = false;
        if (this.activeSlot !== slot) {
          this.scheduleIdleGc(slot);
        }
        this.emitPoolStatus();
      } else if (cmdType === 'prompt') {
        slot.isStreaming = prevStreaming;
        slot.runStartedAt = prevStreaming ? slot.runStartedAt : null;
        if (this.activeSlot !== slot && !slot.isStreaming && !slot.isRunningBash) {
          this.scheduleIdleGc(slot);
        }
        this.emitPoolStatus();
      }
      throw err;
    }
  }

  /** 将扩展交互弹窗回复精准路由给发起该弹窗的 Worker */
  public sendExtensionUiResponse(payload: {
    id: string;
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
  }): void {
    const allSlots: WorkerSlot[] = [];
    if (this.activeSlot) allSlots.push(this.activeSlot);
    allSlots.push(...this.backgroundSlots.values());

    for (const slot of allSlots) {
      if (slot.pendingDialogs.has(payload.id)) {
        slot.pendingDialogs.delete(payload.id);
        if (slot.pendingDialogs.size === 0) {
          slot.needsAttention = false;
        }
        slot.bridge.sendExtensionUiResponse(payload);
        this.emitPoolStatus();
        return;
      }
    }

    // 兜底直接交由当前前台 Worker
    this.activeSlot?.bridge.sendExtensionUiResponse(payload);
  }

  /** 停止指定会话关联的前/后台 Worker 并清除未读徽章（用于删除会话前彻底释放文件锁） */
  public async disposeSession(sessionId?: string, sessionFile?: string): Promise<void> {
    this.clearUnreadForSession(sessionId, sessionFile);
    const fileKey = normPathKey(sessionFile);
    const matches = (slot: WorkerSlot) =>
      Boolean(
        (sessionId && slot.sessionId === sessionId) ||
          (fileKey && normPathKey(slot.sessionFile) === fileKey)
      );

    const toStop: WorkerSlot[] = [];
    let clearedActive = false;
    if (this.activeSlot && matches(this.activeSlot)) {
      toStop.push(this.activeSlot);
      this.activeSlot = null;
      clearedActive = true;
    }
    for (const [key, slot] of this.backgroundSlots.entries()) {
      if (matches(slot)) {
        this.backgroundSlots.delete(key);
        toStop.push(slot);
      }
    }
    for (const s of toStop) {
      this.cancelIdleGc(s);
    }
    await Promise.all(toStop.map((s) => s.bridge.stop().catch(() => {})));
    if (clearedActive) {
      this.emit('runtime', this.getRuntimeInfo());
    }
    if (toStop.length > 0) {
      this.emitPoolStatus();
    }
  }

  /** 停止所有工作目录位于 targetDir（或其子目录）的 Worker（用于 Windows 下清理 Git Worktree 前释放目录锁） */
  public async stopWorkersInDir(targetDir: string): Promise<void> {
    const dirNorm = normPathKey(targetDir).replace(/\\+$/, '');
    if (!dirNorm) return;
    const isInside = (cwd: string) => {
      const c = normPathKey(cwd).replace(/\\+$/, '');
      return c === dirNorm || c.startsWith(`${dirNorm}\\`);
    };

    const toStop: WorkerSlot[] = [];
    let clearedActive = false;
    if (this.activeSlot && isInside(this.activeSlot.cwd)) {
      toStop.push(this.activeSlot);
      this.activeSlot = null;
      clearedActive = true;
    }
    for (const [key, slot] of this.backgroundSlots.entries()) {
      if (isInside(slot.cwd)) {
        this.backgroundSlots.delete(key);
        toStop.push(slot);
      }
    }
    for (const s of toStop) {
      this.cancelIdleGc(s);
    }
    await Promise.all(toStop.map((s) => s.bridge.stop().catch(() => {})));
    if (clearedActive) {
      this.emit('runtime', this.getRuntimeInfo());
    }
    if (toStop.length > 0) {
      this.emitPoolStatus();
    }
  }

  /** 优雅停止全部前后台 Worker（用于退出应用或内核热更新） */
  public async stop(): Promise<void> {
    const toStop: WorkerSlot[] = [];
    if (this.activeSlot) {
      toStop.push(this.activeSlot);
      this.activeSlot = null;
    }
    for (const slot of this.backgroundSlots.values()) {
      toStop.push(slot);
    }
    this.backgroundSlots.clear();

    for (const slot of toStop) {
      this.cancelIdleGc(slot);
    }
    await Promise.all(toStop.map((s) => s.bridge.stop().catch(() => {})));
    this.emitPoolStatus();
  }

  // ==================== 内部调度与通知逻辑 ====================

  private async createAndStartSlot(
    cwd: string,
    sessionPath?: string,
    title?: string,
    explicitLoadout?: SessionLoadout
  ): Promise<WorkerSlot> {
    this.enforceMaxWorkers();

    const prefs = getSessionPreferences();
    const resolvedLoadout = normalizeSessionLoadout(
      explicitLoadout ||
        (sessionPath ? getSavedSessionLoadout(undefined, sessionPath) : null) ||
        buildDefaultSessionLoadout()
    );
    const resolvedSig = getSessionLoadoutSignature(resolvedLoadout);
    const allMcpNames = getConfiguredMcpServerNames(cwd);
    const launchOverrides = buildPiLaunchOverridesForLoadout(
      resolvedLoadout,
      allMcpNames,
      prefs.defaultSafetyMode
    );

    const bridge = new PiRpcBridge();
    const slot: WorkerSlot = {
      slotId: `worker-${++this.slotSeq}`,
      bridge,
      cwd,
      sessionId: '',
      sessionFile: sessionPath,
      title: title || '新对话',
      isStreaming: false,
      isRunningBash: false,
      needsAttention: false,
      runStartedAt: null,
      lastActiveAt: Date.now(),
      idleGcTimer: null,
      pendingDialogs: new Map<string, Record<string, unknown>>(),
      statuses: new Map<string, string>(),
      widgets: new Map<string, WorkerWidgetSnapshot>(),
      appliedLoadout: resolvedLoadout,
      appliedLoadoutSig: resolvedSig,
      appliedDefaultSafetyMode: prefs.defaultSafetyMode,
    };

    bridge.on('event', (record: Record<string, unknown>) => {
      this.handleWorkerEvent(slot, record);
    });

    bridge.on('runtime', (info: BridgeRuntimeInfo) => {
      if (this.activeSlot === slot) {
        if (!info.connected) {
          slot.isStreaming = false;
          slot.isRunningBash = false;
          slot.needsAttention = false;
          this.emitPoolStatus();
        }
        this.emit('runtime', info);
      } else if (!info.connected) {
        // 后台 Worker 若意外退出，立刻清理避免侧边栏留下僵尸运行态蓝点
        slot.isStreaming = false;
        slot.isRunningBash = false;
        slot.needsAttention = false;
        this.cancelIdleGc(slot);
        for (const [k, s] of this.backgroundSlots.entries()) {
          if (s === slot) {
            this.backgroundSlots.delete(k);
            break;
          }
        }
        this.emitPoolStatus();
      }
    });

    await bridge.start(cwd, sessionPath, launchOverrides);
    await this.refreshSlotIdentity(slot);
    return slot;
  }

  private async refreshSlotIdentity(slot: WorkerSlot): Promise<void> {
    try {
      const st = await slot.bridge.sendCommand<{
        sessionId?: string;
        sessionFile?: string;
        sessionName?: string;
        isStreaming?: boolean;
      }>({ type: 'get_state' }, 4000);
      if (st?.sessionId) slot.sessionId = st.sessionId;
      if (st?.sessionFile) slot.sessionFile = st.sessionFile;
      if (st?.sessionName?.trim()) slot.title = st.sessionName.trim();
      if (typeof st?.isStreaming === 'boolean') slot.isStreaming = st.isStreaming;
      // 新建会话首次生成 sessionId/sessionFile 后同步持久化其已生效能力清单，切回时自动还原
      if ((slot.sessionId || slot.sessionFile) && !getSavedSessionLoadout(slot.sessionId, slot.sessionFile)) {
        saveSessionLoadout(slot.sessionId, slot.sessionFile, slot.appliedLoadout);
      }
    } catch {
      // 忽略探查超时
    }
  }

  private parkSlotInBackground(slot: WorkerSlot): void {
    // 统一使用不可变的 slot.slotId 作为 Map Key，彻底杜绝 sessionId 后置写入导致的 Key 漂移与 GC 泄漏
    this.backgroundSlots.set(slot.slotId, slot);
    if (!slot.isStreaming && !slot.isRunningBash) {
      this.scheduleIdleGc(slot);
    }
    this.enforceMaxWorkers();
  }

  private scheduleIdleGc(slot: WorkerSlot): void {
    this.cancelIdleGc(slot);
    slot.idleGcTimer = setTimeout(() => {
      if (this.activeSlot === slot) return;
      if (slot.isStreaming || slot.isRunningBash || slot.needsAttention) return;
      this.backgroundSlots.delete(slot.slotId);
      void slot.bridge.stop();
      this.emitPoolStatus();
    }, IDLE_BACKGROUND_GC_MS);
  }

  private cancelIdleGc(slot: WorkerSlot): void {
    if (slot.idleGcTimer) {
      clearTimeout(slot.idleGcTimer);
      slot.idleGcTimer = null;
    }
  }

  /** 超过并发上限时，优先回收最久未活跃的空闲后台 Worker */
  private enforceMaxWorkers(): void {
    const total = (this.activeSlot ? 1 : 0) + this.backgroundSlots.size;
    if (total < MAX_CONCURRENT_WORKERS) return;

    const idleCandidates = Array.from(this.backgroundSlots.entries())
      .filter(([, s]) => !s.isStreaming && !s.isRunningBash && !s.needsAttention)
      .sort((a, b) => a[1].lastActiveAt - b[1].lastActiveAt);

    for (const [key, slot] of idleCandidates) {
      this.cancelIdleGc(slot);
      this.backgroundSlots.delete(key);
      void slot.bridge.stop();
      if ((this.activeSlot ? 1 : 0) + this.backgroundSlots.size < MAX_CONCURRENT_WORKERS) {
        break;
      }
    }
  }

  private handleWorkerEvent(slot: WorkerSlot, record: Record<string, unknown>): void {
    const type = String(record.type || '');
    const isForeground = this.activeSlot === slot;
    slot.lastActiveAt = Date.now();

    if (type === 'agent_start') {
      slot.isStreaming = true;
      slot.runStartedAt = Date.now();
      this.cancelIdleGc(slot);
      this.emitPoolStatus();
    } else if (type === 'agent_settled') {
      const elapsedMs = slot.runStartedAt ? Date.now() - slot.runStartedAt : 0;
      slot.isStreaming = false;
      slot.runStartedAt = null;

      const finalizeSettled = () => {
        const stillForeground = this.activeSlot === slot;
        if (!stillForeground) {
          // 后台任务完成：标亮未读绿点、发系统通知并预约空闲回收
          const badgeKey = slot.sessionId || normPathKey(slot.sessionFile) || slot.slotId;
          this.unreadCompleted.set(badgeKey, {
            sessionId: slot.sessionId,
            sessionFile: slot.sessionFile,
            cwd: slot.cwd,
            title: slot.title || '后台会话',
            status: 'completed',
            updatedAt: Date.now(),
          });
          this.scheduleIdleGc(slot);
          this.maybeShowDesktopNotification({
            title: 'Pi Shell · 后台任务已完成',
            body: `「${slot.title || '后台会话'}」已完成响应，点击立即查看`,
            slot,
          });
        } else {
          // 前台长任务（>3s）完成且窗口不在焦点时，也礼貌提醒用户回来查看
          const win = this.getWindow();
          const isWinFocused = Boolean(win && !win.isDestroyed() && win.isFocused());
          if (!isWinFocused && elapsedMs >= 3000) {
            this.maybeShowDesktopNotification({
              title: 'Pi Shell · 任务已完成',
              body: `「${slot.title || '当前会话'}」已完成响应`,
              slot,
            });
          }
        }
        this.emitPoolStatus();
      };

      // 新建会话首轮落盘后可能尚未回填 sessionFile：立即刷新一次，防止 30s 后台 GC 回收后点击桌面通知丢失目标会话路径
      if (!slot.sessionFile || !slot.sessionId) {
        void this.refreshSlotIdentity(slot).finally(finalizeSettled);
      } else {
        finalizeSettled();
      }
    } else if (type === 'session_info_changed' && typeof record.name === 'string') {
      slot.title = record.name.trim() || slot.title;
    } else if (type === 'extension_ui_request') {
      const method = String(record.method || '');
      const reqId = typeof record.id === 'string' ? record.id : '';
      if (method === 'setStatus' && typeof record.statusKey === 'string') {
        if (record.statusKey === '__pi_shell_session_replaced__') {
          // 内部换会话瞬态信号（如 /handoff ctx.newSession）：绝不持久化到 slot.statuses，并在非空时同步新会话身份
          slot.statuses.delete('__pi_shell_session_replaced__');
          if (typeof record.statusText === 'string' && record.statusText.length > 0) {
            try {
              const parsed = JSON.parse(record.statusText) as {
                sessionId?: string;
                sessionFile?: string;
              };
              if (parsed.sessionId) slot.sessionId = parsed.sessionId;
              if (parsed.sessionFile) slot.sessionFile = parsed.sessionFile;
              slot.title = '新对话';
            } catch {
              // 忽略非 JSON 字符串容错
            }
            void this.refreshSlotIdentity(slot).finally(() => {
              this.emitPoolStatus();
            });
          }
        } else if (typeof record.statusText === 'string' && record.statusText.length > 0) {
          slot.statuses.set(record.statusKey, record.statusText);
        } else {
          slot.statuses.delete(record.statusKey);
        }
      } else if (method === 'setWidget' && typeof record.widgetKey === 'string') {
        if (Array.isArray(record.widgetLines) && record.widgetLines.length > 0) {
          slot.widgets.set(record.widgetKey, {
            lines: (record.widgetLines as unknown[]).map(String),
            placement:
              record.widgetPlacement === 'belowEditor' ? 'belowEditor' : 'aboveEditor',
          });
        } else {
          slot.widgets.delete(record.widgetKey);
        }
      } else if (['select', 'confirm', 'input', 'editor'].includes(method) && reqId) {
        slot.pendingDialogs.set(reqId, record);
        const win = this.getWindow();
        const isWinFocused = Boolean(win && !win.isDestroyed() && win.isFocused());
        if (!isForeground) {
          slot.needsAttention = true;
          this.emitPoolStatus();
        }
        if (!isForeground || !isWinFocused) {
          this.maybeShowDesktopNotification({
            title: 'Pi Shell · 等待你的确认',
            body: `「${slot.title || '会话'}」需要你确认一项操作`,
            slot,
          });
        }
      }
    }

    // 严格隔离：仅前台活跃 Worker 将原始流事件转发给主界面渲染层
    if (isForeground) {
      this.emit('event', record);
    }
  }

  private maybeShowDesktopNotification(opts: {
    title: string;
    body: string;
    slot: WorkerSlot;
  }): void {
    if (!this.notificationsEnabled) return;
    if (!Notification.isSupported()) return;
    try {
      const notif = new Notification({
        title: opts.title,
        body: opts.body,
        icon: fs.existsSync(this.iconPath) ? this.iconPath : undefined,
        silent: false,
      });
      notif.on('click', () => {
        const win = this.getWindow();
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
        }
        if (opts.slot.sessionId || opts.slot.sessionFile) {
          this.emit('focus-session', {
            sessionId: opts.slot.sessionId,
            sessionFile: opts.slot.sessionFile,
            cwd: opts.slot.cwd,
          });
        }
      });
      notif.show();
    } catch {
      // 忽略系统通知权限关闭或平台差异
    }
  }

  private emitPoolStatus(): void {
    this.emit('pool-status', {
      activeSessionId: this.activeSlot?.sessionId || null,
      workers: this.getPoolBadges(),
    });
  }
}

export function getPoolIconPath(): string {
  const raw = path.join(__dirname, '..', 'build', 'icon.png');
  // 打包态将 app.asar 替换为 app.asar.unpacked，确保 Windows 原生 Toast 通知能读取到真实图标文件
  return raw.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
}
