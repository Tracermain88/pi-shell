/**
 * ============================================================
 * 【模块说明】Pi Shell 桌面客户端主界面总控（src/App.tsx）
 * 【核心架构与布局】
 *   1. 原生桥接与同步：连接 Electron 主进程的 PiRpcBridge（`pi --mode rpc`），
 *      同步拉取 get_state、get_messages、get_available_models、get_commands、
 *      get_session_stats、get_tree 与磁盘原生 .jsonl 会话列表。
 *   2. 完整实时流式协议处理：message_start / message_update / message_end、
 *      tool_execution_*、queue_update 与 9 类原生 Extension UI 子协议。
 *   3. Antigravity 2.0 极简现代桌面布局：
 *      - 一体化 40px 无边框拖拽顶栏（TopHeader）+ 通顶左侧导航栏（SessionSidebar）
 *      - 彻底取消独立底部状态栏，所有模型/思考/附件/水位控制内聚于对话框（Composer）
 *      - 空会话时对话框优雅垂直居中（75%+ 纯净留白），开始对话后自然沉底并与消息流同轴对齐
 * ============================================================
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SessionSidebar } from './components/SessionSidebar';
import { TopHeader, type MainViewTab } from './components/TopHeader';
import { MessageList } from './components/MessageList';
import { Composer } from './components/Composer';
import { TaskStepsTracker } from './components/TaskStepsTracker';
import { TreeDrawer } from './components/TreeDrawer';
import { TracePanoramaView } from './components/trace/TracePanoramaView';
import { BrowserDrawer } from './components/BrowserDrawer';
import { FilePreviewDrawer } from './components/FilePreviewDrawer';
import { GitChangesDrawer } from './components/GitChangesDrawer';
import { CapabilitiesPanel } from './components/CapabilitiesPanel';
import { SkillsManagerView } from './components/SkillsManagerView';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import { ContextMenu } from './components/ContextMenu';
import { ResizeHandle } from './components/ResizeHandle';
import { SettingsModal } from './components/SettingsModal';
import { ExtensionUiHost, type NotifyToast } from './components/ExtensionUiHost';
import { liveTelemetryStore } from './utils/liveTelemetryStore';
import {
  buildPersistedSessionTrace,
  overlayLiveStreamingTrace,
  toSimpleDrawerReport,
} from './utils/sessionTraceBuilder';
import type { PiSessionEntry, TraceJumpAnchor } from './types/trace';
import type {
  AntigravityState,
  BridgeRuntimeInfo,
  GitCheckpointRecord,
  GitWorkspaceStatus,
  GitWorktreeInfo,
  LiveToolExecution,
  LiveUserBashState,
  NativeSessionSummary,
  PiAgentMessage,
  PiEnvironmentSnapshot,
  PiExtensionUiRequest,
  PiForkMessageItem,
  PiImageContent,
  PiModel,
  PiSessionState,
  PiSessionStats,
  PiSlashCommand,
  PiTextContent,
  PiThinkingContent,
  PiThinkingLevel,
  PiToolCallContent,
  PiTreeNode,
  PiUpdateStatus,
  SessionLoadout,
  SessionPreferences,
  SkillLibraryResponse,
  TurnPerformanceMetrics,
  WorkerSessionBadge,
} from './types/pi';

/** 3 大可拖拽布局区域的本地持久化键与默认宽度边界 */
const LAYOUT_STORAGE_KEY = 'pi-shell:layout-widths-v1';
const DEFAULT_SIDEBAR_WIDTH = 248;
const DEFAULT_CHAT_WIDTH = 760;
const DEFAULT_CAPABILITIES_WIDTH = 260;
const DEFAULT_RIGHT_DRAWER_WIDTH = 360;
const DEFAULT_WIDE_DRAWER_WIDTH = 540;

const ALL_BUILTIN_TOOL_GROUP_IDS: SessionLoadout['toolGroups'] = [
  'web',
  'browser',
  'codemode',
  'subagent',
  'interactive',
];

/** 5 组内置工具默认全部常开；仅 Skills / MCP 默认不挂载 */
const EMPTY_LOADOUT: SessionLoadout = {
  skills: [],
  toolGroups: ALL_BUILTIN_TOOL_GROUP_IDS,
  mcpServers: [],
  contextFiles: true,
};

/** 与 electron/skillsLibrary.ts 的 getSessionLoadoutSignature 保持一致：仅关注 skills / mcpServers / contextFiles */
function computeLoadoutSig(loadout: SessionLoadout): string {
  return JSON.stringify({
    s: [...loadout.skills].map((p) => p.trim().replace(/\//g, '\\').toLowerCase()).sort(),
    m: [...loadout.mcpServers].sort(),
    c: Boolean(loadout.contextFiles),
  });
}

interface LayoutWidths {
  sidebarWidth: number;
  chatWidth: number;
  capabilitiesDrawerWidth: number;
  rightDrawerWidth: number;
  wideDrawerWidth: number;
}

/** 从 localStorage 安全恢复上次拖动保存的各模块宽度 */
function loadSavedLayoutWidths(): LayoutWidths {
  const fallback: LayoutWidths = {
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    chatWidth: DEFAULT_CHAT_WIDTH,
    capabilitiesDrawerWidth: DEFAULT_CAPABILITIES_WIDTH,
    rightDrawerWidth: DEFAULT_RIGHT_DRAWER_WIDTH,
    wideDrawerWidth: DEFAULT_WIDE_DRAWER_WIDTH,
  };
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LayoutWidths>;
    return {
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? Math.min(420, Math.max(192, parsed.sidebarWidth))
          : fallback.sidebarWidth,
      chatWidth:
        typeof parsed.chatWidth === 'number'
          ? Math.min(1320, Math.max(520, parsed.chatWidth))
          : fallback.chatWidth,
      capabilitiesDrawerWidth:
        typeof parsed.capabilitiesDrawerWidth === 'number'
          ? Math.min(420, Math.max(220, parsed.capabilitiesDrawerWidth))
          : fallback.capabilitiesDrawerWidth,
      rightDrawerWidth:
        typeof parsed.rightDrawerWidth === 'number'
          ? Math.min(640, Math.max(280, parsed.rightDrawerWidth))
          : fallback.rightDrawerWidth,
      wideDrawerWidth:
        typeof parsed.wideDrawerWidth === 'number'
          ? Math.min(980, Math.max(340, parsed.wideDrawerWidth))
          : fallback.wideDrawerWidth,
    };
  } catch {
    return fallback;
  }
}

/** 在流式吐字过程中按 contentIndex 暂存各内容块 */
type StreamingBlock = PiTextContent | PiThinkingContent | PiToolCallContent;

interface ExtensionWidget {
  key: string;
  lines: string[];
  placement: 'aboveEditor' | 'belowEditor';
}

/** 构造一条初始空的流式助手消息 */
function createEmptyStreamingAssistant(base?: Partial<PiAgentMessage>): PiAgentMessage {
  return {
    role: 'assistant',
    content: [],
    model: base?.model,
    provider: base?.provider,
    stopReason: 'pending',
    timestamp: Date.now(),
  };
}

export function App() {
  const api = window.piShell;

  // ========== 1. 原生运行态与会话核心数据 ==========
  const [runtime, setRuntime] = useState<BridgeRuntimeInfo>({
    connected: false,
    cwd: api ? '' : 'workspace',
    agentDir: api ? '' : 'pi-agent',
    piVersion: 'v1.9.1',
  });
  const runtimeRef = useRef<BridgeRuntimeInfo>(runtime);
  runtimeRef.current = runtime;
  const [sessionState, setSessionState] = useState<PiSessionState | null>(null);
  const [sessionStats, setSessionStats] = useState<PiSessionStats | null>(null);
  const [models, setModels] = useState<PiModel[]>([]);
  const [thinkingLevels, setThinkingLevels] = useState<PiThinkingLevel[]>(['off']);
  const [commands, setCommands] = useState<PiSlashCommand[]>([]);
  const [updateStatus, setUpdateStatus] = useState<PiUpdateStatus | null>(null);
  const [hasShellUpdate, setHasShellUpdate] = useState<boolean>(false);

  // 界面工作台面板、主视图标签（对话 / 轨迹 / 技能库）、3 区域拖拽宽度与设置弹窗状态
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [mainCanvasMode, setMainCanvasMode] = useState<'chat' | 'trace_panorama' | 'skills'>('chat');
  const [rightPanel, setRightPanel] = useState<
    'none' | 'capabilities' | 'tree' | 'browser' | 'file' | 'git'
  >('capabilities');
  const [sessionPrefs, setSessionPrefs] = useState<SessionPreferences>({
    defaultProvider: '',
    defaultModel: '',
    defaultThinkingLevel: 'medium',
    defaultSafetyMode: 'auto',
    thinkingDisplayMode: 'collapsed',
    rightCapabilitiesDefaultOpen: true,
    defaultToolGroups: [],
  });
  const [skillsLibrary, setSkillsLibrary] = useState<SkillLibraryResponse>({
    skills: [],
    sources: [],
    sharedSkillsDir: 'D:\\aiwork\\agent-shared\\skills',
  });
  const [committedLoadout, setCommittedLoadout] = useState<SessionLoadout>(EMPTY_LOADOUT);
  const [stagedLoadout, setStagedLoadout] = useState<SessionLoadout>(EMPTY_LOADOUT);
  const stagedDirtyRef = useRef<boolean>(false);
  const rightPanelUserTouchedRef = useRef<boolean>(false);
  const [workerBadges, setWorkerBadges] = useState<WorkerSessionBadge[]>([]);
  const [gitStatus, setGitStatus] = useState<GitWorkspaceStatus | null>(null);
  const [worktreeInfo, setWorktreeInfo] = useState<GitWorktreeInfo | null>(null);
  const [checkpoints, setCheckpoints] = useState<GitCheckpointRecord[]>([]);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const [isLoadingGitStatus, setIsLoadingGitStatus] = useState<boolean>(false);
  const [liveUserBash, setLiveUserBash] = useState<LiveUserBashState | null>(null);
  const [browserNavRequest, setBrowserNavRequest] = useState<{
    url: string;
    reqId?: string;
    nonce: number;
  } | null>(null);
  const [filePreviewRequest, setFilePreviewRequest] = useState<{
    filePath: string;
    nonce: number;
  } | null>(null);
  const [layoutWidths, setLayoutWidths] = useState<LayoutWidths>(() => loadSavedLayoutWidths());
  const [activeResizeZone, setActiveResizeZone] = useState<'sidebar' | 'chat' | 'right' | null>(
    null
  );
  const mainCanvasRef = useRef<HTMLElement | null>(null);

  // 第 0 步：开局环境快照（规则、Skills、MCP）、权威持久化条目流与跨视图共享轨迹控制态
  const [envSnapshot, setEnvSnapshot] = useState<PiEnvironmentSnapshot | null>(null);
  const [sessionEntries, setSessionEntries] = useState<PiSessionEntry[]>([]);
  /** undefined 表示尚未拉取原生 entries（走 fallback_messages）；null 表示 resetLeaf 空活跃树 */
  const [entriesLeafId, setEntriesLeafId] = useState<string | null | undefined>(undefined);
  const [persistedTelemetryTick, setPersistedTelemetryTick] = useState<number>(0);
  const [liveTelemetryTick, setLiveTelemetryTick] = useState<number>(0);
  /** 与 activeSessionIdRef 严格同步的遥测桶 ID，确保事件写入与快照读取 100% 指向同一会话桶 */
  const [telemetrySessionId, setTelemetrySessionId] = useState<string>('__default__');
  const [traceDetailMode, setTraceDetailMode] = useState<'simple' | 'full'>('simple');
  const [traceScope, setTraceScope] = useState<'current_turn' | 'full_session'>('full_session');
  const [traceSelectedNodeId, setTraceSelectedNodeId] = useState<string | null>(null);
  const [traceInspectorTab, setTraceInspectorTab] = useState<'plain' | 'json'>('plain');
  const [traceScrollRequest, setTraceScrollRequest] = useState<{
    nodeId: string;
    nonce: number;
  } | null>(null);

  const entriesRef = useRef<PiSessionEntry[]>([]);
  const entriesLeafIdRef = useRef<string | null | undefined>(undefined);
  const activeSessionIdRef = useRef<string>('__default__');
  const sessionGenRef = useRef<number>(0);
  const entriesReqSeqRef = useRef<number>(0);
  const isStreamingRef = useRef<boolean>(false);

  const [jumpTarget, setJumpTarget] = useState<
    (TraceJumpAnchor & { nonce: number }) | null
  >(null);

  const [settingsModal, setSettingsModal] = useState<{
    isOpen: boolean;
    tab: 'providers' | 'antigravity' | 'extensions' | 'updater' | 'about';
  }>({
    isOpen: false,
    tab: 'providers',
  });
  /** Antigravity 插件实时状态（未安装时为 installed: false；绝不产生残余 UI） */
  const [antigravityState, setAntigravityState] = useState<AntigravityState | null>(null);
  /** 只读刷新序号与组件挂载标记：丢弃过期慢响应，写操作成功后递增序号防止旧响应回写 */
  const antigravityRefreshSeqRef = useRef(0);
  const antigravityMountedRef = useRef(true);
  /** 待二次确认删除的会话（用极简 React 内嵌弹窗彻底替代 Electron Windows 下会锁死输入框焦点的 window.confirm） */
  const [pendingDeleteSession, setPendingDeleteSession] = useState<NativeSessionSummary | null>(
    null
  );

  // 实时持久化各模块拖拽宽度偏好
  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layoutWidths));
    } catch {
      // 忽略存储配额限制
    }
  }, [layoutWidths]);

  // 磁盘原生会话列表、多工作区列表 & 树状分支数据
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [sessions, setSessions] = useState<NativeSessionSummary[]>([]);
  const [showAllWorkspaces, setShowAllWorkspaces] = useState<boolean>(false);

  // 实时性能遥测（输出速度 tok/s 与 Prompt 缓存命中率）
  const [perfMetrics, setPerfMetrics] = useState<TurnPerformanceMetrics>({
    tokensPerSecond: null,
    ttftMs: null,
    elapsedMs: null,
    cacheHitRate: null,
  });
  const turnStartMsRef = useRef<number | null>(null);
  const firstDeltaMsRef = useRef<number | null>(null);
  const streamCharCountRef = useRef<number>(0);
  const [treeData, setTreeData] = useState<{ tree: PiTreeNode[]; leafId: string | null }>({
    tree: [],
    leafId: null,
  });
  const [forkableMessages, setForkableMessages] = useState<PiForkMessageItem[]>([]);

  // 对话消息、流式重构缓冲与工具实时追踪
  const [messages, setMessages] = useState<PiAgentMessage[]>([]);
  const [streamingMessage, setStreamingMessage] = useState<PiAgentMessage | null>(null);
  const [liveTools, setLiveTools] = useState<Record<string, LiveToolExecution>>({});
  const streamingBlocksRef = useRef<StreamingBlock[]>([]);
  const toolArgBuffersRef = useRef<Record<number, string>>({});
  const toolStartTimesRef = useRef<Record<string, number>>({});

  // 输入框内容 & 运行中排队队列
  const [editorText, setEditorText] = useState<string>('');
  const [steeringQueue, setSteeringQueue] = useState<string[]>([]);
  const [followUpQueue, setFollowUpQueue] = useState<string[]>([]);

  // 原生 Extension UI 宿主状态
  const [dialogQueue, setDialogQueue] = useState<PiExtensionUiRequest[]>([]);
  const [toasts, setToasts] = useState<NotifyToast[]>([]);
  const [extensionStatuses, setExtensionStatuses] = useState<Record<string, string>>({});
  const [widgets, setWidgets] = useState<Record<string, ExtensionWidget>>({});

  /** 打开设置中心并定位到指定标签页 */
  const handleOpenSettings = useCallback(
    (tab: 'providers' | 'antigravity' | 'extensions' | 'updater' | 'about' = 'providers') => {
      setSettingsModal({ isOpen: true, tab });
    },
    []
  );

  useEffect(() => {
    antigravityMountedRef.current = true;
    return () => {
      antigravityMountedRef.current = false;
    };
  }, []);

  /** 静默拉取 Antigravity 状态（未安装插件或桥接不存在时零报错、零残留） */
  const refreshAntigravityState = useCallback(
    async (silent = false) => {
      if (!api?.getAntigravityState) {
        if (antigravityMountedRef.current) setAntigravityState(null);
        return;
      }
      const seq = ++antigravityRefreshSeqRef.current;
      try {
        const st = await api.getAntigravityState();
        if (!antigravityMountedRef.current || seq !== antigravityRefreshSeqRef.current) return;
        setAntigravityState(st);
      } catch {
        if (!silent) {
          // 静默容错：插件被删除或读取瞬时失败时不影响主界面
        }
      }
    },
    [api]
  );

  /** 刷新 Pi 当前可用模型列表（更新底部模型下拉框） */
  const handleRefreshPiModels = useCallback(async () => {
    if (!api) return;
    try {
      const modelRes = await api.sendCommand<{ models?: PiModel[] }>({
        type: 'get_available_models',
      });
      if (Array.isArray(modelRes?.models)) {
        setModels(modelRes.models);
      }
    } catch {
      // 忽略刷新模型列表异常
    }
  }, [api]);

  // 启动时静默检测 Antigravity 插件挂载状态；插件被删除时自动归零、无任何报错
  useEffect(() => {
    void refreshAntigravityState();
  }, [refreshAntigravityState]);

  // 设置弹窗打开时轻量探测一次（兼容热安装），关闭时重新拉取以同步顶栏 AGY 胶囊
  const prevSettingsOpenRef = useRef(false);
  useEffect(() => {
    const wasOpen = prevSettingsOpenRef.current;
    prevSettingsOpenRef.current = settingsModal.isOpen;
    if (!wasOpen && settingsModal.isOpen) {
      void refreshAntigravityState(true);
    } else if (wasOpen && !settingsModal.isOpen) {
      void refreshAntigravityState();
    }
  }, [settingsModal.isOpen, refreshAntigravityState]);

  // 仅在插件已安装时启用轻量定时 + 窗口聚焦静默探测；未安装时彻底零后台轮询开销
  useEffect(() => {
    if (!api?.getAntigravityState) return;
    if (!antigravityState?.installed) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshAntigravityState(true);
    }, 20_000);
    const onFocus = () => {
      void refreshAntigravityState(true);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [api, refreshAntigravityState, antigravityState?.installed]);

  /** 顶栏 AGY 入口摘要与侧栏健康账号数（按当前模型族精准取配额，避免 Claude 0% 误污染 Gemini 状态） */
  const antigravitySummary = useMemo(() => {
    if (!antigravityState?.installed) return null;
    const now = Date.now();
    const activeModelId = sessionState?.model?.id || '';
    const activeModelIsAgy = sessionState?.model?.provider === 'antigravity';
    const targetFamily: 'claude' | 'gemini' | null = activeModelIsAgy
      ? /claude/i.test(activeModelId)
        ? 'claude'
        : 'gemini'
      : null;

    let healthyCount = 0;
    let familyLowest: number | null = null;
    let overallLowest: number | null = null;
    for (const account of antigravityState.accounts) {
      const hasActiveCooldown = (['gemini', 'claude'] as const).some((family) => {
        const cooldown = account.cooldowns?.[family];
        return Boolean(cooldown && cooldown.until > now);
      });
      if (
        account.enabled &&
        !account.authRequired &&
        !account.tosIsolated &&
        !hasActiveCooldown
      ) {
        healthyCount += 1;
      }
      if (account.enabled && account.lastQuota?.ok) {
        for (const bucket of account.lastQuota.buckets) {
          if (typeof bucket.remainingPercent === 'number' && Number.isFinite(bucket.remainingPercent)) {
            overallLowest =
              overallLowest === null
                ? bucket.remainingPercent
                : Math.min(overallLowest, bucket.remainingPercent);
            if (targetFamily && bucket.family === targetFamily) {
              familyLowest =
                familyLowest === null
                  ? bucket.remainingPercent
                  : Math.min(familyLowest, bucket.remainingPercent);
            }
          }
        }
      }
    }
    return {
      installed: true,
      healthyCount,
      totalCount: antigravityState.accounts.length,
      lowestQuotaPercent: familyLowest ?? overallLowest,
      activeModelIsAgy,
    };
  }, [antigravityState, sessionState?.model?.provider, sessionState?.model?.id]);
  const antigravityHealthyCount = antigravitySummary?.healthyCount ?? 0;

  /** 刷新全量技能库（跨 Agent 共享库 + Pi 内置 + pi-plugins + 当前工作区 + 自定义目录） */
  const refreshSkillsLibrary = useCallback(
    async (cwdOverride?: string) => {
      if (!api?.listSkillsLibrary) return;
      try {
        const res = await api.listSkillsLibrary(cwdOverride || runtimeRef.current.cwd);
        setSkillsLibrary(res);
      } catch {
        // 忽略偶发扫描异常
      }
    },
    [api]
  );

  /** 同步当前活跃会话 Worker 实际已生效的能力清单（切会话/新建时强制同步暂存态，日常刷新保留未发暂存改动） */
  const syncActiveLoadoutFromBackend = useCallback(
    async (forceResetStaged = false) => {
      if (!api?.getActiveLoadout) return;
      try {
        const res = await api.getActiveLoadout();
        if (res?.activeLoadout) {
          setCommittedLoadout(res.activeLoadout);
          if (forceResetStaged || !stagedDirtyRef.current) {
            setStagedLoadout(res.activeLoadout);
            stagedDirtyRef.current = false;
          }
        }
      } catch {
        // 忽略
      }
    },
    [api]
  );
  /** 始终指向最新 syncActiveLoadoutFromBackend，供长生命周期事件监听（如桌面通知跳转）防闭包过时 */
  const syncActiveLoadoutFromBackendRef = useRef(syncActiveLoadoutFromBackend);
  syncActiveLoadoutFromBackendRef.current = syncActiveLoadoutFromBackend;

  const hasCapabilitiesPending = useMemo(
    () => computeLoadoutSig(stagedLoadout) !== computeLoadoutSig(committedLoadout),
    [stagedLoadout, committedLoadout]
  );
  // 在提交阶段同步脏标记 ref（避免在 useMemo 渲染期写 ref 的副作用）
  useEffect(() => {
    stagedDirtyRef.current = hasCapabilitiesPending;
  }, [hasCapabilitiesPending]);

  // 仅统计真正的按需外挂（Skills + MCP），内置工具默认常开不计入
  const capabilitiesActiveCount = useMemo(
    () => stagedLoadout.skills.length + stagedLoadout.mcpServers.length,
    [stagedLoadout]
  );

  /** 在左侧技能库或右侧能力栏切换某个技能在当前会话的暂存选中态（不立即重启进程，发消息后生效） */
  const handleToggleSkillInSession = useCallback((dirPath: string) => {
    const targetKey = dirPath.trim().replace(/\//g, '\\').toLowerCase();
    setStagedLoadout((prev) => {
      const exists = prev.skills.some(
        (p) => p.trim().replace(/\//g, '\\').toLowerCase() === targetKey
      );
      const nextSkills = exists
        ? prev.skills.filter((p) => p.trim().replace(/\//g, '\\').toLowerCase() !== targetKey)
        : [...prev.skills, dirPath];
      return { ...prev, skills: nextSkills };
    });
  }, []);

  /** 刷新当前工作区 Git 改动文件数、分支与 Worktree 隔离状态 */
  const refreshGitStatus = useCallback(
    async (cwdOverride?: string) => {
      if (!api?.getGitStatus) return;
      const targetCwd = cwdOverride || runtime.cwd;
      setIsLoadingGitStatus(true);
      try {
        const [res, wt] = await Promise.all([
          api.getGitStatus(targetCwd),
          api.inspectGitWorktree ? api.inspectGitWorktree(targetCwd).catch(() => null) : Promise.resolve(null),
        ]);
        setGitStatus(res);
        setWorktreeInfo(wt);
      } catch {
        // 忽略非 Git 目录或偶发异常
      } finally {
        setIsLoadingGitStatus(false);
      }
    },
    [api, runtime.cwd]
  );

  /** 拉取第 0 步：开局环境快照（规则文件 / Skills / MCP 清单） */
  const refreshEnvironmentSnapshot = useCallback(
    async (cwdOverride?: string) => {
      const targetCwd = cwdOverride || runtime.cwd;
      if (!api?.getEnvironmentSnapshot) {
        setEnvSnapshot({
          cwd: targetCwd,
          agentDir: runtime.agentDir,
          ruleFiles: [],
          skills: [
            {
              name: 'ui-browser-verify',
              description: '修改前端/界面代码后自动通过 playwright 浏览器检查控制台报错并截图验收',
              scope: 'global',
              filePath: 'D:\\aiwork\\piwork\\pi-agent\\skills\\ui-browser-verify\\SKILL.md',
            },
          ],
          mcpServers: [
            {
              name: 'playwright',
              scope: 'global',
              transport: 'stdio',
              target: 'node @playwright/mcp --browser chrome',
              description: '控制本地 Chrome 浏览器打开网页、交互、检查报错与截图验收',
              enabled: true,
              exposure: 'deferred',
            },
          ],
          globalAgentsMdPath: 'D:\\aiwork\\piwork\\pi-agent\\AGENTS.md',
          globalMcpJsonPath: 'D:\\aiwork\\piwork\\pi-agent\\mcp.json',
        });
        return;
      }
      try {
        const snap = await api.getEnvironmentSnapshot(targetCwd);
        setEnvSnapshot(snap);
      } catch {
        // 忽略偶发磁盘读异常
      }
    },
    [api, runtime.cwd, runtime.agentDir]
  );

  /** 无 Electron 时（浏览器预览 QA）主动加载一次环境快照 */
  useEffect(() => {
    if (!api) {
      void refreshEnvironmentSnapshot();
    }
  }, [api, refreshEnvironmentSnapshot]);

  /** 弹出一条自动消失的轻量通知 */
  const pushToast = useCallback(
    (message: string, notifyType: 'info' | 'warning' | 'error' = 'info') => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, message, notifyType }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  /** 后台静默检查 Pi 内核与 Pi Shell 外壳双轨更新状态 */
  const refreshUpdateStatus = useCallback(async () => {
    if (!api) return;
    try {
      if (api.checkPiUpdate) {
        const res = await api.checkPiUpdate();
        setUpdateStatus(res);
      }
    } catch {
      // 离线环境下静默忽略
    }

    try {
      if (api.checkShellUpdate) {
        const shellRes = await api.checkShellUpdate();
        setHasShellUpdate(Boolean(shellRes?.hasUpdate));
      }
    } catch {
      // 离线环境下静默忽略
    }
  }, [api]);

  /** 同步多工作区收藏列表 */
  const refreshWorkspaces = useCallback(async () => {
    if (!api?.getWorkspaces) return;
    try {
      const list = await api.getWorkspaces();
      if (Array.isArray(list) && list.length > 0) {
        setWorkspaces(list);
      }
    } catch {
      // 忽略
    }
  }, [api]);

  /** 扫描磁盘原生 .jsonl 会话列表 */
  const refreshNativeSessions = useCallback(
    async (cwdOverride?: string, includeAllOverride?: boolean) => {
      if (!api) return;
      const includeAll = includeAllOverride ?? showAllWorkspaces;
      const filterCwd = includeAll ? undefined : cwdOverride ?? runtime.cwd;
      try {
        const list = await api.listNativeSessions(filterCwd);
        setSessions(list);
      } catch {
        // 忽略偶发磁盘读冲突
      }
    },
    [api, showAllWorkspaces, runtime.cwd]
  );

  /** 重置当前会话的持久化轨迹条目缓存（切换会话/新建/分叉/切工作区时调用，防止跨会话串味） */
  const resetSessionTraceCache = useCallback((nextSessionId?: string) => {
    sessionGenRef.current += 1;
    isStreamingRef.current = false;
    entriesRef.current = [];
    entriesLeafIdRef.current = undefined;
    const resolvedId = nextSessionId || '__default__';
    activeSessionIdRef.current = resolvedId;
    setTelemetrySessionId(resolvedId);
    setSessionEntries([]);
    setEntriesLeafId(undefined);
    setTraceSelectedNodeId(null);
    setTraceScrollRequest(null);
  }, []);

  /** 向 Pi 全量拉取权威树条目（get_entries） */
  const fetchEntriesFull = useCallback(async () => {
    if (!api) return;
    const gen = sessionGenRef.current;
    const reqSeq = ++entriesReqSeqRef.current;
    try {
      const res = await api.sendCommand<{ entries?: PiSessionEntry[]; leafId?: string | null }>({
        type: 'get_entries',
      });
      if (gen !== sessionGenRef.current || reqSeq < entriesReqSeqRef.current) return;
      const list = Array.isArray(res?.entries) ? res.entries : [];
      const nextLeaf = res?.leafId ?? null;
      entriesRef.current = list;
      entriesLeafIdRef.current = nextLeaf;
      setSessionEntries(list);
      setEntriesLeafId(nextLeaf);
    } catch {
      // 容错：旧版或静态环境不支持 get_entries 时维持 fallback_messages 降级态
    }
  }, [api]);

  /** 运行期按 since 游标增量拉取新增持久化条目，若游标失效自动无感回退全量拉取 */
  const fetchEntriesIncremental = useCallback(async () => {
    if (!api) return;
    const current = entriesRef.current;
    if (current.length === 0) {
      await fetchEntriesFull();
      return;
    }
    const gen = sessionGenRef.current;
    const reqSeq = ++entriesReqSeqRef.current;
    const lastId = current[current.length - 1]?.id;
    if (!lastId) {
      await fetchEntriesFull();
      return;
    }
    try {
      const res = await api.sendCommand<{ entries?: PiSessionEntry[]; leafId?: string | null }>({
        type: 'get_entries',
        since: lastId,
      });
      if (gen !== sessionGenRef.current || reqSeq < entriesReqSeqRef.current) return;
      const delta = Array.isArray(res?.entries) ? res.entries : [];
      const nextLeaf = res?.leafId ?? null;
      if (delta.length > 0) {
        const existingIds = new Set(entriesRef.current.map((e) => e.id));
        const appended = delta.filter((e) => e && e.id && !existingIds.has(e.id));
        if (appended.length > 0) {
          const merged = [...entriesRef.current, ...appended];
          entriesRef.current = merged;
          setSessionEntries(merged);
        }
      }
      entriesLeafIdRef.current = nextLeaf;
      setEntriesLeafId(nextLeaf);
    } catch {
      // since 游标因分支重置/压缩等原因失效时，无感自动回退一次全量拉取
      await fetchEntriesFull();
    }
  }, [api, fetchEntriesFull]);

  /** 向 Pi 拉取全套最新会话状态、消息、权威条目、模型、命令、统计与分支树 */
  const syncFullSessionFromPi = useCallback(
    async (cwdForScan?: string) => {
      if (!api) return;
      const gen = sessionGenRef.current;
      const reqSeq = ++entriesReqSeqRef.current;
      try {
        const [st, msgRes, modelRes, thinkRes, cmdRes, statsRes, forkRes, treeRes, entriesRes] =
          await Promise.all([
            api.sendCommand<PiSessionState>({ type: 'get_state' }),
            api.sendCommand<{ messages: PiAgentMessage[] }>({ type: 'get_messages' }),
            api.sendCommand<{ models: PiModel[] }>({ type: 'get_available_models' }),
            api.sendCommand<{ levels: PiThinkingLevel[] }>({
              type: 'get_available_thinking_levels',
            }),
            api.sendCommand<{ commands: PiSlashCommand[] }>({ type: 'get_commands' }),
            api.sendCommand<PiSessionStats>({ type: 'get_session_stats' }),
            api.sendCommand<{ messages: PiForkMessageItem[] }>({ type: 'get_fork_messages' }),
            api.sendCommand<{ tree: PiTreeNode[]; leafId: string | null }>({ type: 'get_tree' }),
            api
              .sendCommand<{ entries?: PiSessionEntry[]; leafId?: string | null }>({
                type: 'get_entries',
              })
              .catch(() => null),
          ]);

        if (gen !== sessionGenRef.current) return;

        // 优先锁定当前活跃 sessionId，保障后续实时遥测桶读写 100% 隔离不串味
        if (st?.sessionId) {
          activeSessionIdRef.current = st.sessionId;
          setTelemetrySessionId(st.sessionId);
          if (api.listGitCheckpoints) {
            void api
              .listGitCheckpoints(st.sessionId)
              .then((cps) => {
                if (gen === sessionGenRef.current) {
                  setCheckpoints(Array.isArray(cps) ? cps : []);
                }
              })
              .catch(() => {});
          }
        }

        const currentlyStreaming = Boolean(st?.isStreaming || isStreamingRef.current);
        isStreamingRef.current = currentlyStreaming;
        setSessionState(
          st ? { ...st, isStreaming: currentlyStreaming } : st
        );
        if (!currentlyStreaming) {
          setMessages(msgRes?.messages || []);
        } else {
          setMessages((prev) => (prev.length > 0 ? prev : msgRes?.messages || []));
        }
        setModels(modelRes?.models || []);
        setThinkingLevels(thinkRes?.levels || ['off']);
        setCommands(cmdRes?.commands || []);
        setSessionStats(statsRes || null);
        setForkableMessages(forkRes?.messages || []);
        setTreeData(treeRes || { tree: [], leafId: null });

        if (entriesRes && reqSeq >= entriesReqSeqRef.current) {
          const list = Array.isArray(entriesRes.entries) ? entriesRes.entries : [];
          const nextLeaf = entriesRes.leafId ?? null;
          entriesRef.current = list;
          entriesLeafIdRef.current = nextLeaf;
          setSessionEntries(list);
          setEntriesLeafId(nextLeaf);
        }

        // 当整场会话已有缓存读取记录且本轮尚未覆写缓存命中率时，同步会话级缓存命中率
        if (statsRes?.tokens) {
          const { input, cacheRead } = statsRes.tokens;
          if (cacheRead > 0 && input + cacheRead > 0) {
            const sessionRate = Math.round((cacheRead / (input + cacheRead)) * 100);
            setPerfMetrics((prev) =>
              prev.cacheHitRate !== null ? prev : { ...prev, cacheHitRate: sessionRate }
            );
          }
        }
        await refreshWorkspaces();
        await refreshNativeSessions(cwdForScan);
        await refreshEnvironmentSnapshot(cwdForScan);
        void refreshSkillsLibrary(cwdForScan);
        void syncActiveLoadoutFromBackend(false);
        void refreshGitStatus(cwdForScan);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '同步 Pi 状态失败', 'error');
      }
    },
    [
      api,
      pushToast,
      refreshNativeSessions,
      refreshWorkspaces,
      refreshEnvironmentSnapshot,
      refreshSkillsLibrary,
      syncActiveLoadoutFromBackend,
      refreshGitStatus,
    ]
  );

  // 持有最新同步函数引用，避免长驻 api.onEvent 闭包读到切换工作区之前的过时 cwd / showAllWorkspaces
  const syncFullSessionRef = useRef(syncFullSessionFromPi);
  const refreshNativeSessionsRef = useRef(refreshNativeSessions);
  const fetchEntriesIncrementalRef = useRef(fetchEntriesIncremental);
  const refreshGitStatusRef = useRef(refreshGitStatus);
  useEffect(() => {
    syncFullSessionRef.current = syncFullSessionFromPi;
    refreshNativeSessionsRef.current = refreshNativeSessions;
    fetchEntriesIncrementalRef.current = fetchEntriesIncremental;
    refreshGitStatusRef.current = refreshGitStatus;
  }, [syncFullSessionFromPi, refreshNativeSessions, fetchEntriesIncremental, refreshGitStatus]);

  // 支持桌面端快捷键：Ctrl+K 呼出全局搜索命令面板；Ctrl+, 呼出设置中心；全景态 Esc 按严格优先级分层回退
  // 优先级：弹窗/灯箱/右键菜单 → 输入框失焦 → 收起右侧附属抽屉（文件预览/分支树/改动） → 退出全景返回对话
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (dialogQueue.length > 0) return;
        setIsCommandPaletteOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        if (dialogQueue.length > 0) return;
        handleOpenSettings('providers');
        return;
      }
      if (e.key === 'Escape' && (mainCanvasMode === 'trace_panorama' || mainCanvasMode === 'skills')) {
        if (
          isCommandPaletteOpen ||
          settingsModal.isOpen ||
          pendingDeleteSession ||
          dialogQueue.length > 0
        ) {
          return;
        }
        if (document.querySelector('[data-trace-lightbox="true"]')) return;
        if (document.querySelector('[role="menu"]')) return;

        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLInputElement ||
          activeEl instanceof HTMLTextAreaElement ||
          activeEl instanceof HTMLSelectElement
        ) {
          activeEl.blur();
          e.preventDefault();
          return;
        }

        if (
          mainCanvasMode === 'trace_panorama' &&
          (rightPanel === 'file' || rightPanel === 'tree' || rightPanel === 'git')
        ) {
          e.preventDefault();
          setRightPanel('none');
          return;
        }

        e.preventDefault();
        setMainCanvasMode('chat');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleOpenSettings,
    mainCanvasMode,
    rightPanel,
    isCommandPaletteOpen,
    settingsModal.isOpen,
    pendingDeleteSession,
    dialogQueue.length,
  ]);

  // ========== 2. 启动桥接并订阅 Pi 实时流式事件 ==========
  useEffect(() => {
    if (!api) return;

    const unsubRuntime = api.onRuntimeChange((info) => {
      setRuntime(info);
    });

    // 监听 Pi 内置浏览器扩展发起的打开/关闭面板指令：用时自动弹出，不用时可随时关闭
    const unsubBrowserNav = api.onBrowserNavigateRequest?.(({ reqId, url }) => {
      setRightPanel('browser');
      setBrowserNavRequest({ url, reqId, nonce: Date.now() });
    });
    const unsubBrowserClose = api.onBrowserCloseRequest?.(() => {
      setRightPanel((cur) => (cur === 'browser' ? 'none' : cur));
      api.focusMainWindow?.();
    });

    const unsubPoolStatus = api.onPoolStatusChange?.((payload) => {
      if (Array.isArray(payload?.workers)) {
        setWorkerBadges(payload.workers);
      }
    });

    const unsubFocusSession = api.onFocusSessionRequest?.((payload) => {
      if (!payload?.sessionFile && !payload?.sessionId) return;
      setMainCanvasMode('chat');
      // 若通知指向的就是当前前台正在查看的会话，只切换回聊天画布，绝不清屏打断流式消息
      if (payload.sessionId && payload.sessionId === activeSessionIdRef.current) {
        return;
      }
      void (async () => {
        try {
          setMessages([]);
          setLiveTools({});
          setLiveUserBash(null);
          setCheckpoints([]);
          setStreamingMessage(null);
          setDialogQueue([]);
          setExtensionStatuses({});
          setWidgets({});
          streamingBlocksRef.current = [];
          toolArgBuffersRef.current = {};
          setSteeringQueue([]);
          setFollowUpQueue([]);
          resetSessionTraceCache(payload.sessionId);
          if (api.activateSession) {
            const info = await api.activateSession({
              cwd: payload.cwd || runtimeRef.current.cwd,
              sessionPath: payload.sessionFile,
              sessionId: payload.sessionId,
            });
            setRuntime(info);
            await syncFullSessionRef.current(info.cwd);
            // 强制以目标会话真实生效的能力清单重置暂存态，防止原会话未发送的暂存改动串入
            await syncActiveLoadoutFromBackendRef.current(true);
          }
        } catch {
          // 忽略偶发跳转异常
        }
      })();
    });

    const unsubEvent = api.onEvent((event) => {
      const type = String(event.type || '');

      // 全量实时 RPC 事件同步喂入按 sessionId 隔离的实时遥测状态机（精准记录 TTFT、工具耗时与瞬态重试）
      liveTelemetryStore.ingestRpcEvent(activeSessionIdRef.current, event, {
        leafId: entriesLeafIdRef.current ?? null,
      });
      if (
        type === 'message_end' ||
        type === 'tool_execution_end' ||
        type === 'auto_retry_start' ||
        type === 'auto_retry_end' ||
        type === 'summarization_retry_scheduled' ||
        type === 'summarization_retry_attempt_start' ||
        type === 'summarization_retry_finished' ||
        type === 'compaction_start' ||
        type === 'compaction_end' ||
        type === 'extension_error' ||
        type === 'bash_execution_update'
      ) {
        setPersistedTelemetryTick((v) => v + 1);
        setLiveTelemetryTick((v) => v + 1);
      } else if (
        type === 'message_start' ||
        type === 'tool_execution_start' ||
        type === 'tool_execution_update'
      ) {
        setLiveTelemetryTick((v) => v + 1);
      }

      // 运行期在 turn_end / entry_appended 时使用 since 游标增量拉取新落盘条目
      if (type === 'turn_end' || type === 'entry_appended') {
        void fetchEntriesIncrementalRef.current();
        return;
      }

      // 原生 `!` / `!!` 快捷终端命令流式输出（官方 json.md: delta 字段）
      if (type === 'bash_execution_update') {
        const delta =
          typeof event.delta === 'string'
            ? event.delta
            : typeof event.output === 'string'
              ? event.output
              : '';
        if (delta) {
          setLiveUserBash((prev) => (prev ? { ...prev, output: prev.output + delta } : prev));
        }
        return;
      }

      // ---------- A. 扩展 UI 子协议 ----------
      if (type === 'extension_ui_request') {
        const req = event as unknown as PiExtensionUiRequest;
        if (
          req.method === 'select' ||
          req.method === 'confirm' ||
          req.method === 'input' ||
          req.method === 'editor'
        ) {
          setDialogQueue((prev) => (prev.some((d) => d.id === req.id) ? prev : [...prev, req]));
        } else if (req.method === 'notify' && req.message) {
          pushToast(req.message, req.notifyType || 'info');
        } else if (req.method === 'setStatus' && req.statusKey) {
          // 捕获扩展内建新会话（如 /handoff ctx.newSession）发出的瞬态换会话信号：绝不写入底栏状态，并在非空时立即清屏同步新会话元信息
          if (req.statusKey === '__pi_shell_session_replaced__') {
            if (req.statusText) {
              let nextSessionId: string | undefined;
              let nextSessionFile: string | undefined;
              try {
                const parsed = JSON.parse(req.statusText) as {
                  sessionId?: string;
                  sessionFile?: string;
                };
                if (parsed.sessionId) nextSessionId = parsed.sessionId;
                if (parsed.sessionFile) nextSessionFile = parsed.sessionFile;
              } catch {
                // 忽略非 JSON 负载容错
              }
              setMessages([]);
              setStreamingMessage(null);
              setLiveTools({});
              setCheckpoints([]);
              setLiveUserBash(null);
              setSteeringQueue([]);
              setFollowUpQueue([]);
              setPerfMetrics({
                tokensPerSecond: null,
                ttftMs: null,
                elapsedMs: null,
                cacheHitRate: null,
              });
              streamingBlocksRef.current = [];
              toolArgBuffersRef.current = {};
              toolStartTimesRef.current = {};
              resetSessionTraceCache(nextSessionId);
              setSessionState((prev) =>
                prev
                  ? {
                      ...prev,
                      ...(nextSessionId ? { sessionId: nextSessionId } : {}),
                      ...(nextSessionFile ? { sessionFile: nextSessionFile } : {}),
                      sessionName: undefined,
                      messageCount: 0,
                      pendingMessageCount: 0,
                    }
                  : prev
              );

              // 异步同步新会话元信息（sessionState / tree / entries / sessions），严禁调用 get_messages 覆盖紧随其后起跑的新会话流式消息
              const replacedGen = sessionGenRef.current;
              void (async () => {
                try {
                  const [st, treeRes, entriesRes] = await Promise.all([
                    api.sendCommand<PiSessionState>({ type: 'get_state' }).catch(() => null),
                    api
                      .sendCommand<{ tree: PiTreeNode[]; leafId: string | null }>({
                        type: 'get_tree',
                      })
                      .catch(() => null),
                    api
                      .sendCommand<{ entries?: PiSessionEntry[]; leafId?: string | null }>({
                        type: 'get_entries',
                      })
                      .catch(() => null),
                  ]);
                  if (replacedGen !== sessionGenRef.current) return;
                  if (st) {
                    if (st.sessionId) {
                      activeSessionIdRef.current = st.sessionId;
                      setTelemetrySessionId(st.sessionId);
                    }
                    setSessionState((prev) => ({
                      ...st,
                      isStreaming: Boolean(
                        st.isStreaming || isStreamingRef.current || prev?.isStreaming
                      ),
                    }));
                  }
                  if (treeRes) {
                    setTreeData(treeRes);
                  }
                  if (entriesRes && Array.isArray(entriesRes.entries)) {
                    if (
                      entriesRef.current.length === 0 ||
                      entriesRes.entries.length >= entriesRef.current.length
                    ) {
                      entriesRef.current = entriesRes.entries;
                      entriesLeafIdRef.current = entriesRes.leafId ?? null;
                      setSessionEntries(entriesRes.entries);
                      setEntriesLeafId(entriesRes.leafId ?? null);
                    }
                  }
                  await refreshNativeSessionsRef.current();
                } catch {
                  // 忽略偶发刷新异常
                }
              })();
            }
            return;
          }
          setExtensionStatuses((prev) => {
            const next = { ...prev };
            if (!req.statusText) {
              delete next[req.statusKey!];
            } else {
              next[req.statusKey!] = req.statusText;
            }
            return next;
          });
        } else if (req.method === 'setWidget' && req.widgetKey) {
          setWidgets((prev) => {
            const next = { ...prev };
            if (!req.widgetLines || req.widgetLines.length === 0) {
              delete next[req.widgetKey!];
            } else {
              next[req.widgetKey!] = {
                key: req.widgetKey!,
                lines: req.widgetLines,
                placement: req.widgetPlacement || 'aboveEditor',
              };
            }
            return next;
          });
        } else if (req.method === 'set_editor_text' && typeof req.text === 'string') {
          setEditorText(req.text);
        } else if (req.method === 'setTitle' && typeof req.title === 'string') {
          document.title = req.title ? `${req.title} — Pi Shell` : 'Pi Shell';
        }
        return;
      }

      // ---------- B. 运行生命周期与排队状态 ----------
      if (type === 'agent_start') {
        isStreamingRef.current = true;
        setSessionState((prev) => (prev ? { ...prev, isStreaming: true } : prev));
        return;
      }

      if (type === 'agent_settled') {
        isStreamingRef.current = false;
        setStreamingMessage(null);
        streamingBlocksRef.current = [];
        toolArgBuffersRef.current = {};
        setSessionState((prev) => (prev ? { ...prev, isStreaming: false } : prev));
        void fetchEntriesIncrementalRef.current();
        void syncFullSessionRef.current();
        void refreshGitStatusRef.current();
        return;
      }

      if (type === 'queue_update') {
        setSteeringQueue(Array.isArray(event.steering) ? (event.steering as string[]) : []);
        setFollowUpQueue(Array.isArray(event.followUp) ? (event.followUp as string[]) : []);
        return;
      }

      if (type === 'thinking_level_changed' && typeof event.level === 'string') {
        setSessionState((prev) =>
          prev ? { ...prev, thinkingLevel: event.level as PiThinkingLevel } : prev
        );
        return;
      }

      if (type === 'session_info_changed') {
        const nextName = typeof event.name === 'string' ? event.name : undefined;
        setSessionState((prev) => (prev ? { ...prev, sessionName: nextName } : prev));
        void refreshNativeSessionsRef.current();
        return;
      }

      if (type === 'compaction_start') {
        setSessionState((prev) => (prev ? { ...prev, isCompacting: true } : prev));
        pushToast('正在压缩上下文…', 'info');
        return;
      }

      if (type === 'compaction_end') {
        setSessionState((prev) => (prev ? { ...prev, isCompacting: false } : prev));
        pushToast('上下文压缩完成', 'info');
        void fetchEntriesIncrementalRef.current();
        void syncFullSessionRef.current();
        return;
      }

      if (type === 'auto_retry_start') {
        pushToast(
          `连接波动，正在自动重试 (${String(event.attempt)}/${String(event.maxAttempts)})…`,
          'warning'
        );
        return;
      }

      if (type === 'extension_error') {
        pushToast(`扩展报错：${String(event.error || '')}`, 'error');
        return;
      }

      // ---------- C. 流式消息增量重构 + 实时 Token 速度与缓存命中率计算 ----------
      if (type === 'message_start') {
        const msg = event.message as PiAgentMessage | undefined;
        if (msg?.role === 'assistant') {
          isStreamingRef.current = true;
          streamingBlocksRef.current = [];
          toolArgBuffersRef.current = {};
          turnStartMsRef.current = performance.now();
          firstDeltaMsRef.current = null;
          streamCharCountRef.current = 0;
          setStreamingMessage(createEmptyStreamingAssistant(msg));
        }
        return;
      }

      if (type === 'message_update') {
        const ame = event.assistantMessageEvent as Record<string, unknown> | undefined;
        if (!ame) return;
        const idx = typeof ame.contentIndex === 'number' ? ame.contentIndex : 0;
        const blocks = [...streamingBlocksRef.current];

        if (ame.type === 'text_start') {
          blocks[idx] = { type: 'text', text: '' };
        } else if (ame.type === 'text_delta') {
          const deltaStr = String(ame.delta || '');
          const cur = (blocks[idx] as PiTextContent | undefined) || { type: 'text', text: '' };
          blocks[idx] = { type: 'text', text: cur.text + deltaStr };
          streamCharCountRef.current += deltaStr.length;
        } else if (ame.type === 'text_end') {
          blocks[idx] = { type: 'text', text: String(ame.content || '') };
        } else if (ame.type === 'thinking_start') {
          blocks[idx] = { type: 'thinking', thinking: '' };
        } else if (ame.type === 'thinking_delta') {
          const deltaStr = String(ame.delta || '');
          const cur = (blocks[idx] as PiThinkingContent | undefined) || {
            type: 'thinking',
            thinking: '',
          };
          blocks[idx] = { type: 'thinking', thinking: cur.thinking + deltaStr };
          streamCharCountRef.current += deltaStr.length;
        } else if (ame.type === 'thinking_end') {
          blocks[idx] = { type: 'thinking', thinking: String(ame.content || '') };
        } else if (ame.type === 'toolcall_start') {
          toolArgBuffersRef.current[idx] = '';
          blocks[idx] = {
            type: 'toolCall',
            id: String(ame.id || `tc-${idx}`),
            name: String(ame.toolName || 'tool'),
            arguments: {},
          };
        } else if (ame.type === 'toolcall_delta') {
          const deltaStr = String(ame.delta || '');
          toolArgBuffersRef.current[idx] = (toolArgBuffersRef.current[idx] || '') + deltaStr;
          streamCharCountRef.current += deltaStr.length;
        } else if (ame.type === 'toolcall_end' && ame.toolCall) {
          blocks[idx] = ame.toolCall as PiToolCallContent;
        }

        // 记录首字时间并计算实时 tok/s（优先使用厂商实时 usage.output，否则按字符数平滑估算）
        const nowMs = performance.now();
        if (firstDeltaMsRef.current === null && streamCharCountRef.current > 0) {
          firstDeltaMsRef.current = nowMs;
        }
        const usageObj = event.usage as
          | { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
          | undefined;
        const startAnchor = firstDeltaMsRef.current ?? turnStartMsRef.current;
        if (startAnchor !== null) {
          const elapsedSec = Math.max((nowMs - startAnchor) / 1000, 0.25);
          const reportedOut = typeof usageObj?.output === 'number' ? usageObj.output : 0;
          const approxOut = Math.round(streamCharCountRef.current / 2.6);
          const effectiveOut = reportedOut > 0 ? reportedOut : approxOut;
          if (effectiveOut >= 4) {
            const tps = Math.max(1, Math.round(effectiveOut / elapsedSec));
            const inTok = typeof usageObj?.input === 'number' ? usageObj.input : 0;
            const cRead = typeof usageObj?.cacheRead === 'number' ? usageObj.cacheRead : 0;
            const liveCacheRate =
              cRead > 0 && inTok + cRead > 0 ? Math.round((cRead / (inTok + cRead)) * 100) : null;
            setPerfMetrics((prev) => ({
              ...prev,
              tokensPerSecond: tps,
              ttftMs:
                turnStartMsRef.current && firstDeltaMsRef.current
                  ? Math.round(firstDeltaMsRef.current - turnStartMsRef.current)
                  : prev.ttftMs,
              elapsedMs: turnStartMsRef.current ? Math.round(nowMs - turnStartMsRef.current) : null,
              cacheHitRate: liveCacheRate ?? prev.cacheHitRate,
            }));
          }
        }

        streamingBlocksRef.current = blocks;
        setStreamingMessage((prev) => ({
          ...(prev || createEmptyStreamingAssistant()),
          content: blocks.filter(Boolean),
        }));
        return;
      }

      if (type === 'message_end') {
        const finalMsg = event.message as (PiAgentMessage & {
          usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
        }) | undefined;
        if (!finalMsg) return;
        if (finalMsg.role === 'assistant') {
          const nowMs = performance.now();
          const u = finalMsg.usage;
          const startAnchor = firstDeltaMsRef.current ?? turnStartMsRef.current;
          if (u && startAnchor !== null) {
            const elapsedSec = Math.max((nowMs - startAnchor) / 1000, 0.2);
            const outTok = typeof u.output === 'number' ? u.output : 0;
            const inTok = typeof u.input === 'number' ? u.input : 0;
            const cRead = typeof u.cacheRead === 'number' ? u.cacheRead : 0;
            const cWrite = typeof u.cacheWrite === 'number' ? u.cacheWrite : 0;
            const finalTps = outTok > 0 ? Math.max(1, Math.round(outTok / elapsedSec)) : null;
            const finalCacheRate =
              cRead > 0 && inTok + cRead > 0 ? Math.round((cRead / (inTok + cRead)) * 100) : null;

            setPerfMetrics((prev) => ({
              tokensPerSecond: finalTps ?? prev.tokensPerSecond,
              ttftMs:
                turnStartMsRef.current && firstDeltaMsRef.current
                  ? Math.round(firstDeltaMsRef.current - turnStartMsRef.current)
                  : prev.ttftMs,
              elapsedMs: turnStartMsRef.current ? Math.round(nowMs - turnStartMsRef.current) : null,
              cacheHitRate: finalCacheRate ?? prev.cacheHitRate,
              lastTurnTokens: { input: inTok, output: outTok, cacheRead: cRead, cacheWrite: cWrite },
            }));
          }
          setStreamingMessage(null);
          streamingBlocksRef.current = [];
        }
        setMessages((prev) => [...prev, finalMsg]);
        return;
      }

      // ---------- D. 工具实时执行追踪 ----------
      if (type === 'tool_execution_start') {
        const id = String(event.toolCallId || '');
        if (!id) return;
        toolStartTimesRef.current[id] = Date.now();
        setLiveTools((prev) => ({
          ...prev,
          [id]: {
            toolCallId: id,
            toolName: String(event.toolName || 'tool'),
            args: (event.args as Record<string, unknown>) || {},
            status: 'running',
            outputText: '',
          },
        }));
        return;
      }

      if (type === 'tool_execution_update') {
        const id = String(event.toolCallId || '');
        const partial = event.partialResult as {
          content?: Array<{ type: string; text?: string }>;
        };
        const text = Array.isArray(partial?.content)
          ? partial.content.map((c) => c.text || '').join('\n')
          : '';
        setLiveTools((prev) => {
          const cur = prev[id];
          if (!cur) return prev;
          return { ...prev, [id]: { ...cur, outputText: text } };
        });
        return;
      }

      if (type === 'tool_execution_end') {
        const id = String(event.toolCallId || '');
        const res = event.result as
          | { content?: Array<{ type: string; text?: string }> }
          | undefined;
        const text = Array.isArray(res?.content)
          ? res.content.map((c) => c.text || '').join('\n')
          : '';
        const startedAt = toolStartTimesRef.current[id];
        const computedDuration =
          typeof event.durationMs === 'number'
            ? event.durationMs
            : typeof startedAt === 'number'
              ? Math.max(1, Date.now() - startedAt)
              : undefined;
        setLiveTools((prev) => ({
          ...prev,
          [id]: {
            toolCallId: id,
            toolName: String(event.toolName || prev[id]?.toolName || 'tool'),
            args: prev[id]?.args || {},
            status: event.isError ? 'error' : 'done',
            outputText: text,
            durationMs: computedDuration,
          },
        }));
        const finishedToolName = String(event.toolName || '');
        if (finishedToolName === 'edit' || finishedToolName === 'write' || finishedToolName === 'bash') {
          void refreshGitStatusRef.current();
        }
      }
    });

    api
      .getSessionPreferences?.()
      .then((prefs) => {
        if (!prefs) return;
        setSessionPrefs(prefs);
        if (!rightPanelUserTouchedRef.current) {
          setRightPanel(prefs.rightCapabilitiesDefaultOpen ? 'capabilities' : 'none');
        }
      })
      .catch(() => {});

    api
      .startBridge()
      .then(async (info) => {
        setRuntime(info);
        void refreshUpdateStatus();
        await syncActiveLoadoutFromBackend(true);
        await refreshSkillsLibrary(info.cwd);
        return syncFullSessionFromPi(info.cwd);
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : '启动 Pi RPC 失败', 'error');
      });

    return () => {
      unsubEvent();
      unsubRuntime();
      unsubBrowserNav?.();
      unsubBrowserClose?.();
      unsubPoolStatus?.();
      unsubFocusSession?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ========== 3. 用户交互动作处理（透传原生 RPC） ==========

  /** 切换到指定工作区目录并重启原生 Pi RPC 进程 */
  const handleSelectWorkspace = async (targetDir: string) => {
    if (!targetDir) return;
    if (!api) {
      setRuntime((prev) => ({ ...prev, cwd: targetDir }));
      setWorkspaces((prev) => (prev.includes(targetDir) ? prev : [targetDir, ...prev]));
      return;
    }
    setMessages([]);
    setStreamingMessage(null);
    setLiveTools({});
    setLiveUserBash(null);
    setCheckpoints([]);
    setDialogQueue([]);
    setExtensionStatuses({});
    setWidgets({});
    setPerfMetrics({ tokensPerSecond: null, ttftMs: null, elapsedMs: null, cacheHitRate: null });
    resetSessionTraceCache();
    const updatedList = await api.addWorkspace(targetDir);
    if (Array.isArray(updatedList) && updatedList.length > 0) {
      setWorkspaces(updatedList);
    }
    const info = api.activateSession
      ? await api.activateSession({ cwd: targetDir, isNew: true })
      : await api.startBridge(targetDir);
    setRuntime(info);
    setMainCanvasMode('chat');
    await syncActiveLoadoutFromBackend(true);
    await syncFullSessionFromPi(info.cwd);
    pushToast(`已切换工作区至 ${targetDir}`);
  };

  /** 弹出系统目录选择器新增工作区并立刻切换过去 */
  const handleAddWorkspace = async () => {
    if (!api) {
      pushToast('桌面端将弹出系统文件夹选择框以添加新工作区', 'info');
      return;
    }
    const chosen = await api.pickWorkspaceFolder();
    if (!chosen) return;
    await handleSelectWorkspace(chosen);
  };

  /** 从多工作区收藏列表移除某个非当前目录（不删除硬盘真实文件夹） */
  const handleRemoveWorkspace = async (dirPath: string) => {
    if (!api?.removeWorkspace) {
      setWorkspaces((prev) => prev.filter((w) => w.toLowerCase() !== dirPath.toLowerCase()));
      return;
    }
    const next = await api.removeWorkspace(dirPath);
    if (Array.isArray(next)) {
      setWorkspaces(next);
    }
  };

  /** 归档或恢复指定原生会话 */
  const handleArchiveSession = async (session: NativeSessionSummary, archived: boolean) => {
    if (!api?.setSessionArchived) {
      setSessions((prev) =>
        prev.map((s) => (s.sessionId === session.sessionId ? { ...s, archived } : s))
      );
      return;
    }
    const res = await api.setSessionArchived(session.sessionId, archived);
    if (res?.success) {
      await refreshNativeSessions();
      pushToast(archived ? `已归档会话「${session.title}」` : `已恢复会话「${session.title}」`);
    }
  };

  /** 触发会话删除二次确认（使用应用内弹窗，绝不调用会导致 Electron 输入焦点死锁的 window.confirm） */
  const handleDeleteSession = (session: NativeSessionSummary) => {
    setPendingDeleteSession(session);
  };

  /** 确认执行删除原生会话（先强停关联 Worker 再移入回收站，若删除的是当前会话则随后平滑开启新对话） */
  const confirmDeleteSession = async () => {
    const session = pendingDeleteSession;
    setPendingDeleteSession(null);
    if (!session) return;

    const isDeletingActive = session.sessionId === sessionState?.sessionId;
    if (!api?.deleteNativeSession) {
      setSessions((prev) => prev.filter((s) => s.sessionId !== session.sessionId));
      return;
    }

    // 先由主进程 disposeSession 停止该会话（哪怕正在前台流式运行也不会被误停入后台），再安全移入回收站
    const res = await api.deleteNativeSession(session.filePath, session.sessionId);
    if (res?.success) {
      if (isDeletingActive) {
        await handleNewSession();
      } else {
        await refreshNativeSessions();
      }
      pushToast('会话已移入回收站');
    } else {
      pushToast(res?.error || '删除会话失败', 'error');
    }
    api.focusMainWindow?.();
  };

  /** 统一响应 8 个高频内置斜杠快捷命令（100% 映射到原生 RPC 指令） */
  const handleRunBuiltinSlash = async (cmdName: string, argText: string) => {
    if (cmdName === 'new') {
      await handleNewSession();
      return;
    }
    if (cmdName === 'tree') {
      setRightPanel((cur) => {
        const next = cur === 'tree' ? 'none' : 'tree';
        if (next === 'tree') void syncFullSessionFromPi();
        return next;
      });
      return;
    }
    if (cmdName === 'clone') {
      await handleCloneSession();
      return;
    }
    if (cmdName === 'export') {
      await handleExportHtml();
      return;
    }
    if (cmdName === 'settings') {
      handleOpenSettings('providers');
      return;
    }
    if (cmdName === 'name') {
      if (!argText) {
        pushToast('用法：/name 新的会话标题', 'info');
        return;
      }
      await handleRenameSession(argText);
      pushToast(`会话已重命名为「${argText}」`);
      return;
    }
    if (cmdName === 'compact') {
      if (!api) return;
      try {
        const payload: Record<string, unknown> = { type: 'compact' };
        if (argText) payload.customInstructions = argText;
        await api.sendCommand(payload);
        await syncFullSessionFromPi();
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '压缩上下文失败', 'error');
      }
      return;
    }
    if (cmdName === 'copy') {
      if (!api) return;
      try {
        const res = await api.sendCommand<{ text: string | null }>({
          type: 'get_last_assistant_text',
        });
        if (res?.text) {
          await navigator.clipboard.writeText(res.text);
          pushToast('已复制最后一条 AI 回复');
        } else {
          pushToast('当前对话暂无可复制的 AI 回复', 'info');
        }
      } catch {
        pushToast('复制回复失败', 'error');
      }
    }
  };

  const handleNewSession = async () => {
    if (!api) return;
    try {
      const wasStreaming = Boolean(sessionState?.isStreaming || liveUserBash);
      setMessages([]);
      setLiveTools({});
      setLiveUserBash(null);
      setCheckpoints([]);
      setStreamingMessage(null);
      setDialogQueue([]);
      setExtensionStatuses({});
      setWidgets({});
      streamingBlocksRef.current = [];
      toolArgBuffersRef.current = {};
      setSteeringQueue([]);
      setFollowUpQueue([]);
      setPerfMetrics({ tokensPerSecond: null, ttftMs: null, elapsedMs: null, cacheHitRate: null });
      resetSessionTraceCache();
      setMainCanvasMode('chat');
      if (api.activateSession) {
        const info = await api.activateSession({ cwd: runtime.cwd, isNew: true });
        setRuntime(info);
      } else {
        const res = await api.sendCommand<{ cancelled?: boolean }>({ type: 'new_session' });
        if (res?.cancelled) {
          pushToast('新建会话被扩展取消', 'warning');
          return;
        }
      }
      await syncActiveLoadoutFromBackend(true);
      await syncFullSessionFromPi();
      if (wasStreaming) {
        pushToast('原会话已自动转入后台继续运行', 'info');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '新建会话失败', 'error');
    }
  };

  const handleSelectSession = async (session: NativeSessionSummary) => {
    if (!api) return;
    // 点击当前正在查看的活跃会话直接早退，绝不清屏打断在途流式输出
    if (session.sessionId && session.sessionId === sessionState?.sessionId) {
      setMainCanvasMode('chat');
      return;
    }
    try {
      const wasStreaming =
        Boolean(sessionState?.isStreaming || liveUserBash) &&
        session.sessionId !== sessionState?.sessionId;
      setMessages([]);
      setLiveTools({});
      setLiveUserBash(null);
      setCheckpoints([]);
      setStreamingMessage(null);
      setDialogQueue([]);
      setExtensionStatuses({});
      setWidgets({});
      streamingBlocksRef.current = [];
      toolArgBuffersRef.current = {};
      setSteeringQueue([]);
      setFollowUpQueue([]);
      setPerfMetrics({ tokensPerSecond: null, ttftMs: null, elapsedMs: null, cacheHitRate: null });
      resetSessionTraceCache(session.sessionId);
      setMainCanvasMode('chat');
      if (api.activateSession) {
        const info = await api.activateSession({
          cwd: session.cwd || runtime.cwd,
          sessionPath: session.filePath,
          sessionId: session.sessionId,
          title: session.title,
        });
        setRuntime(info);
      } else if (session.cwd && session.cwd.toLowerCase() !== runtime.cwd.toLowerCase()) {
        const info = await api.startBridge(session.cwd, session.filePath);
        setRuntime(info);
      } else {
        await api.sendCommand({ type: 'switch_session', sessionPath: session.filePath });
      }
      await syncActiveLoadoutFromBackend(true);
      await syncFullSessionFromPi(session.cwd || runtime.cwd);
      if (wasStreaming) {
        pushToast('原会话已转入后台继续运行，可在左侧栏查看进度', 'info');
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换会话失败', 'error');
    }
  };

  const handleCloneSession = async (targetSession?: NativeSessionSummary) => {
    if (!api) return;
    try {
      if (targetSession && targetSession.sessionId !== sessionState?.sessionId) {
        await handleSelectSession(targetSession);
      }
      await api.sendCommand({ type: 'clone' });
      setMessages([]);
      resetSessionTraceCache();
      await syncFullSessionFromPi();
      pushToast('已克隆会话分支');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '克隆会话失败', 'error');
    }
  };

  const handleRenameSession = async (name: string, targetSession?: NativeSessionSummary) => {
    if (!api) return;
    try {
      if (targetSession && targetSession.sessionId !== sessionState?.sessionId) {
        await handleSelectSession(targetSession);
      }
      await api.sendCommand({ type: 'set_session_name', name });
      setSessionState((prev) => (prev ? { ...prev, sessionName: name } : prev));
      void fetchEntriesIncremental();
      await refreshNativeSessions();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  const handleForkEntry = async (entryId: string) => {
    if (!api) return;
    try {
      const res = await api.sendCommand<{ text?: string; cancelled?: boolean }>({
        type: 'fork',
        entryId,
      });
      if (res?.cancelled) {
        pushToast('分叉操作被扩展取消', 'warning');
        return;
      }
      if (res?.text) {
        setEditorText(res.text);
      }
      setLiveTools({});
      resetSessionTraceCache();
      await syncFullSessionFromPi();
      pushToast('已从该节点创建分叉，原消息已填入输入框');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '分叉失败', 'error');
    }
  };

  const handleSendPrompt = async (message: string, images: PiImageContent[]) => {
    if (!api) return;
    try {
      const slashCmdMatch =
        images.length === 0 && message.trim().startsWith('/')
          ? /^\/([a-zA-Z0-9:_-]+)(?:\s|$)/.exec(message.trim())
          : null;
      const slashCmdName = slashCmdMatch ? slashCmdMatch[1].toLowerCase() : '';
      const isKnownExtSlash =
        slashCmdName === 'mode' ||
        slashCmdName === 'bookmark' ||
        slashCmdName === 'unbookmark' ||
        slashCmdName === 'bookmarks' ||
        slashCmdName === 'handoff' ||
        slashCmdName === 'autocompact' ||
        slashCmdName === 'trigger-compact' ||
        slashCmdName === 'protect';
      const isExtensionSlashCmd = Boolean(
        slashCmdName &&
          (isKnownExtSlash ||
            commands.some(
              (c) => c.source === 'extension' && c.name.toLowerCase() === slashCmdName
            ))
      );

      // 本轮实际生效的会话 ID（能力变更重启 0 消息新会话时可能换新 sessionId，检查点须绑定刷新后的 ID）
      let effectiveSessionId: string | undefined = sessionState?.sessionId;

      // 延迟生效核心：仅当用户实际发出普通消息且右侧「能力」栏存在待生效暂存改动时，才按原生参数启动/热接管当前会话 Worker，
      // 彻底杜绝误触开关导致 Prompt 缓存失效或产生无谓开销。
      // 先于 Git 检查点执行，确保检查点绑定的是重启后的真实会话 ID。
      if (!isExtensionSlashCmd && hasCapabilitiesPending && api.applySessionLoadout) {
        const genBeforeApply = sessionGenRef.current;
        const appliedSig = computeLoadoutSig(stagedLoadout);
        const applied = await api.applySessionLoadout(stagedLoadout, {
          cwd: runtime.cwd,
          sessionPath: sessionState?.sessionFile,
          sessionId: sessionState?.sessionId,
          title: activeSessionTitle,
        });
        // await 期间用户已切换/新建会话：立即早退，绝不污染新会话的运行时与能力状态
        if (genBeforeApply !== sessionGenRef.current) return;
        setRuntime(applied.runtime);
        setCommittedLoadout(applied.loadout);
        // 仅当 await 期间用户未再改动暂存时才覆盖，保留等待期间的新勾选
        setStagedLoadout((prev) => (computeLoadoutSig(prev) === appliedSig ? applied.loadout : prev));
        if (applied.reloaded) {
          const [freshSt, freshCmds] = await Promise.all([
            api.sendCommand<PiSessionState>({ type: 'get_state' }).catch(() => null),
            api.sendCommand<{ commands: PiSlashCommand[] }>({ type: 'get_commands' }).catch(() => null),
          ]);
          if (genBeforeApply !== sessionGenRef.current) return;
          if (freshSt) setSessionState(freshSt);
          if (freshCmds?.commands) setCommands(freshCmds.commands);
          effectiveSessionId = freshSt?.sessionId || effectiveSessionId;
        }
      }

      // 在 Git 仓库内发送对话前等待拍完零污染代码快照（限 1.8s 防大仓卡顿；纯扩展控制指令如 /mode 跳过拍快照）
      if (!isExtensionSlashCmd && gitStatus?.isGitRepo && effectiveSessionId && api.createGitCheckpoint) {
        const gen = sessionGenRef.current;
        const turnIndex = messages.filter((m) => m.role === 'user').length;
        const cleanPreview = message
          .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
          .trim()
          .slice(0, 60);
        try {
          const cp = await Promise.race([
            api.createGitCheckpoint({
              cwd: runtime.cwd,
              sessionId: effectiveSessionId,
              promptPreview: cleanPreview,
              turnIndex,
            }),
            new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1800)),
          ]);
          if (cp && gen === sessionGenRef.current) {
            setCheckpoints((prev) => [...prev, cp]);
          }
        } catch {
          // 快照失败不阻断正常提问
        }
      }

      const genBeforePrompt = sessionGenRef.current;
      const payload: Record<string, unknown> = { type: 'prompt', message };
      if (images.length > 0) payload.images = images;
      const promptRes = await api.sendCommand<{ disposition?: string } | undefined>(payload);

      // 扩展斜杠命令（如 /bookmark、/unbookmark、/bookmarks）不会触发 agent_settled；
      // 若命令已完成、期间未发生 /handoff 换会话且当前未进入流式生成态，自动刷新分支树、消息与 leafId
      if (
        (isExtensionSlashCmd || promptRes?.disposition === 'handled') &&
        genBeforePrompt === sessionGenRef.current &&
        !isStreamingRef.current
      ) {
        await syncFullSessionFromPi();
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送失败', 'error');
    }
  };

  /** 将硬盘工作区代码回滚到指定轮次检查点，并同步从该消息原生分叉对话 */
  const handleRewindToCheckpoint = async (opts: {
    entryId: string;
    treeHash: string;
    promptPreview: string;
  }) => {
    if (!api?.restoreGitCheckpoint) {
      await handleForkEntry(opts.entryId);
      return;
    }
    try {
      const res = await api.restoreGitCheckpoint({
        cwd: runtime.cwd,
        treeHash: opts.treeHash,
        sessionId: sessionState?.sessionId,
      });
      if (!res.success) {
        pushToast(res.error || '回滚代码检查点失败', 'error');
        return;
      }
      await handleForkEntry(opts.entryId);
      void refreshGitStatus();
      const trashHint =
        res.trashedNewFiles && res.trashedNewFiles > 0
          ? `（已将 ${res.trashedNewFiles} 个新增文件安全移入回收站）`
          : '';
      pushToast(`已将代码与对话同步回滚至该轮之前${trashHint}`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '回滚检查点异常', 'error');
    }
  };

  /** 在 D 盘独立 Git Worktree 中开辟隔离分支并启动新的并发会话（避免同仓多任务互覆盖） */
  const handleCreateWorktreeSession = async () => {
    if (!api?.createGitWorktree) return;
    try {
      const res = await api.createGitWorktree(runtime.cwd);
      if (!res.success || !res.worktreePath) {
        pushToast(res.error || '创建隔离 Git Worktree 失败', 'error');
        return;
      }
      await handleSelectWorkspace(res.worktreePath);
      pushToast(`已创建 D 盘隔离分支 ${res.branch}，可与主目录安全并发运行`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '创建 Git Worktree 异常', 'error');
    }
  };

  /** 将当前隔离 Worktree 的本地提交合并回主分支（纯本地合并，绝不 push） */
  const handleMergeWorktree = async () => {
    if (!api?.mergeGitWorktreeToMain) return;
    try {
      const res = await api.mergeGitWorktreeToMain(runtime.cwd);
      if (!res.success) {
        pushToast(res.error || '合并回主分支失败', 'warning');
        return;
      }
      pushToast(res.summary || '已本地合并回主分支', 'info');
      void refreshGitStatus();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '合并回主分支异常', 'error');
    }
  };

  /** 清理当前隔离 Worktree 并平滑切回主仓库目录 */
  const handleRemoveWorktree = async () => {
    if (!api?.removeGitWorktree) return;
    const wtDir = runtime.cwd;
    const mainDir = worktreeInfo?.mainRepoRoot;
    try {
      if (mainDir && mainDir.toLowerCase() !== wtDir.toLowerCase()) {
        await handleSelectWorkspace(mainDir);
      }
      const res = await api.removeGitWorktree(wtDir);
      if (!res.success) {
        pushToast(res.error || '清理 Worktree 失败', 'error');
        return;
      }
      await handleRemoveWorkspace(wtDir);
      pushToast('已清理隔离 Worktree 并返回主工作区', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '清理 Worktree 异常', 'error');
    }
  };

  /** 在外部工具（VS Code / Windows Terminal / 资源管理器）中打开当前工作区 */
  const handleOpenExternalTool = async (tool: 'vscode' | 'terminal' | 'explorer') => {
    if (!api?.openInExternalTool) {
      pushToast(`桌面端将通过 ${tool} 打开 ${runtime.cwd}`, 'info');
      return;
    }
    const res = await api.openInExternalTool(runtime.cwd, tool);
    if (!res.success) {
      pushToast(res.error || '调用外部工具失败', 'warning');
    }
  };

  const handleSendSteer = async (message: string, images: PiImageContent[]) => {
    if (!api) return;
    try {
      const payload: Record<string, unknown> = { type: 'steer', message };
      if (images.length > 0) payload.images = images;
      await api.sendCommand(payload);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送 Steer 失败', 'error');
    }
  };

  const handleSendFollowUp = async (message: string, images: PiImageContent[]) => {
    if (!api) return;
    try {
      const payload: Record<string, unknown> = { type: 'follow_up', message };
      if (images.length > 0) payload.images = images;
      await api.sendCommand(payload);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送排队消息失败', 'error');
    }
  };

  const handleAbort = async () => {
    if (!api) return;
    try {
      const queued = await api.sendCommand<{ steering?: string[]; followUp?: string[] }>({
        type: 'clear_queue',
      });
      const restored = [...(queued?.steering || []), ...(queued?.followUp || [])].join('\n');
      if (restored) {
        setEditorText((prev) => (prev ? `${prev}\n${restored}` : restored));
      }
      await api.sendCommand({ type: 'abort' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '中止失败', 'error');
    }
  };

  const handleClearQueue = async () => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'clear_queue' });
      setSteeringQueue([]);
      setFollowUpQueue([]);
    } catch {
      // 忽略
    }
  };

  /** 切换 Pi 原生安全与只读规划模式（通过 safety-and-plan.ts 注册的 /mode 指令，0 Token 即刻生效） */
  const activeSafetyMode: 'auto' | 'guard' | 'plan' =
    extensionStatuses['pi-shell-mode'] === 'plan'
      ? 'plan'
      : extensionStatuses['pi-shell-mode'] === 'guard'
        ? 'guard'
        : 'auto';

  const handleSelectSafetyMode = async (mode: 'auto' | 'guard' | 'plan') => {
    setExtensionStatuses((prev) => ({ ...prev, 'pi-shell-mode': mode }));
    if (!api) return;
    try {
      await api.sendCommand({ type: 'prompt', message: `/mode ${mode}` });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换运行模式失败', 'error');
    }
  };

  /** 执行 Pi 官方原生 `!` / `!!` 快捷终端命令（直连 RPC `bash` 指令，流式输出并落盘） */
  const handleRunUserBash = async (command: string, excludeFromContext: boolean) => {
    if (!api || !command.trim()) return;
    const gen = sessionGenRef.current;
    setLiveUserBash({
      command,
      excludeFromContext,
      output: '',
      startedAt: Date.now(),
    });
    try {
      const payload: Record<string, unknown> = { type: 'bash', command };
      if (excludeFromContext) {
        payload.excludeFromContext = true;
      }
      await api.sendCommand(payload);
    } catch (err) {
      if (sessionGenRef.current === gen) {
        pushToast(err instanceof Error ? err.message : '终端命令执行失败', 'error');
      }
    } finally {
      if (sessionGenRef.current === gen) {
        setLiveUserBash(null);
        await syncFullSessionFromPi();
      }
      void refreshGitStatus();
    }
  };

  /** 中断正在运行的 `!` / `!!` 终端命令（直连 RPC `abort_bash` 指令） */
  const handleAbortBash = async () => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'abort_bash' });
    } catch {
      // 忽略
    }
  };

  const handleSelectModel = async (provider: string, modelId: string): Promise<boolean> => {
    if (!api) {
      pushToast('当前环境不支持切换模型', 'error');
      return false;
    }
    try {
      await api.sendCommand({ type: 'set_model', provider, modelId });
      await syncFullSessionFromPi();
      return true;
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换模型失败', 'error');
      return false;
    }
  };

  const handleSelectThinking = async (level: PiThinkingLevel) => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'set_thinking_level', level });
      setSessionState((prev) => (prev ? { ...prev, thinkingLevel: level } : prev));
      void fetchEntriesIncremental();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '设置思考强度失败', 'error');
    }
  };

  const handleCompact = async () => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'compact' });
      await syncFullSessionFromPi();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '压缩上下文失败', 'error');
    }
  };

  const handleExportHtml = async () => {
    if (!api) return;
    try {
      const res = await api.sendCommand<{ path?: string }>({ type: 'export_html' });
      pushToast(`已导出 HTML：${res?.path || '完成'}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导出 HTML 失败', 'error');
    }
  };

  const handleRespondDialog = useCallback(
    async (payload: {
      id: string;
      value?: string;
      confirmed?: boolean;
      cancelled?: boolean;
    }) => {
      setDialogQueue((prev) => prev.filter((d) => d.id !== payload.id));
      if (api) {
        await api.sendExtensionUiResponse(payload);
      }
    },
    [api]
  );

  /** 一键联网刷新 Pi 云端模型目录（pi update --models）并热重连同步最新可用模型 */
  const handleRefreshModelCatalog = useCallback(async () => {
    if (!api) return;
    try {
      if (api.refreshPiModelCatalog) {
        const res = await api.refreshPiModelCatalog();
        if (!res.success) {
          pushToast(`刷新模型目录失败：${res.output || '请检查网络连接'}`, 'warning');
        }
      }
      await syncFullSessionFromPi(runtime.cwd);
      pushToast('已同步最新模型目录');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '刷新模型目录失败', 'error');
    }
  }, [api, runtime.cwd, syncFullSessionFromPi, pushToast]);

  /** 热重连 Pi 进程（在设置中心修改凭证或升级内核后无感同步） */
  const handleReconnectAndRefreshProviders = useCallback(async () => {
    if (!api) return;
    try {
      if (sessionState?.isStreaming) {
        await syncFullSessionFromPi(runtime.cwd);
        void refreshUpdateStatus();
        return;
      }
      const info = await api.startBridge(runtime.cwd, sessionState?.sessionFile);
      setRuntime(info);
      await syncFullSessionFromPi(info.cwd);
      void refreshUpdateStatus();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '重连刷新失败', 'error');
    }
  }, [
    api,
    runtime.cwd,
    sessionState?.isStreaming,
    sessionState?.sessionFile,
    syncFullSessionFromPi,
    refreshUpdateStatus,
    pushToast,
  ]);

  /** 判断当前是否已有可见对话消息（决定对话框是优雅居中还是自然沉底） */
  const hasConversation = useMemo(() => {
    if (streamingMessage || liveUserBash || sessionState?.isStreaming) return true;
    return messages.some((m) => {
      if (m.role === 'system') return false;
      if (m.role === 'toolResult') return false;
      if (m.role === 'custom' && m.display === false) return false;
      return true;
    });
  }, [messages, streamingMessage, liveUserBash, sessionState?.isStreaming]);

  /** 计算顶栏展示的当前会话标题 */
  const activeSessionTitle = useMemo(() => {
    if (sessionState?.sessionName?.trim()) {
      return sessionState.sessionName.trim();
    }
    const hit = sessions.find((s) => s.sessionId === sessionState?.sessionId);
    if (hit?.title) return hit.title;

    const firstUser = messages.find((m) => m.role === 'user');
    if (firstUser) {
      const raw =
        typeof firstUser.content === 'string'
          ? firstUser.content
          : Array.isArray(firstUser.content)
            ? firstUser.content
                .map((b) => (b.type === 'text' ? b.text : ''))
                .join(' ')
            : '';
      const clean = raw
        .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
        .trim();
      if (clean) return clean.slice(0, 38);
    }
    return '新对话';
  }, [sessionState?.sessionName, sessionState?.sessionId, sessions, messages]);

  const hasAnyUpdate = Boolean(updateStatus?.hasUpdate) || hasShellUpdate;
  const allWidgets = Object.values(widgets);
  const aboveWidgets = allWidgets.filter((w) => w.placement === 'aboveEditor');
  const belowWidgets = allWidgets.filter((w) => w.placement === 'belowEditor');

  // ========== 双层 useMemo 构建单源 4 层会话轨迹模型（严格隔离高频流式 delta 与落盘树回溯） ==========
  const activeTelemetrySessionId = telemetrySessionId;

  const persistedLiveTelemetry = useMemo(
    () => liveTelemetryStore.getSnapshot(activeTelemetrySessionId),
    // 仅在会话切换、落盘完成或瞬态重试/异常事件时刷新，绝不随每秒 30 次的 message_update 抖动
    [activeTelemetrySessionId, persistedTelemetryTick]
  );

  // 第一层 Memo：权威持久化 entries 树回溯、压缩归档分组与 System Prompt Replay
  const persistedTraceModel = useMemo(
    () =>
      buildPersistedSessionTrace({
        sessionId: activeTelemetrySessionId,
        entries: sessionEntries,
        leafId: entriesLeafId,
        envSnapshot,
        sessionStats,
        sessionState,
        fallbackMessages: messages,
        liveTelemetry: persistedLiveTelemetry,
        committedLoadout,
      }),
    [
      activeTelemetrySessionId,
      sessionEntries,
      entriesLeafId,
      envSnapshot,
      sessionStats,
      sessionState,
      messages,
      persistedLiveTelemetry,
      committedLoadout,
    ]
  );

  // 第二层轻量 Memo：仅增量叠加末尾流式吐字与运行中工具，流式吐字零卡顿
  const sessionTraceModel = useMemo(() => {
    const liveSnap = liveTelemetryStore.getSnapshot(activeTelemetrySessionId);
    return overlayLiveStreamingTrace(persistedTraceModel, {
      streamingMessage,
      liveTools,
      liveTelemetry: liveSnap,
      envSnapshot,
      latestMessages: messages,
    });
  }, [
    persistedTraceModel,
    activeTelemetrySessionId,
    streamingMessage,
    liveTools,
    liveTelemetryTick,
    envSnapshot,
    messages,
  ]);

  // 实时计算执行轨迹步数（供右上角「轨迹」按钮轻量角标展示，100% 源自统一单源模型）
  const liveTraceStepCount = useMemo(() => {
    const turnReport = toSimpleDrawerReport(sessionTraceModel, 'current_turn');
    if (turnReport.steps.length > 0) return turnReport.steps.length;
    const fullReport = toSimpleDrawerReport(sessionTraceModel, 'full_session');
    return fullReport.steps.length;
  }, [sessionTraceModel]);

  /** 切换顶栏主视图（对话 | 轨迹）：切到轨迹时原地保活聊天区并刷新最新原生条目与环境快照 */
  const handleChangeMainView = useCallback(
    (view: MainViewTab) => {
      if (view === 'chat') {
        setMainCanvasMode('chat');
        return;
      }
      setMainCanvasMode('trace_panorama');
      void refreshEnvironmentSnapshot();
      if (api) {
        void fetchEntriesIncremental();
      }
    },
    [api, fetchEntriesIncremental, refreshEnvironmentSnapshot]
  );

  /** 从简版抽屉或全景工作台点击「定位到对话」：立即切回聊天并定位高亮（跨压缩归档节点弹温和提示） */
  const handleJumpToChatFromTrace = useCallback(
    (anchor: TraceJumpAnchor) => {
      setMainCanvasMode('chat');
      setJumpTarget({ ...anchor, nonce: Date.now() });
      if (anchor.compactedIntoEntryId) {
        pushToast('该早期步骤已归档入此处的上下文压缩摘要', 'info');
      }
    },
    [pushToast]
  );

  // 3 区域左右拖拽调宽处理函数（支持边界夹紧与实时同步）
  const handleResizeSidebar = useCallback((dx: number) => {
    setLayoutWidths((prev) => ({
      ...prev,
      sidebarWidth: Math.min(420, Math.max(192, Math.round(prev.sidebarWidth + dx))),
    }));
  }, []);

  const handleResizeChatColumn = useCallback((side: 'left' | 'right', dx: number) => {
    const availableWidth = mainCanvasRef.current
      ? Math.max(540, mainCanvasRef.current.clientWidth - 48)
      : 1320;
    const maxAllowed = Math.min(1320, availableWidth);
    const deltaWidth = side === 'right' ? dx * 2 : -dx * 2;
    setLayoutWidths((prev) => {
      const base = Math.min(prev.chatWidth, maxAllowed);
      return {
        ...prev,
        chatWidth: Math.min(maxAllowed, Math.max(520, Math.round(base + deltaWidth))),
      };
    });
  }, []);

  /** 在右侧客户端内置浏览器中打开指定网页 */
  const handleOpenInBuiltInBrowser = useCallback((url: string) => {
    setBrowserNavRequest({ url, nonce: Date.now() });
    setRightPanel('browser');
  }, []);

  /** 在系统外部默认浏览器中打开指定网页 */
  const handleOpenExternalUrl = useCallback(
    async (url: string) => {
      if (api?.openExternalUrl) {
        const res = await api.openExternalUrl(url);
        if (!res.success && res.error) {
          pushToast(res.error, 'error');
        }
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
    [api, pushToast]
  );

  /** 在右侧文件预览面板打开指定本地文件 */
  const handlePreviewFile = useCallback((filePath: string) => {
    if (!filePath.trim()) return;
    setFilePreviewRequest({ filePath, nonce: Date.now() });
    setRightPanel('file');
  }, []);

  const isWideRightPanel = rightPanel === 'browser' || rightPanel === 'file' || rightPanel === 'git';
  const isCapabilitiesRightPanel = rightPanel === 'capabilities';
  const activeRightWidth = isWideRightPanel
    ? layoutWidths.wideDrawerWidth
    : isCapabilitiesRightPanel
      ? layoutWidths.capabilitiesDrawerWidth
      : layoutWidths.rightDrawerWidth;

  const handleResizeRightDrawer = useCallback(
    (dx: number) => {
      setLayoutWidths((prev) => {
        if (isWideRightPanel) {
          const maxW = Math.min(980, Math.max(420, window.innerWidth - 360));
          return {
            ...prev,
            wideDrawerWidth: Math.min(maxW, Math.max(340, Math.round(prev.wideDrawerWidth - dx))),
          };
        }
        if (isCapabilitiesRightPanel) {
          return {
            ...prev,
            capabilitiesDrawerWidth: Math.min(
              420,
              Math.max(220, Math.round(prev.capabilitiesDrawerWidth - dx))
            ),
          };
        }
        return {
          ...prev,
          rightDrawerWidth: Math.min(640, Math.max(280, Math.round(prev.rightDrawerWidth - dx))),
        };
      });
    },
    [isWideRightPanel, isCapabilitiesRightPanel]
  );

  const activeResizeBadgeText =
    activeResizeZone === 'sidebar'
      ? `侧边栏 ${layoutWidths.sidebarWidth} px`
      : activeResizeZone === 'chat'
        ? `对话区 ${layoutWidths.chatWidth} px`
        : activeResizeZone === 'right'
          ? `${
              rightPanel === 'capabilities'
                ? '能力栏'
                : rightPanel === 'browser'
                  ? '内置浏览器'
                  : rightPanel === 'file'
                    ? '文件预览'
                    : rightPanel === 'git'
                      ? '工作区改动'
                      : '右侧面板'
            } ${activeRightWidth} px`
          : null;

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-white text-[#18181B]">
      {/* 1. 左侧通顶 Antigravity 风格工作区与会话导航栏（支持右侧边拖拽调宽） */}
      <SessionSidebar
        runtime={runtime}
        workspaces={workspaces}
        sessions={sessions}
        activeSessionId={sessionState?.sessionId}
        workerBadges={workerBadges}
        showSettingsDot={models.length === 0 || hasAnyUpdate}
        collapsed={isSidebarCollapsed}
        width={layoutWidths.sidebarWidth}
        showAllWorkspaces={showAllWorkspaces}
        onToggleShowAll={(all) => {
          setShowAllWorkspaces(all);
          void refreshNativeSessions(runtime.cwd, all);
        }}
        onSelectWorkspace={(dir) => void handleSelectWorkspace(dir)}
        onAddWorkspace={() => void handleAddWorkspace()}
        onRemoveWorkspace={(dir) => void handleRemoveWorkspace(dir)}
        onNewSession={() => void handleNewSession()}
        onSelectSession={(s) => void handleSelectSession(s)}
        onCloneSession={(target) => void handleCloneSession(target)}
        onRenameSession={(name, target) => void handleRenameSession(name, target)}
        onArchiveSession={(s, archived) => void handleArchiveSession(s, archived)}
        onDeleteSession={(s) => void handleDeleteSession(s)}
        onOpenSettings={handleOpenSettings}
        isSkillsViewActive={mainCanvasMode === 'skills'}
        skillsCount={skillsLibrary.skills.length}
        onOpenSkillsManager={() => {
          setMainCanvasMode((cur) => (cur === 'skills' ? 'chat' : 'skills'));
          void refreshSkillsLibrary();
        }}
        isGitRepo={Boolean(gitStatus?.isGitRepo)}
        onNewWorktreeSession={() => void handleCreateWorktreeSession()}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        onOpenExternalTool={(tool) => void handleOpenExternalTool(tool)}
      />

      {/* 左侧栏右边界拖拽调宽把手 */}
      {!isSidebarCollapsed && (
        <ResizeHandle
          className="-ml-[4px] -mr-[4px]"
          title="左右拖动调整侧边栏宽度（双击恢复默认）"
          onDelta={handleResizeSidebar}
          onDragStateChange={(dragging) => setActiveResizeZone(dragging ? 'sidebar' : null)}
          onReset={() =>
            setLayoutWidths((prev) => ({ ...prev, sidebarWidth: DEFAULT_SIDEBAR_WIDTH }))
          }
        />
      )}

      {/* 2. 右侧主画布：一体化 40px 顶栏 + 可自由拖拽调宽对话区 + 右侧可折叠轨迹/分支树面板 */}
      <div className="flex-1 min-w-0 h-full flex flex-col bg-white">
        <TopHeader
          sessionTitle={activeSessionTitle}
          activeView={
            mainCanvasMode === 'trace_panorama'
              ? 'trace'
              : mainCanvasMode === 'skills'
                ? 'skills'
                : 'chat'
          }
          onChangeView={handleChangeMainView}
          isSidebarCollapsed={isSidebarCollapsed}
          isBrowserOpen={rightPanel === 'browser'}
          isGitOpen={rightPanel === 'git'}
          gitChangedCount={gitStatus?.isGitRepo ? gitStatus.files.length : 0}
          isTreeOpen={rightPanel === 'tree'}
          isCapabilitiesOpen={rightPanel === 'capabilities'}
          capabilitiesActiveCount={capabilitiesActiveCount}
          hasCapabilitiesPending={hasCapabilitiesPending}
          traceStepCount={liveTraceStepCount}
          isStreaming={Boolean(sessionState?.isStreaming || liveUserBash)}
          hasMessages={hasConversation}
          hasUpdate={hasAnyUpdate}
          onToggleSidebar={() => setIsSidebarCollapsed((v) => !v)}
          onToggleBrowser={() => {
            rightPanelUserTouchedRef.current = true;
            setRightPanel((cur) => (cur === 'browser' ? 'none' : 'browser'));
          }}
          onToggleGit={() => {
            rightPanelUserTouchedRef.current = true;
            setRightPanel((cur) => {
              const next = cur === 'git' ? 'none' : 'git';
              if (next === 'git') void refreshGitStatus();
              return next;
            });
          }}
          onToggleTree={() => {
            rightPanelUserTouchedRef.current = true;
            setRightPanel((cur) => {
              const next = cur === 'tree' ? 'none' : 'tree';
              if (next === 'tree') void syncFullSessionFromPi();
              return next;
            });
          }}
          onToggleCapabilities={() => {
            rightPanelUserTouchedRef.current = true;
            setRightPanel((cur) => {
              const next = cur === 'capabilities' ? 'none' : 'capabilities';
              if (next === 'capabilities') {
                void refreshSkillsLibrary();
                void refreshEnvironmentSnapshot();
              }
              return next;
            });
          }}
          onExportHtml={() => void handleExportHtml()}
          onOpenSettings={handleOpenSettings}
          antigravitySummary={antigravitySummary}
          onOpenAntigravity={() =>
            handleOpenSettings(antigravityState?.installed ? 'antigravity' : 'providers')
          }
        />

        <div className="flex-1 min-h-0 flex overflow-hidden relative">
          {/* 原聊天主画布：切入全景轨迹或技能库时严格采用 CSS hidden 原地保活（绝不 unmount MessageList 与 Composer！） */}
          <main
            ref={mainCanvasRef}
            className={`relative flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-white ${
              mainCanvasMode !== 'chat' ? 'hidden' : ''
            }`}
          >
            {/* 拖拽过程中仅在主画布顶部正中悬浮展示极简像素尺寸指示，松开立即消失，绝不遮挡右侧面板 */}
            {activeResizeBadgeText && (
              <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-40 px-2.5 py-1 rounded-full bg-zinc-900/85 text-white text-[11px] font-mono shadow-sm">
                {activeResizeBadgeText}
              </div>
            )}
            {/* 中间聊天对话与输入框区域的左右隐形拖拽调宽轨（悬停边界时轻巧浮现，平时零视觉噪音） */}
            <div className="pointer-events-none absolute inset-0 flex justify-center px-6 z-10">
              <div
                style={{ width: `${layoutWidths.chatWidth}px`, maxWidth: '100%' }}
                className="relative h-full"
              >
                <div className="pointer-events-auto absolute top-4 bottom-4 -left-[10px] flex items-stretch">
                  <ResizeHandle
                    showCenterPill
                    title="左右拖动收紧或拉宽聊天对话区（双击恢复默认）"
                    onDelta={(dx) => handleResizeChatColumn('left', dx)}
                    onDragStateChange={(dragging) => setActiveResizeZone(dragging ? 'chat' : null)}
                    onReset={() =>
                      setLayoutWidths((prev) => ({ ...prev, chatWidth: DEFAULT_CHAT_WIDTH }))
                    }
                  />
                </div>
                <div className="pointer-events-auto absolute top-4 bottom-4 -right-[10px] flex items-stretch">
                  <ResizeHandle
                    showCenterPill
                    title="左右拖动收紧或拉宽聊天对话区（双击恢复默认）"
                    onDelta={(dx) => handleResizeChatColumn('right', dx)}
                    onDragStateChange={(dragging) => setActiveResizeZone(dragging ? 'chat' : null)}
                    onReset={() =>
                      setLayoutWidths((prev) => ({ ...prev, chatWidth: DEFAULT_CHAT_WIDTH }))
                    }
                  />
                </div>
              </div>
            </div>

            {/* 对话消息阅读流（空对话时为上方弹性留白） */}
            {hasConversation ? (
              <MessageList
                messages={messages}
                streamingMessage={streamingMessage}
                isStreaming={Boolean(sessionState?.isStreaming)}
                activeModelLabel={
                  sessionState?.model?.name?.trim() || sessionState?.model?.id || ''
                }
                liveTools={liveTools}
                liveUserBash={liveUserBash}
                forkableMessages={forkableMessages}
                checkpoints={checkpoints}
                chatMaxWidth={layoutWidths.chatWidth}
                jumpTarget={jumpTarget}
                onForkEntry={(entryId) => void handleForkEntry(entryId)}
                onRewindToCheckpoint={(opts) => void handleRewindToCheckpoint(opts)}
                onOpenInBuiltInBrowser={handleOpenInBuiltInBrowser}
                onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
                onPreviewFile={handlePreviewFile}
                thinkingDisplayMode={sessionPrefs.thinkingDisplayMode}
              />
            ) : (
              <div className="flex-1 min-h-0" />
            )}

            {/* 空会话居中标题 + 永不卸载的内聚型 Composer 对话框（与对话区同步可拖拽调宽） */}
            <div
              className={
                hasConversation
                  ? 'shrink-0 px-6 pb-4 pt-2 bg-white'
                  : 'shrink-0 px-6 w-full flex flex-col items-center'
              }
            >
              {!hasConversation && (
                <div className="text-center mb-7 select-none">
                  <h1 className="text-[24px] font-medium tracking-tight text-[#18181B]">
                    有什么可以帮你的？
                  </h1>
                  {models.length === 0 && (
                    <button
                      type="button"
                      onClick={() => handleOpenSettings('providers')}
                      className="mt-2 inline-flex items-center text-[12.5px] text-zinc-400 hover:text-zinc-700 transition-colors cursor-pointer"
                    >
                      尚未配置可用模型 · 点击打开设置 →
                    </button>
                  )}
                </div>
              )}

              <div
                style={{ maxWidth: `${layoutWidths.chatWidth}px` }}
                className="w-full mx-auto transition-[max-width] duration-75"
              >
                {/* 复杂多步骤任务流程灯（简单单轮问答自动隐藏，零视觉打扰） */}
                {hasConversation && (
                  <TaskStepsTracker
                    messages={messages}
                    streamingMessage={streamingMessage}
                    liveTools={liveTools}
                    isStreaming={Boolean(sessionState?.isStreaming)}
                  />
                )}

                <Composer
                  variant={hasConversation ? 'bottom' : 'centered'}
                  value={editorText}
                  onChange={setEditorText}
                  isStreaming={Boolean(sessionState?.isStreaming)}
                  isRunningBash={Boolean(liveUserBash)}
                  isCompacting={Boolean(sessionState?.isCompacting)}
                  connected={runtime.connected}
                  activeModel={sessionState?.model}
                  models={models}
                  thinkingLevel={sessionState?.thinkingLevel || 'off'}
                  thinkingLevels={thinkingLevels}
                  sessionStats={sessionStats}
                  perfMetrics={perfMetrics}
                  messages={messages}
                  commands={commands}
                  steeringQueue={steeringQueue}
                  followUpQueue={followUpQueue}
                  extensionStatuses={extensionStatuses}
                  aboveWidgets={aboveWidgets}
                  belowWidgets={belowWidgets}
                  onSendPrompt={(msg, imgs) => void handleSendPrompt(msg, imgs)}
                  onSendSteer={(msg, imgs) => void handleSendSteer(msg, imgs)}
                  onSendFollowUp={(msg, imgs) => void handleSendFollowUp(msg, imgs)}
                  onAbort={() => void handleAbort()}
                  onClearQueue={() => void handleClearQueue()}
                  onSelectModel={(p, m) => void handleSelectModel(p, m)}
                  onSelectThinking={(lv) => void handleSelectThinking(lv)}
                  onCompact={() => void handleCompact()}
                  onOpenModelSettings={() => handleOpenSettings('providers')}
                  onRefreshModels={() => handleRefreshModelCatalog()}
                  onRunBuiltinSlash={(cmd, arg) => void handleRunBuiltinSlash(cmd, arg)}
                  onRunUserBash={(cmd, ex) => void handleRunUserBash(cmd, ex)}
                  onAbortBash={() => void handleAbortBash()}
                  sessionScopeKey={`${runtime.cwd}::${sessionState?.sessionId || 'new'}`}
                  safetyMode={activeSafetyMode}
                  onSelectSafetyMode={(mode) => void handleSelectSafetyMode(mode)}
                  onPreviewFile={handlePreviewFile}
                />
              </div>
            </div>

            {/* 空会话下方弹性留白（营造超过 75% 的纯粹留白与黄金偏上居中视觉重心） */}
            {!hasConversation && <div className="flex-[1.25] min-h-0" />}
          </main>

          {/* 独立「轨迹」主画布工作台（默认简版、支持一键切全量，与右侧文件预览/浏览器/分支树共存） */}
          {mainCanvasMode === 'trace_panorama' && (
            <TracePanoramaView
              model={sessionTraceModel}
              detailMode={traceDetailMode}
              onDetailModeChange={setTraceDetailMode}
              scope={traceScope}
              onScopeChange={setTraceScope}
              selectedNodeId={traceSelectedNodeId}
              onSelectNode={setTraceSelectedNodeId}
              inspectorTab={traceInspectorTab}
              onInspectorTabChange={setTraceInspectorTab}
              externalScrollRequest={traceScrollRequest}
              onRefresh={() => {
                void refreshEnvironmentSnapshot();
                if (api) void syncFullSessionFromPi();
              }}
              onJumpToChat={handleJumpToChatFromTrace}
              onPreviewFile={handlePreviewFile}
              onOpenExtensionsSettings={() => handleOpenSettings('extensions')}
              onOpenTreeDrawer={() => {
                setRightPanel('tree');
                if (api) void syncFullSessionFromPi();
              }}
            />
          )}

          {/* 独立「技能库」全画布管理工作台（左侧栏「技能」入口，原聊天画布 CSS hidden 保活） */}
          {mainCanvasMode === 'skills' && (
            <SkillsManagerView
              cwd={runtime.cwd}
              skills={skillsLibrary.skills}
              sources={skillsLibrary.sources}
              sharedSkillsDir={skillsLibrary.sharedSkillsDir}
              stagedSkillPaths={stagedLoadout.skills}
              onRefresh={() => refreshSkillsLibrary()}
              onToggleSkillInSession={handleToggleSkillInSession}
              onBackToChat={() => setMainCanvasMode('chat')}
              onNotify={pushToast}
            />
          )}

          {/* 右侧抽屉左边界拖拽调宽把手（技能库全画布模式下给足左右双栏阅读空间，隐藏右侧能力栏） */}
          {rightPanel !== 'none' && !(mainCanvasMode === 'skills' && rightPanel === 'capabilities') && (
            <ResizeHandle
              className="-ml-[4px] -mr-[4px]"
              title="左右拖动调整右侧面板宽度（双击恢复默认）"
              onDelta={handleResizeRightDrawer}
              onDragStateChange={(dragging) => setActiveResizeZone(dragging ? 'right' : null)}
              onReset={() =>
                setLayoutWidths((prev) =>
                  isWideRightPanel
                    ? { ...prev, wideDrawerWidth: DEFAULT_WIDE_DRAWER_WIDTH }
                    : isCapabilitiesRightPanel
                      ? { ...prev, capabilitiesDrawerWidth: DEFAULT_CAPABILITIES_WIDTH }
                      : { ...prev, rightDrawerWidth: DEFAULT_RIGHT_DRAWER_WIDTH }
                )
              }
            />
          )}

          {/* 右侧可拖拽「能力」栏（默认零污染不选、暂存防误触、发消息后才按原生参数启用） */}
          <CapabilitiesPanel
            isOpen={rightPanel === 'capabilities' && mainCanvasMode !== 'skills'}
            width={layoutWidths.capabilitiesDrawerWidth}
            committedLoadout={committedLoadout}
            stagedLoadout={stagedLoadout}
            hasPendingChanges={hasCapabilitiesPending}
            hasConversation={hasConversation}
            isStreaming={Boolean(sessionState?.isStreaming || liveUserBash)}
            skills={skillsLibrary.skills}
            envSnapshot={envSnapshot}
            onUpdateStagedLoadout={setStagedLoadout}
            onRevertStagedLoadout={() => setStagedLoadout(committedLoadout)}
            onClearAllStaged={() =>
              setStagedLoadout((prev) => ({ ...prev, skills: [], mcpServers: [] }))
            }
            onInsertSkillCommand={(skillName) => {
              setMainCanvasMode('chat');
              setEditorText((prev) => {
                const cmd = `/skill:${skillName} `;
                return prev.startsWith(cmd) ? prev : `${cmd}${prev}`;
              });
            }}
            onOpenSkillsManager={() => {
              setMainCanvasMode('skills');
              void refreshSkillsLibrary();
            }}
            onClose={() => {
              rightPanelUserTouchedRef.current = true;
              setRightPanel('none');
            }}
          />

          {/* 右侧可随时开关的内置浏览器面板（保活驻留，切换其他面板不丢页面进度） */}
          <BrowserDrawer
            isOpen={rightPanel === 'browser'}
            width={layoutWidths.wideDrawerWidth}
            requestedNavigation={browserNavRequest}
            isResizing={activeResizeZone !== null}
            onClose={() => setRightPanel('none')}
            onOpenExternal={(url) => void handleOpenExternalUrl(url)}
          />

          {/* 右侧点击文件卡片展开的实时文件预览抽屉 */}
          <FilePreviewDrawer
            isOpen={rightPanel === 'file'}
            width={layoutWidths.wideDrawerWidth}
            fileRequest={filePreviewRequest}
            cwd={runtime.cwd}
            onClose={() => setRightPanel('none')}
            onOpenInBuiltInBrowser={handleOpenInBuiltInBrowser}
          />

          {/* 右侧工作区 Git 改动总览与单文件红绿 Diff 复核抽屉 */}
          <GitChangesDrawer
            isOpen={rightPanel === 'git'}
            width={layoutWidths.wideDrawerWidth}
            cwd={runtime.cwd}
            status={gitStatus}
            isLoadingStatus={isLoadingGitStatus}
            onRefresh={() => void refreshGitStatus()}
            onClose={() => setRightPanel('none')}
            onPreviewFile={handlePreviewFile}
            onNotify={pushToast}
            worktreeInfo={worktreeInfo}
            onMergeWorktree={() => void handleMergeWorktree()}
            onRemoveWorktree={() => void handleRemoveWorktree()}
            onOpenExternalTool={(tool) => void handleOpenExternalTool(tool)}
          />

          {/* 右侧按需展开的原生树状会话分支抽屉 */}
          <TreeDrawer
            isOpen={rightPanel === 'tree'}
            width={layoutWidths.rightDrawerWidth}
            tree={treeData.tree}
            leafId={treeData.leafId}
            onClose={() => setRightPanel('none')}
            onRefresh={() => void syncFullSessionFromPi()}
            onForkEntry={(entryId) => void handleForkEntry(entryId)}
          />
        </div>
      </div>

      {/* 全局快捷命令与原生 .jsonl 全文检索面板 (Ctrl+K) */}
      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        currentCwd={runtime.cwd}
        isGitRepo={Boolean(gitStatus?.isGitRepo)}
        workspaces={workspaces}
        sessions={sessions}
        models={models}
        currentModelKey={
          sessionState?.model ? `${sessionState.model.provider}/${sessionState.model.id}` : undefined
        }
        onNewSession={() => void handleNewSession()}
        onNewWorktreeSession={() => void handleCreateWorktreeSession()}
        onSelectSession={(s) => void handleSelectSession(s)}
        onSelectWorkspace={(dir) => void handleSelectWorkspace(dir)}
        onSelectModel={(p, m) => void handleSelectModel(p, m)}
        onSwitchView={(mode) => handleChangeMainView(mode === 'trace_panorama' ? 'trace' : 'chat')}
        onToggleRightPanel={(panel) => {
          setRightPanel((cur) => {
            const next = cur === panel ? 'none' : panel;
            if (next === 'git') void refreshGitStatus();
            if (next === 'tree') void syncFullSessionFromPi();
            return next;
          });
        }}
        onOpenSettings={() => handleOpenSettings('providers')}
        onOpenExternalTool={(tool) => void handleOpenExternalTool(tool)}
      />

      {/* 全局自定义右键菜单：支持选中文本复制、链接本客户端/外部浏览器打开、文件卡片预览 */}
      <ContextMenu
        onOpenInBuiltInBrowser={handleOpenInBuiltInBrowser}
        onOpenExternalUrl={(url) => void handleOpenExternalUrl(url)}
        onPreviewFile={handlePreviewFile}
        onNotify={(msg) => pushToast(msg)}
      />

      {/* 3. 可视化设置中心（模型与账号 / 软件更新 / 常规） */}
      <SettingsModal
        isOpen={settingsModal.isOpen}
        initialTab={settingsModal.tab}
        onClose={() => setSettingsModal((prev) => ({ ...prev, isOpen: false }))}
        runtime={runtime}
        availableModels={models}
        workspaces={workspaces}
        onSelectWorkspace={(dir) => void handleSelectWorkspace(dir)}
        onAddWorkspace={() => void handleAddWorkspace()}
        onRemoveWorkspace={(dir) => void handleRemoveWorkspace(dir)}
        onProvidersChanged={() => void handleReconnectAndRefreshProviders()}
        onPreferencesChanged={(prefs) => {
          setSessionPrefs(prefs);
          if (!hasConversation && !hasCapabilitiesPending) {
            void syncActiveLoadoutFromBackend(true);
            void syncFullSessionFromPi();
          }
        }}
        antigravityInstalled={Boolean(antigravityState?.installed)}
        antigravityAvailable={Boolean(
          antigravityState?.installed || antigravityState?.availableOnDisk
        )}
        antigravityHealthyCount={antigravityHealthyCount}
        onAntigravityStateChange={(st) => {
          antigravityRefreshSeqRef.current += 1;
          setAntigravityState(st);
        }}
        onAntigravityToggled={async (st) => {
          antigravityRefreshSeqRef.current += 1;
          setAntigravityState(st);
          await syncFullSessionFromPi();
        }}
        onSelectModel={async (provider, modelId) => {
          const ok = await handleSelectModel(provider, modelId);
          if (ok === true) {
            setSettingsModal((prev) => ({ ...prev, isOpen: false }));
          }
          return ok;
        }}
        onRefreshPiModels={handleRefreshPiModels}
      />

      {/* 4. 原生 Extension UI 弹窗与轻量通知宿主 */}
      <ExtensionUiHost
        activeDialog={dialogQueue[0] || null}
        onRespond={handleRespondDialog}
        toasts={toasts}
        onDismissToast={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />

      {/* 5. 极简会话删除确认弹窗（替代会锁死 Electron 输入焦点的原生 window.confirm） */}
      {pendingDeleteSession && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/20 backdrop-blur-[2px]"
          onClick={() => setPendingDeleteSession(null)}
        >
          <div
            className="w-full max-w-[360px] rounded-2xl bg-white border border-[#ECECEE] shadow-[0_20px_48px_-12px_rgba(0,0,0,0.18)] p-5 space-y-4 select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-[14px] font-semibold text-zinc-900">删除会话</h3>
              <p className="text-[12.5px] text-zinc-500 leading-relaxed">
                确定删除「<span className="text-zinc-800 font-medium">{pendingDeleteSession.title}</span>」吗？文件将移入 Windows 回收站，误删可随时恢复。
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDeleteSession(null)}
                className="h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-700 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmDeleteSession()}
                className="h-8 px-3.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[12px] font-medium cursor-pointer"
              >
                移入回收站
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
