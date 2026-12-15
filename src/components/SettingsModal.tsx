/**
 * ============================================================
 * 【模块说明】Pi Shell 极简桌面设置中心（src/components/SettingsModal.tsx）
 * 【核心职责】
 *   1. 模型与账号（providers）：18 家原生模型提供商 SVG 小卡片网格与内联配置抽屉，
 *      直接读写原生 auth.json 与 models.json。
 *   2. 软件更新（updater）：双轨更新中心
 *      - Pi Shell 客户端（外壳更新 · GitHub 仓库绑定、检测、拉取构建与一键重启生效）
 *      - Pi Coding Agent（底层内核更新 · 检测与一键执行 pi update --all）
 *   3. 常规（about）：纯粹实用的单行设置列表
 *      - 桌面快捷方式（一键在 Windows 桌面生成 Pi Shell 图标）
 *      - Pi 数据存储位置（查看并打开目录）
 *      - 当前工作区位置（查看并打开目录）
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  KeyRound,
  Loader2,
  Monitor,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { NATIVE_PROVIDERS } from '../constants/providers';
import {
  applyProseDensity,
  PROSE_DENSITY_PRESETS,
  readStoredProseDensity,
  type ProseDensity,
} from '../utils/proseDensity';
import type {
  AntigravityState,
  AutocompactConfig,
  BridgeRuntimeInfo,
  CodemodeStatus,
  ContextWindowSource,
  DefaultSafetyMode,
  FetchProviderModelsResult,
  LiveDiscoveredModel,
  NativePromptTemplate,
  PiEnvironmentSnapshot,
  PiMcpExposure,
  PiModel,
  PiShellApi,
  PiUpdateRunResult,
  PiUpdateStatus,
  ProtectedPathsConfig,
  ProviderAuthStatus,
  ProviderCatalogItem,
  ProviderCatalogPreview,
  ProviderModelSummary,
  SessionPreferences,
  ShellEnvironmentStatus,
  ShellUpdateRunResult,
  ShellUpdateStatus,
  ThinkingDisplayMode,
  WebSearchConfigStatus,
} from '../types/pi';
import { ProviderIcon } from './ProviderIcons';
import { AntigravityPanel } from './AntigravityPanel';

/** 设置弹窗对外暴露的标准 Props 签名 */
export interface SettingsModalProps {
  /** 是否打开设置弹窗 */
  isOpen: boolean;
  /** 默认激活的标签页：模型与账号 | Antigravity | 扩展与习惯 | 软件更新 | 常规 */
  initialTab?: SettingsTab;
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 当前后台 RPC 桥接运行信息 */
  runtime: BridgeRuntimeInfo;
  /** 当前 Pi RPC 已加载的实时可用模型列表 */
  availableModels?: PiModel[];
  /** 已保存的多工作区路径列表 */
  workspaces: string[];
  /** 切换到指定工作区回调 */
  onSelectWorkspace: (dirPath: string) => void;
  /** 弹出系统目录选择框新增并切换到新工作区 */
  onAddWorkspace: () => void;
  /** 从多工作区收藏列表中移除目录（不删本地文件） */
  onRemoveWorkspace: (dirPath: string) => void;
  /** 当模型凭证、MCP、AGENTS.md 或 Pi 内核变更后通知主界面热刷新 */
  onProvidersChanged: () => void;
  /** 当「会话偏好」变更后通知主界面即时同步 */
  onPreferencesChanged?: (prefs: SessionPreferences) => void;
  /** Antigravity 插件是否已启用挂载 */
  antigravityInstalled?: boolean;
  /** 磁盘上是否存在 Antigravity 插件（停用时仍为 true 以便一键重新启用；物理删除后为 false 彻底零残留） */
  antigravityAvailable?: boolean;
  /** Antigravity 当前可用账号数（侧栏微胶囊） */
  antigravityHealthyCount?: number;
  /** Antigravity 状态变更后回传父级（刷新顶栏 AGY 入口） */
  onAntigravityStateChange?: (st: AntigravityState) => void;
  /** 启停 Antigravity 插件后同步刷新 Pi 模型与会话状态 */
  onAntigravityToggled?: (st: AntigravityState) => void | Promise<void>;
  /** Antigravity 模型卡片点击「立即使用」切入模型（由 App 切换成功后才关闭弹窗） */
  onSelectModel?: (provider: string, modelId: string) => void | boolean | Promise<void | boolean>;
  /** 刷新 Antigravity 模型目录后同步更新底部模型下拉框 */
  onRefreshPiModels?: () => Promise<void>;
}

type SettingsTab = 'providers' | 'antigravity' | 'extensions' | 'updater' | 'about';
type FilterPill = 'all' | 'configured' | 'subscription' | 'api_key' | 'local';

/** 获取安全的预加载桥接对象（使用 Partial 确保所有方法均通过可选链安全兼容预览态） */
function getShellBridge(): Partial<PiShellApi> | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.piShell;
}

/** 规范化版本号字符串（去除前导 v，空值使用回退版本） */
function normalizeVersion(raw: string | undefined | null, fallback: string): string {
  const cleaned = (raw || '').trim().replace(/^v/i, '');
  return cleaned || fallback;
}

/** 规整用户输入的 GitHub 仓库标识，支持从完整 GitHub URL 提取 owner/repo */
function normalizeRepoSlug(raw: string): string {
  let text = raw.trim();
  if (!text) return '';
  text = text
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = text.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return text;
}

/** 将凭证来源枚举转换为简洁直观的展示文本 */
function formatAuthSource(status?: ProviderAuthStatus): string {
  if (!status?.configured) return '';
  if (status.source === 'auth_json_oauth') return 'OAuth';
  if (status.source === 'auth_json_key') return status.maskedKey || 'API Key';
  if (status.source === 'env') return status.maskedKey ? `ENV (${status.maskedKey})` : 'ENV';
  if (status.source === 'local_models_json') return '本地端点';
  return status.maskedKey || '已配置';
}

/** 根据认证模式生成清爽的微标文案 */
function formatAuthModeLabel(item: ProviderCatalogItem): string {
  if (item.badge) return item.badge;
  if (item.authMode === 'oauth') return 'OAuth 订阅';
  if (item.authMode === 'both') return '订阅 / API Key';
  if (item.authMode === 'local') return '本地免 Key';
  return item.category === 'subscription' ? '套餐 Key' : 'API Key';
}

/** 将数组按每行 2 张小卡片切分，便于在被点击行正下方无缝展开配置抽屉 */
function chunkIntoPairs<T>(items: T[]): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2));
  }
  return rows;
}

/** 对预览态下输入的 API Key 做头尾保留脱敏处理 */
function maskPreviewKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length <= 8) return '••••••';
  return `${trimmed.slice(0, 3)}•••${trimmed.slice(-4)}`;
}

/** 将上下文窗口大小格式化为简短标签（如 1M / 200K / 128K） */
function formatCompactCtx(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

/** 将模型上下文窗口识别来源枚举转换为悬停可读中文标签 */
function formatContextSourceLabel(
  ctxSource?: ContextWindowSource,
  modelSource?: 'builtin' | 'cloud' | 'custom',
  isCustomModel?: boolean
): string {
  switch (ctxSource) {
    case 'live_api':
      return '上游实时接口';
    case 'pi_catalog':
      return 'Pi 官方云端';
    case 'upstream_registry':
      return '公开规格库';
    case 'custom_manual':
      return '手动指定';
    case 'default_fallback':
      return '默认 128K 回退';
    default:
      return isCustomModel || modelSource === 'custom' ? '手动指定' : 'Pi 官方云端';
  }
}

/** 预览态下给卡片展示的轻量示例模型目录（仅在无 Electron 的纯浏览器静态预览时使用） */
const PREVIEW_CATALOG_FALLBACK: Record<string, ProviderCatalogPreview> = {
  deepseek: {
    providerId: 'deepseek',
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', contextWindow: 1000000, reasoning: true, source: 'cloud' },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', contextWindow: 1000000, reasoning: true, source: 'cloud' },
    ],
    totalCount: 2,
    customModelIds: [],
  },
  'google-ai-ultra': {
    providerId: 'google-ai-ultra',
    models: [
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', contextWindow: 1048576, reasoning: true, source: 'cloud' },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1048576, reasoning: true, source: 'cloud' },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', contextWindow: 1048576, reasoning: true, source: 'cloud' },
    ],
    totalCount: 4,
    customModelIds: [],
  },
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  initialTab = 'providers',
  onClose,
  runtime,
  availableModels = [],
  workspaces,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onProvidersChanged,
  onPreferencesChanged,
  antigravityInstalled = false,
  antigravityAvailable = false,
  antigravityHealthyCount,
  onAntigravityStateChange,
  onAntigravityToggled,
  onSelectModel,
  onRefreshPiModels,
}) => {
  // 当前左侧选中的导航页签
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  // -------------------- 页签 1：模型与账号状态 --------------------
  const [statuses, setStatuses] = useState<Record<string, ProviderAuthStatus>>({});
  const [catalogPreviews, setCatalogPreviews] = useState<Record<string, ProviderCatalogPreview>>({});
  const [isLoadingStatuses, setIsLoadingStatuses] = useState(false);
  const [isRefreshingCatalog, setIsRefreshingCatalog] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterPill>('all');

  // 当前展开内联配置抽屉的提供商 ID 与表单草稿
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [localBaseUrl, setLocalBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [localModelId, setLocalModelId] = useState('qwen2.5-coder:14b');
  const [busyProviderAction, setBusyProviderAction] = useState(false);
  const [isFetchingLiveModels, setIsFetchingLiveModels] = useState(false);
  const [liveFetchByProvider, setLiveFetchByProvider] = useState<
    Record<string, FetchProviderModelsResult>
  >({});
  const [customModelDraft, setCustomModelDraft] = useState('');
  const [customModelCtxDraft, setCustomModelCtxDraft] = useState('');
  const [liveFilterQuery, setLiveFilterQuery] = useState('');
  const [showAllActiveModels, setShowAllActiveModels] = useState(false);
  const [providerFeedback, setProviderFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  // -------------------- 页签 2（卡片 1）：Pi Shell 客户端外壳更新状态 --------------------
  const [shellStatus, setShellStatus] = useState<ShellUpdateStatus | null>(null);
  const [shellRepoDraft, setShellRepoDraft] = useState('');
  const [isCheckingShell, setIsCheckingShell] = useState(false);
  const [isSavingShellRepo, setIsSavingShellRepo] = useState(false);
  const [isRunningShellUpdate, setIsRunningShellUpdate] = useState(false);
  const [shellUpdateResult, setShellUpdateResult] = useState<ShellUpdateRunResult | null>(null);
  const [showShellOutput, setShowShellOutput] = useState(false);
  const [shellFeedback, setShellFeedback] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const repoDraftEditedRef = useRef(false);

  // -------------------- 页签 2（卡片 2）：Pi Coding Agent 底层内核更新状态 --------------------
  const [piUpdateStatus, setPiUpdateStatus] = useState<PiUpdateStatus | null>(null);
  const [isCheckingPi, setIsCheckingPi] = useState(false);
  const [isRunningPiUpdate, setIsRunningPiUpdate] = useState(false);
  const [piUpdateResult, setPiUpdateResult] = useState<PiUpdateRunResult | null>(null);
  const [showPiOutput, setShowPiOutput] = useState(false);

  // -------------------- 页签 3：常规设置（桌面快捷方式 & 工作区操作菜单）状态 --------------------
  const [isCreatingShortcut, setIsCreatingShortcut] = useState(false);
  const [shortcutFeedback, setShortcutFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [shellEnvStatus, setShellEnvStatus] = useState<ShellEnvironmentStatus | null>(null);
  const [isUpdatingShellEnv, setIsUpdatingShellEnv] = useState(false);
  const [shellEnvFeedback, setShellEnvFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [desktopNotifyEnabled, setDesktopNotifyEnabled] = useState<boolean>(true);
  const [sessionPrefs, setSessionPrefs] = useState<SessionPreferences>({
    defaultProvider: '',
    defaultModel: '',
    defaultThinkingLevel: 'medium',
    defaultSafetyMode: 'auto',
    thinkingDisplayMode: 'collapsed',
    rightCapabilitiesDefaultOpen: true,
    defaultToolGroups: [],
  });
  const [prefsFeedback, setPrefsFeedback] = useState<string | null>(null);
  const [isWorkspaceActionOpen, setIsWorkspaceActionOpen] = useState(false);
  const workspaceActionRef = useRef<HTMLDivElement | null>(null);

  // -------------------- 页签 2：扩展与习惯（MCP / Skills / AGENTS.md） --------------------
  const [envSnapshot, setEnvSnapshot] = useState<PiEnvironmentSnapshot | null>(null);
  const [isLoadingEnv, setIsLoadingEnv] = useState(false);
  const [busyMcpName, setBusyMcpName] = useState<string | null>(null);
  const [agentsMdDraft, setAgentsMdDraft] = useState('');
  const [agentsMdOriginal, setAgentsMdOriginal] = useState('');
  const [isSavingAgentsMd, setIsSavingAgentsMd] = useState(false);
  // Pi 原生 Prompt 模板库（<agent-dir>/prompts/*.md）
  const [promptTemplates, setPromptTemplates] = useState<NativePromptTemplate[]>([]);
  const [editingPromptFile, setEditingPromptFile] = useState<string | null>(null);
  const [promptNameDraft, setPromptNameDraft] = useState('');
  const [promptContentDraft, setPromptContentDraft] = useState('');
  const [isPromptEditorOpen, setIsPromptEditorOpen] = useState(false);
  const [isSavingPrompt, setIsSavingPrompt] = useState(false);
  // 联网搜索服务商配置（免费免配 / 博查 / Tavily / Brave）
  const [webSearchStatus, setWebSearchStatus] = useState<WebSearchConfigStatus | null>(null);
  const [webSearchProviderDraft, setWebSearchProviderDraft] = useState<'free' | 'bocha' | 'tavily' | 'brave'>('free');
  const [webSearchKeyDraft, setWebSearchKeyDraft] = useState('');
  const [isSavingWebSearch, setIsSavingWebSearch] = useState(false);
  // Pi 原生增强能力（Codemode 沙箱编排 / 自适应自动压缩 / 敏感路径防误写）
  const [codemodeStatus, setCodemodeStatus] = useState<CodemodeStatus>({
    enabled: true,
    settingsPath: '',
  });
  const [isTogglingCodemode, setIsTogglingCodemode] = useState(false);
  const [isTogglingAntigravityPlugin, setIsTogglingAntigravityPlugin] = useState(false);
  const [codemodeHint, setCodemodeHint] = useState<string | null>(null);
  const [autocompactCfg, setAutocompactCfg] = useState<AutocompactConfig>({ mode: 'auto' });
  const [autocompactModeDraft, setAutocompactModeDraft] =
    useState<AutocompactConfig['mode']>('auto');
  const [autocompactValueDraft, setAutocompactValueDraft] = useState('75');
  const [isSavingAutocompact, setIsSavingAutocompact] = useState(false);
  const [protectedPathsCfg, setProtectedPathsCfg] = useState<ProtectedPathsConfig>({
    enabled: true,
    paths: ['.env', '.env.*', '.git/', 'node_modules/', 'auth.json', 'mcp-auth.json'],
    configPath: '',
  });
  const [newProtectedPathDraft, setNewProtectedPathDraft] = useState('');
  const [isSavingProtectedPaths, setIsSavingProtectedPaths] = useState(false);
  const [extFeedback, setExtFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  // 对话回复阅读字号与行高舒适度（紧凑 / 舒适 / 宽松，纯前端 CSS 变量即刻生效）
  const [proseDensity, setProseDensity] = useState<ProseDensity>(() => readStoredProseDensity());

  // 记录本次打开弹窗周期内是否已完成首次双轨版本检查
  const hasCheckedOnOpenRef = useRef(false);
  // 指向当前展开的内联配置面板 DOM，便于自动平滑滚动进可视区
  const inlineDrawerRef = useRef<HTMLDivElement | null>(null);
  // 缓存 Antigravity 最新状态，供设置弹窗真正关闭时安全清理进行中的 OAuth 登录进程
  const lastAntigravityStateRef = useRef<AntigravityState | null>(null);

  const handleAntigravityStateChange = useCallback(
    (st: AntigravityState) => {
      lastAntigravityStateRef.current = st;
      onAntigravityStateChange?.(st);
    },
    [onAntigravityStateChange]
  );

  const isSettingsOpenRef = useRef(isOpen);
  useEffect(() => {
    const wasOpen = isSettingsOpenRef.current;
    isSettingsOpenRef.current = isOpen;
    if (!wasOpen || isOpen) return;

    const bridge = getShellBridge();
    if (!bridge) return;
    const isActiveLogin = (status: string | undefined) =>
      status === 'starting' || status === 'awaiting_code' || status === 'completing';
    const cancelLogin = (accountId: string) => {
      try {
        void Promise.resolve(bridge.cancelAntigravityLogin?.(accountId)).catch(() => {});
      } catch {
        // 清理失败不影响弹窗关闭
      }
    };

    const knownActiveLogin = lastAntigravityStateRef.current?.activeLogin;
    if (knownActiveLogin && isActiveLogin(knownActiveLogin.status)) {
      cancelLogin(knownActiveLogin.accountId);
    }
    lastAntigravityStateRef.current = null;

    const getState = bridge.getAntigravityState;
    if (getState) {
      void getState()
        .then((st) => {
          const active = st?.activeLogin;
          if (active && isActiveLogin(active.status)) {
            cancelLogin(active.accountId);
          }
        })
        .catch(() => {});
    }
  }, [isOpen]);

  // 点击常规页工作区操作菜单外部时自动收起
  useEffect(() => {
    if (!isWorkspaceActionOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        workspaceActionRef.current &&
        !workspaceActionRef.current.contains(e.target as Node)
      ) {
        setIsWorkspaceActionOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isWorkspaceActionOpen]);

  // 每次打开弹窗或外部指定 initialTab 变化时，自动切到目标页签并清理未保存密钥草稿
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setWebSearchKeyDraft('');
    }
  }, [isOpen, initialTab]);

  const showAntigravityEntry = Boolean(antigravityInstalled || antigravityAvailable);

  // 弹窗打开期间插件被从磁盘彻底移除时，自动从 Antigravity 页签回退到模型与账号，绝不留下残余界面
  useEffect(() => {
    if (activeTab === 'antigravity' && !showAntigravityEntry) {
      setActiveTab('providers');
    }
  }, [activeTab, showAntigravityEntry]);

  // 支持按键盘 Escape 关闭弹窗
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  /** 读取原生 MCP、Skills 与全局 AGENTS.md 状态 */
  const refreshExtensionsState = useCallback(async () => {
    const bridge = getShellBridge();
    setIsLoadingEnv(true);
    try {
      if (bridge?.getEnvironmentSnapshot) {
        const snap = await bridge.getEnvironmentSnapshot(runtime.cwd);
        setEnvSnapshot(snap);
      } else {
        // 浏览器纯预览态演示数据
        setEnvSnapshot({
          cwd: runtime.cwd || 'workspace',
          agentDir: runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent',
          ruleFiles: [],
          skills: [
            {
              name: 'ui-browser-verify',
              description: '修改前端/界面代码后自动使用 playwright 浏览器验收并检查控制台报错',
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
              description: '控制本地 Chrome 浏览器打开网页、交互、检查控制台报错与截图验收',
              enabled: true,
              exposure: 'deferred',
            },
          ],
          globalAgentsMdPath: 'D:\\aiwork\\piwork\\pi-agent\\AGENTS.md',
          globalMcpJsonPath: 'D:\\aiwork\\piwork\\pi-agent\\mcp.json',
        });
      }

      if (bridge?.getGlobalAgentsMd) {
        const doc = await bridge.getGlobalAgentsMd();
        setAgentsMdDraft(doc.content || '');
        setAgentsMdOriginal(doc.content || '');
      }
      if (bridge?.listPromptTemplates) {
        const templates = await bridge.listPromptTemplates();
        setPromptTemplates(Array.isArray(templates) ? templates : []);
      }
      if (bridge?.getWebSearchConfig) {
        const wsCfg = await bridge.getWebSearchConfig();
        setWebSearchStatus(wsCfg);
        setWebSearchProviderDraft(wsCfg.provider || 'free');
      }
      if (bridge?.getCodemodeStatus) {
        const cm = await bridge.getCodemodeStatus();
        setCodemodeStatus(cm);
      }
      if (bridge?.getAutocompactConfig) {
        const ac = await bridge.getAutocompactConfig();
        setAutocompactCfg(ac);
        setAutocompactModeDraft(ac.mode || 'auto');
        if (typeof ac.value === 'number' && Number.isFinite(ac.value)) {
          setAutocompactValueDraft(String(ac.value));
        }
      }
      if (bridge?.getProtectedPathsConfig) {
        const pp = await bridge.getProtectedPathsConfig();
        setProtectedPathsCfg(pp);
      }
    } catch {
      // 忽略异常
    } finally {
      setIsLoadingEnv(false);
    }
  }, [runtime.cwd, runtime.agentDir]);

  // 切到“扩展与习惯”页签或打开弹窗时拉取最新 MCP / Skills / AGENTS.md
  useEffect(() => {
    if (!isOpen || activeTab !== 'extensions') return;
    setExtFeedback(null);
    setCodemodeHint(null);
    void refreshExtensionsState();
  }, [isOpen, activeTab, refreshExtensionsState]);

  /** 切换指定全局 MCP 服务的启用状态或暴露模式 */
  const handleUpdateMcp = async (
    name: string,
    patch: { enabled?: boolean; exposure?: PiMcpExposure }
  ) => {
    setBusyMcpName(name);
    setExtFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.updateMcpServer) {
        const res = await bridge.updateMcpServer(name, patch);
        if (!res.success) {
          setExtFeedback({ type: 'error', text: res.error || '更新 MCP 配置失败' });
          return;
        }
        await refreshExtensionsState();
        onProvidersChanged();
        setExtFeedback({ type: 'success', text: `已更新 ${name} 并同步 Pi 内核` });
      } else {
        setEnvSnapshot((prev) =>
          prev
            ? {
                ...prev,
                mcpServers: prev.mcpServers.map((s) =>
                  s.name === name ? { ...s, ...patch } : s
                ),
              }
            : prev
        );
        setExtFeedback({ type: 'success', text: `已更新 ${name}` });
      }
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '更新 MCP 配置失败',
      });
    } finally {
      setBusyMcpName(null);
    }
  };

  /** 插入一键前端浏览器验收习惯模板到全局 AGENTS.md 草稿 */
  const handleInsertBrowserHabitTemplate = () => {
    const snippet =
      '- 修改网页、前端组件或桌面端界面代码后，编译通过后请主动加载 `ui-browser-verify` 技能并使用 `playwright` 浏览器工具打开本地页面检查控制台报错并截图验收，确认无误后再交付。';
    setAgentsMdDraft((prev) => {
      if (prev.includes('ui-browser-verify') || prev.includes('playwright')) {
        return prev;
      }
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed}\n${snippet}\n` : `# 全局工作习惯\n\n${snippet}\n`;
    });
  };

  /** 保存全局 AGENTS.md */
  const handleSaveAgentsMd = async () => {
    setIsSavingAgentsMd(true);
    setExtFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.saveGlobalAgentsMd) {
        const res = await bridge.saveGlobalAgentsMd(agentsMdDraft);
        if (!res.success) {
          setExtFeedback({ type: 'error', text: res.error || '保存 AGENTS.md 失败' });
          return;
        }
        setAgentsMdOriginal(agentsMdDraft);
        await refreshExtensionsState();
        onProvidersChanged();
        setExtFeedback({
          type: 'success',
          text: agentsMdDraft.trim() ? '已保存全局 AGENTS.md 并同步' : '已清空全局 AGENTS.md',
        });
      } else {
        setAgentsMdOriginal(agentsMdDraft);
        setExtFeedback({ type: 'success', text: '已保存全局 AGENTS.md' });
      }
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存 AGENTS.md 失败',
      });
    } finally {
      setIsSavingAgentsMd(false);
    }
  };

  /** 打开新建或编辑原生 Prompt 模板表单 */
  const handleStartNewPromptTemplate = (preset?: { name: string; content: string }) => {
    setEditingPromptFile(null);
    setPromptNameDraft(preset?.name || '');
    setPromptContentDraft(preset?.content || '');
    setIsPromptEditorOpen(true);
    setExtFeedback(null);
  };

  const handleEditPromptTemplate = (tpl: NativePromptTemplate) => {
    setEditingPromptFile(tpl.fileName);
    setPromptNameDraft(tpl.name);
    setPromptContentDraft(tpl.content);
    setIsPromptEditorOpen(true);
    setExtFeedback(null);
  };

  const handleSavePromptTemplate = async () => {
    const cleanName = promptNameDraft.trim();
    if (!cleanName || !promptContentDraft.trim()) {
      setExtFeedback({ type: 'error', text: '请填写模板名称与指令正文' });
      return;
    }
    setIsSavingPrompt(true);
    setExtFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.savePromptTemplate) {
        const res = await bridge.savePromptTemplate(
          cleanName,
          promptContentDraft,
          editingPromptFile || undefined
        );
        if (!res.success) {
          setExtFeedback({ type: 'error', text: res.error || '保存指令模板失败' });
          return;
        }
        setIsPromptEditorOpen(false);
        await refreshExtensionsState();
        onProvidersChanged();
        setExtFeedback({
          type: 'success',
          text: `已保存模板 /${res.template?.name || cleanName}（在输入框输入 / 即可直接唤出）`,
        });
      }
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存指令模板失败',
      });
    } finally {
      setIsSavingPrompt(false);
    }
  };

  const handleDeletePromptTemplate = async (tpl: NativePromptTemplate) => {
    const bridge = getShellBridge();
    if (!bridge?.deletePromptTemplate) return;
    setExtFeedback(null);
    const res = await bridge.deletePromptTemplate(tpl.fileName);
    if (res.success) {
      if (editingPromptFile === tpl.fileName) setIsPromptEditorOpen(false);
      await refreshExtensionsState();
      onProvidersChanged();
      setExtFeedback({ type: 'success', text: `已将模板 /${tpl.name} 移入回收站` });
    } else {
      setExtFeedback({ type: 'error', text: res.error || '删除模板失败' });
    }
  };

  /** 保存联网搜索服务商与可选 API Key */
  const handleSaveWebSearchConfig = async (clearKey = false) => {
    const bridge = getShellBridge();
    if (!bridge?.saveWebSearchConfig) return;
    setIsSavingWebSearch(true);
    setExtFeedback(null);
    try {
      const targetProvider = clearKey ? 'free' : webSearchProviderDraft;
      const res = await bridge.saveWebSearchConfig({
        provider: targetProvider,
        apiKey: clearKey ? '' : webSearchKeyDraft.trim() || undefined,
        clearKey,
      });
      setWebSearchStatus(res.status);
      if (res.success) {
        setWebSearchProviderDraft(res.status.provider);
        setWebSearchKeyDraft('');
        setExtFeedback({
          type: 'success',
          text:
            targetProvider === 'free'
              ? '已切换为免配置免费联网搜索源（立即可用）'
              : `已保存 ${targetProvider.toUpperCase()} 联网搜索配置并立即生效`,
        });
      } else {
        setExtFeedback({ type: 'error', text: res.error || '保存联网搜索配置失败' });
      }
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存联网搜索配置失败',
      });
    } finally {
      setIsSavingWebSearch(false);
    }
  };

  /** 在「扩展与习惯」页签内快捷启停 Antigravity 插件 */
  const handleQuickToggleAntigravity = async () => {
    if (isTogglingAntigravityPlugin) return;
    const bridge = getShellBridge();
    if (!bridge?.setAntigravityEnabled) return;
    const nextEnabled = !antigravityInstalled;
    setIsTogglingAntigravityPlugin(true);
    setExtFeedback(null);
    try {
      const res = await bridge.setAntigravityEnabled(nextEnabled);
      onAntigravityStateChange?.(res.state);
      if (!res.ok) {
        setExtFeedback({ type: 'error', text: res.error || '切换 Antigravity 插件失败' });
        return;
      }
      await onAntigravityToggled?.(res.state);
      setExtFeedback({
        type: 'success',
        text: nextEnabled
          ? 'Antigravity 插件已启用并同步模型列表'
          : 'Antigravity 插件已关闭（后台进程已停止，账号配置已安全保留）',
      });
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '切换 Antigravity 插件失败',
      });
    } finally {
      setIsTogglingAntigravityPlugin(false);
    }
  };

  /** 切换原生 Codemode 沙箱编排（builtin:codemode）并实时落盘 settings.json */
  const handleToggleCodemode = async () => {
    const nextEnabled = !codemodeStatus.enabled;
    setIsTogglingCodemode(true);
    setExtFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.setCodemodeEnabled) {
        const res = await bridge.setCodemodeEnabled(nextEnabled);
        if (!res.success) {
          setExtFeedback({ type: 'error', text: res.error || '切换 Codemode 开关失败' });
          return;
        }
        setCodemodeStatus({ enabled: res.enabled, settingsPath: res.settingsPath });
        onProvidersChanged();
      } else {
        setCodemodeStatus((prev) => ({ ...prev, enabled: nextEnabled }));
      }
      if (nextEnabled) {
        setCodemodeHint(
          '已写入原生 settings.json · 空闲会话已自动热重载，已有对话输入 /reload 或开启新对话即生效'
        );
        setExtFeedback({
          type: 'success',
          text: '已开启 Codemode 沙箱编排（空闲会话已自动热重载，已有对话可 /reload 或新对话生效）',
        });
      } else {
        setCodemodeHint(
          '已写入原生 settings.json · 空闲会话已自动热重载，已有对话需开启新对话生效'
        );
        setExtFeedback({
          type: 'success',
          text: '已关闭 Codemode 沙箱编排（空闲会话已自动热重载，已有对话需新对话生效）',
        });
      }
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '切换 Codemode 开关失败',
      });
    } finally {
      setIsTogglingCodemode(false);
    }
  };

  /** 保存自适应上下文自动压缩策略（pi-shell-autocompact.json） */
  const handleSaveAutocompact = async (rawCfg: AutocompactConfig) => {
    const prevSavedMode = autocompactCfg.mode;
    let normalized: AutocompactConfig;
    if (rawCfg.mode === 'percent') {
      const v = Number(rawCfg.value);
      if (!Number.isFinite(v) || v < 20 || v > 95) {
        setExtFeedback({ type: 'error', text: '按比例自动压缩的范围需在 20% ~ 95% 之间' });
        return;
      }
      normalized = { mode: 'percent', value: Math.round(v) };
    } else if (rawCfg.mode === 'tokens') {
      const v = Number(rawCfg.value);
      if (!Number.isFinite(v) || v < 16384) {
        setExtFeedback({ type: 'error', text: '固定 Token 压缩阈值至少需为 16384' });
        return;
      }
      normalized = { mode: 'tokens', value: Math.round(v) };
    } else {
      normalized = { mode: rawCfg.mode };
    }

    setIsSavingAutocompact(true);
    setExtFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.saveAutocompactConfig) {
        const res = await bridge.saveAutocompactConfig(normalized);
        if (!res.success) {
          setAutocompactModeDraft(prevSavedMode);
          setExtFeedback({ type: 'error', text: res.error || '保存自动压缩策略失败' });
          return;
        }
        setAutocompactCfg(res.config);
        setAutocompactModeDraft(res.config.mode);
        if (res.config.value !== undefined) {
          setAutocompactValueDraft(String(res.config.value));
        }
      } else {
        setAutocompactCfg(normalized);
        setAutocompactModeDraft(normalized.mode);
        if (normalized.value !== undefined) {
          setAutocompactValueDraft(String(normalized.value));
        }
      }
      const modeDesc =
        normalized.mode === 'auto'
          ? '智能自适应'
          : normalized.mode === 'percent'
            ? `按比例 ${normalized.value}%`
            : normalized.mode === 'tokens'
              ? `固定 ${normalized.value?.toLocaleString()} tokens`
              : '已关闭';
      setExtFeedback({
        type: 'success',
        text: `已更新上下文自动压缩策略：${modeDesc}`,
      });
    } catch (err) {
      setAutocompactModeDraft(prevSavedMode);
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存自动压缩策略失败',
      });
    } finally {
      setIsSavingAutocompact(false);
    }
  };

  /** 更新敏感路径防误写总开关或路径规则列表（pi-shell-protected-paths.json） */
  const handleSaveProtectedPaths = async (
    patch: { enabled?: boolean; paths?: string[] },
    toastText?: string
  ): Promise<boolean> => {
    setIsSavingProtectedPaths(true);
    setExtFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.saveProtectedPathsConfig) {
        const res = await bridge.saveProtectedPathsConfig(patch);
        if (!res.success) {
          setExtFeedback({ type: 'error', text: res.error || '保存敏感路径配置失败' });
          return false;
        }
        setProtectedPathsCfg(res.config);
      } else {
        setProtectedPathsCfg((prev) => ({
          ...prev,
          ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
          ...(patch.paths !== undefined ? { paths: patch.paths } : {}),
        }));
      }
      if (toastText) {
        setExtFeedback({ type: 'success', text: toastText });
      }
      return true;
    } catch (err) {
      setExtFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存敏感路径配置失败',
      });
      return false;
    } finally {
      setIsSavingProtectedPaths(false);
    }
  };

  const handleAddProtectedPathRule = async () => {
    const cleanRule = newProtectedPathDraft.trim();
    if (!cleanRule) return;
    if (protectedPathsCfg.paths.includes(cleanRule)) {
      setNewProtectedPathDraft('');
      setExtFeedback({ type: 'success', text: `保护规则 ${cleanRule} 已在清单中` });
      return;
    }
    const ok = await handleSaveProtectedPaths(
      { paths: [...protectedPathsCfg.paths, cleanRule] },
      `已添加敏感路径保护规则：${cleanRule}`
    );
    if (ok) {
      setNewProtectedPathDraft('');
    }
  };

  /** 读取本机模型提供商的最新凭证就绪状态与全厂商动态模型目录 */
  const refreshProviderStatuses = useCallback(async () => {
    const bridge = getShellBridge();
    setIsLoadingStatuses(true);
    try {
      if (bridge?.getProviderStatuses) {
        const next = await bridge.getProviderStatuses();
        setStatuses(next || {});
      }
      if (bridge?.getProviderCatalogPreviews) {
        const previews = await bridge.getProviderCatalogPreviews();
        setCatalogPreviews(previews || {});
      } else {
        setCatalogPreviews(PREVIEW_CATALOG_FALLBACK);
      }
    } catch {
      // 保持静默容错，避免打断设置面板交互
    } finally {
      setIsLoadingStatuses(false);
    }
  }, []);

  /** 顶栏「刷新模型」：联网运行 `pi update --models` 并热同步全部厂商目录与凭证状态 */
  const handleRefreshAllModels = useCallback(async () => {
    const bridge = getShellBridge();
    setIsRefreshingCatalog(true);
    try {
      if (bridge?.refreshPiModelCatalog) {
        await bridge.refreshPiModelCatalog();
      }
      await refreshProviderStatuses();
      onProvidersChanged();
    } catch {
      // 忽略异常
    } finally {
      setIsRefreshingCatalog(false);
    }
  }, [refreshProviderStatuses, onProvidersChanged]);

  /** 检查 Pi Shell 客户端外壳（GitHub）更新状态 */
  const handleCheckShellUpdate = useCallback(async () => {
    setIsCheckingShell(true);
    setShellFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.checkShellUpdate) {
        const res = await bridge.checkShellUpdate();
        setShellStatus(res);
        if (res.repoSlug && !repoDraftEditedRef.current) {
          setShellRepoDraft(res.repoSlug);
        }
      } else {
        // 浏览器预览态零报错回退
        const slug = normalizeRepoSlug(shellRepoDraft);
        setShellStatus({
          currentVersion: '1.2.0',
          repoSlug: slug,
          mode: slug ? 'git' : 'unconfigured',
          hasUpdate: false,
          checkedAt: Date.now(),
        });
      }
    } catch (err) {
      setShellFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '检查客户端更新失败',
      });
    } finally {
      setIsCheckingShell(false);
    }
  }, [shellRepoDraft]);

  /** 保存 Pi Shell 客户端绑定的 GitHub 仓库（owner/repo） */
  const handleSaveShellRepo = async () => {
    const cleanedSlug = normalizeRepoSlug(shellRepoDraft);
    setShellRepoDraft(cleanedSlug);
    setIsSavingShellRepo(true);
    setShellFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.saveShellRepoConfig) {
        const res = await bridge.saveShellRepoConfig(cleanedSlug);
        setShellStatus(res);
        if (res.repoSlug !== undefined) {
          setShellRepoDraft(res.repoSlug);
        }
        repoDraftEditedRef.current = false;
        setShellFeedback({
          type: 'success',
          text: cleanedSlug ? `已绑定仓库 ${res.repoSlug || cleanedSlug}` : '已清除仓库绑定',
        });
      } else {
        // 浏览器预览态零报错模拟保存
        const nextStatus: ShellUpdateStatus = {
          currentVersion: shellStatus?.currentVersion || '0.2.0',
          repoSlug: cleanedSlug,
          mode: cleanedSlug ? 'git' : 'unconfigured',
          hasUpdate: false,
          checkedAt: Date.now(),
        };
        setShellStatus(nextStatus);
        repoDraftEditedRef.current = false;
        setShellFeedback({
          type: 'success',
          text: cleanedSlug ? `已绑定仓库 ${cleanedSlug}` : '已清除仓库绑定',
        });
      }
    } catch (err) {
      setShellFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存 GitHub 仓库失败',
      });
    } finally {
      setIsSavingShellRepo(false);
    }
  };

  /** 执行 Pi Shell 客户端外壳更新（拉取 GitHub 更新并构建 / 打开最新 Release） */
  const handleRunShellUpdate = async () => {
    setIsRunningShellUpdate(true);
    setShellFeedback(null);
    setShellUpdateResult(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.runShellUpdate) {
        const res = await bridge.runShellUpdate();
        setShellUpdateResult(res);
        if (res.output) {
          setShowShellOutput(true);
        }
        await handleCheckShellUpdate();
      } else {
        // 浏览器预览态零报错模拟更新反馈
        const slug = normalizeRepoSlug(shellRepoDraft) || shellStatus?.repoSlug || '';
        if (!slug) {
          setShellFeedback({
            type: 'info',
            text: '请先输入并保存 GitHub 仓库（格式：用户名/仓库名）',
          });
        } else {
          const ver = normalizeVersion(shellStatus?.currentVersion, '1.2.0');
          setShellUpdateResult({
            success: true,
            needRelaunch: false,
            output: [
              `$ git fetch https://github.com/${slug}.git`,
              `✓ Pi Shell v${ver} 当前已是最新版本。`,
            ].join('\n'),
          });
          setShowShellOutput(true);
        }
      }
    } catch (err) {
      setShellUpdateResult({
        success: false,
        output: err instanceof Error ? err.message : '执行客户端更新失败',
      });
      setShowShellOutput(true);
    } finally {
      setIsRunningShellUpdate(false);
    }
  };

  /** 一键热重启 Pi Shell 桌面客户端以应用新构建版本 */
  const handleRelaunchApp = async () => {
    const bridge = getShellBridge();
    if (bridge?.relaunchApp) {
      await bridge.relaunchApp();
    } else {
      setShellFeedback({
        type: 'info',
        text: '在桌面客户端内将立即热重启应用并加载新版本',
      });
    }
  };

  /** 检查本机与 npm 官方源的 Pi Coding Agent 内核版本状态 */
  const handleCheckPiUpdate = useCallback(async () => {
    setIsCheckingPi(true);
    try {
      const bridge = getShellBridge();
      if (bridge?.checkPiUpdate) {
        const res = await bridge.checkPiUpdate();
        setPiUpdateStatus(res);
      } else {
        // 浏览器预览态零报错回退
        const fallbackVer = normalizeVersion(runtime.piVersion, '1.9.1');
        setPiUpdateStatus({
          installed: true,
          currentVersion: fallbackVer,
          latestVersion: fallbackVer,
          hasUpdate: false,
          agentDir: runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent',
          piBinaryPath: 'pi',
          checkedAt: Date.now(),
        });
      }
    } catch (err) {
      setPiUpdateStatus({
        installed: Boolean(runtime.piVersion),
        currentVersion: normalizeVersion(runtime.piVersion, '1.9.1'),
        latestVersion: null,
        hasUpdate: false,
        agentDir: runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent',
        piBinaryPath: 'pi',
        checkedAt: Date.now(),
        error: err instanceof Error ? err.message : '版本检测失败',
      });
    } finally {
      setIsCheckingPi(false);
    }
  }, [runtime.agentDir, runtime.piVersion]);

  /** 一键执行 Pi Coding Agent 内核升级（pi update --all） */
  const handleRunPiUpdate = async () => {
    setIsRunningPiUpdate(true);
    setShowPiOutput(true);
    setPiUpdateResult(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.runPiUpdate) {
        const res = await bridge.runPiUpdate();
        setPiUpdateResult(res);
        await handleCheckPiUpdate();
        if (res.success) {
          onProvidersChanged();
        }
      } else {
        // 浏览器预览态优雅模拟输出
        const ver = normalizeVersion(runtime.piVersion, '1.9.1');
        setPiUpdateResult({
          success: true,
          newVersion: ver,
          output: [
            '$ pi update --all',
            `✓ @earendil-works/pi-coding-agent (v${ver}) 已是最新版本。`,
          ].join('\n'),
        });
      }
    } catch (err) {
      setPiUpdateResult({
        success: false,
        newVersion: piUpdateStatus?.currentVersion || normalizeVersion(runtime.piVersion, '1.9.1'),
        output: err instanceof Error ? err.message : '执行内核更新失败',
      });
    } finally {
      setIsRunningPiUpdate(false);
    }
  };

  /** 在用户桌面生成 Pi Shell 快捷图标 */
  const handleCreateDesktopShortcut = async () => {
    setIsCreatingShortcut(true);
    setShortcutFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.createDesktopShortcut) {
        const res = await bridge.createDesktopShortcut();
        if (res.success) {
          setShortcutFeedback({
            type: 'success',
            text: '已在桌面创建 Pi Shell 快捷图标',
          });
        } else {
          setShortcutFeedback({
            type: 'error',
            text: res.error || '创建桌面快捷图标失败',
          });
        }
      } else {
        // 浏览器预览态零报错优雅反馈
        setShortcutFeedback({
          type: 'success',
          text: '已在桌面创建 Pi Shell 快捷图标',
        });
      }
    } catch (err) {
      setShortcutFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '创建桌面快捷图标失败',
      });
    } finally {
      setIsCreatingShortcut(false);
    }
  };

  /** 在系统资源管理器打开指定本地目录 */
  const handleOpenFolder = async (targetPath: string) => {
    if (!targetPath) return;
    const bridge = getShellBridge();
    if (bridge?.openPathInExplorer) {
      await bridge.openPathInExplorer(targetPath);
    }
  };

  /** 刷新本机命令行环境（Git Bash / 原生 PowerShell）状态 */
  const refreshShellEnvStatus = useCallback(async () => {
    const bridge = getShellBridge();
    if (bridge?.getShellEnvironmentStatus) {
      try {
        const status = await bridge.getShellEnvironmentStatus();
        setShellEnvStatus(status);
      } catch {
        // 忽略探查异常
      }
    }
    if (bridge?.getDesktopNotifyEnabled) {
      try {
        const enabled = await bridge.getDesktopNotifyEnabled();
        setDesktopNotifyEnabled(Boolean(enabled));
      } catch {
        // 忽略
      }
    }
    if (bridge?.getSessionPreferences) {
      try {
        const prefs = await bridge.getSessionPreferences();
        setSessionPrefs(prefs);
      } catch {
        // 忽略
      }
    }
  }, []);

  /** 更新「会话偏好」并同步到 Pi 原生 settings.json 与主界面 */
  const handleUpdateSessionPrefs = async (patch: Partial<SessionPreferences>) => {
    const optimistic: SessionPreferences = { ...sessionPrefs, ...patch };
    setSessionPrefs(optimistic);
    setPrefsFeedback(null);
    const bridge = getShellBridge();
    if (!bridge?.saveSessionPreferences) {
      onPreferencesChanged?.(optimistic);
      return;
    }
    try {
      const res = await bridge.saveSessionPreferences(patch);
      if (res.success) {
        setSessionPrefs(res.preferences);
        onPreferencesChanged?.(res.preferences);
        setPrefsFeedback(
          res.nativeSettingsChanged
            ? '已保存至原生 settings.json，新会话自动生效'
            : '已保存会话偏好'
        );
      } else {
        setSessionPrefs(res.preferences);
        setPrefsFeedback(res.error || '保存偏好失败');
      }
    } catch (err) {
      setPrefsFeedback(err instanceof Error ? err.message : '保存偏好失败');
    }
  };

  const handleToggleDesktopNotify = async () => {
    const next = !desktopNotifyEnabled;
    setDesktopNotifyEnabled(next);
    const bridge = getShellBridge();
    if (bridge?.setDesktopNotifyEnabled) {
      try {
        const saved = await bridge.setDesktopNotifyEnabled(next);
        setDesktopNotifyEnabled(Boolean(saved));
      } catch {
        // 忽略
      }
    }
  };

  /** 通过系统文件选择框绑定本机 bash.exe（写入原生 settings.json 的 shellPath） */
  const handlePickBashExecutable = async () => {
    const bridge = getShellBridge();
    if (!bridge?.pickBashExecutable) return;
    setIsUpdatingShellEnv(true);
    setShellEnvFeedback(null);
    try {
      const res = await bridge.pickBashExecutable();
      setShellEnvStatus(res.status);
      if (res.cancelled) return;
      if (res.success) {
        setShellEnvFeedback({ type: 'success', text: '已写入原生 settings.json 并完成热重载' });
      } else {
        setShellEnvFeedback({ type: 'error', text: res.error || '配置 bash.exe 失败' });
      }
    } catch (err) {
      setShellEnvFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '配置 bash.exe 失败',
      });
    } finally {
      setIsUpdatingShellEnv(false);
    }
  };

  /** 切换 Pi 官方原生默认命令行工具（Bash / PowerShell） */
  const handleToggleShellToolMode = async (nextMode: 'bash' | 'powershell') => {
    const bridge = getShellBridge();
    if (!bridge?.setShellToolMode) return;
    setIsUpdatingShellEnv(true);
    setShellEnvFeedback(null);
    try {
      const res = await bridge.setShellToolMode(nextMode);
      setShellEnvStatus(res.status);
      if (res.success) {
        onProvidersChanged();
        setShellEnvFeedback({
          type: 'success',
          text:
            nextMode === 'powershell'
              ? '已切换为 Pi 官方原生 PowerShell 工具'
              : '已恢复 Pi 默认 Bash 工具',
        });
      } else {
        setShellEnvFeedback({ type: 'error', text: res.error || '切换失败' });
      }
    } catch (err) {
      setShellEnvFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '切换失败',
      });
    } finally {
      setIsUpdatingShellEnv(false);
    }
  };

  // 弹窗打开时立即刷新一次提供商凭证与命令行环境状态
  useEffect(() => {
    if (isOpen) {
      void refreshProviderStatuses();
      void refreshShellEnvStatus();
    } else {
      setShortcutFeedback(null);
      setShellEnvFeedback(null);
    }
  }, [isOpen, refreshProviderStatuses, refreshShellEnvStatus]);

  // 首次打开弹窗时自动检测一次外壳与内核双轨更新状态
  useEffect(() => {
    if (!isOpen) {
      hasCheckedOnOpenRef.current = false;
      return;
    }
    if (!hasCheckedOnOpenRef.current) {
      hasCheckedOnOpenRef.current = true;
      void handleCheckShellUpdate();
      void handleCheckPiUpdate();
    }
  }, [isOpen, handleCheckShellUpdate, handleCheckPiUpdate]);

  // 展开卡片内联配置抽屉后，自动平滑滚动确保配置区域完整可见
  useEffect(() => {
    if (!isOpen || activeTab !== 'providers' || !expandedId) return;
    const rafId = window.requestAnimationFrame(() => {
      inlineDrawerRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [isOpen, activeTab, expandedId]);

  /** 切换某张提供商小卡片的展开 / 收起状态 */
  const toggleExpandCard = (item: ProviderCatalogItem) => {
    if (expandedId === item.id) {
      setExpandedId(null);
      setProviderFeedback(null);
      return;
    }
    setExpandedId(item.id);
    setApiKeyDraft('');
    setShowApiKey(false);
    setCustomModelDraft('');
    setCustomModelCtxDraft('');
    setLiveFilterQuery('');
    setShowAllActiveModels(false);
    setProviderFeedback(null);
    setLocalBaseUrl('http://127.0.0.1:11434/v1');
    const existingLocalModels = catalogPreviews[item.id]?.customModelIds;
    setLocalModelId(
      existingLocalModels && existingLocalModels.length > 0
        ? existingLocalModels.join(', ')
        : 'qwen2.5-coder:14b'
    );
  };

  /** 触发 OAuth 浏览器 / 设备码订阅登录（pi auth login <provider>） */
  const handleOAuthLogin = async (item: ProviderCatalogItem) => {
    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.loginProviderOAuth) {
        await bridge.loginProviderOAuth(item.id);
        setProviderFeedback({
          type: 'info',
          text: `已启动登录向导（pi auth login ${item.id}），完成授权后点击右上角「刷新状态」即可同步模型。`,
        });
      } else {
        setProviderFeedback({
          type: 'info',
          text: `桌面端将拉起 pi auth login ${item.id} 完成账号授权登录。`,
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '启动 OAuth 登录失败',
      });
    } finally {
      setBusyProviderAction(false);
    }
  };

  /** 保存 API Key */
  const handleSaveApiKey = async (item: ProviderCatalogItem) => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed) return;

    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.saveProviderApiKey) {
        const res = await bridge.saveProviderApiKey(item.id, trimmed);
        if (!res.success) {
          setProviderFeedback({
            type: 'error',
            text: res.error || '保存密钥失败，请检查数据目录权限',
          });
          return;
        }
        setApiKeyDraft('');
        await refreshProviderStatuses();
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text: res.message || '已保存密钥并自动拉取最新模型列表',
        });
      } else {
        setStatuses((prev) => ({
          ...prev,
          [item.id]: {
            providerId: item.id,
            configured: true,
            source: 'auth_json_key',
            maskedKey: maskPreviewKey(trimmed),
          },
        }));
        setApiKeyDraft('');
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text: '已保存密钥',
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存 API Key 失败',
      });
    } finally {
      setBusyProviderAction(false);
    }
  };

  /** 保存本地 Ollama / OpenAI 兼容端点 */
  const handleSaveLocalEndpoint = async (item: ProviderCatalogItem) => {
    const url = localBaseUrl.trim();
    const model = localModelId.trim();
    if (!url || !model) {
      setProviderFeedback({
        type: 'error',
        text: '请填写完整的本地 Base URL 与模型 ID',
      });
      return;
    }

    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.saveLocalProviderEndpoint) {
        const res = await bridge.saveLocalProviderEndpoint({
          providerId: item.id,
          baseUrl: url,
          modelId: model,
        });
        if (!res.success) {
          setProviderFeedback({
            type: 'error',
            text: res.error || '保存本地端点失败',
          });
          return;
        }
        await refreshProviderStatuses();
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text: `已保存本地端点（${model}）`,
        });
      } else {
        setStatuses((prev) => ({
          ...prev,
          [item.id]: {
            providerId: item.id,
            configured: true,
            source: 'local_models_json',
          },
        }));
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text: `已保存本地端点（${model}）`,
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存本地模型端点失败',
      });
    } finally {
      setBusyProviderAction(false);
    }
  };

  /** 解除当前提供商绑定 */
  const handleRemoveAuth = async (item: ProviderCatalogItem) => {
    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.removeProviderAuth) {
        const res = await bridge.removeProviderAuth(item.id);
        if (!res.success) {
          setProviderFeedback({
            type: 'error',
            text: res.error || '解除绑定失败',
          });
          return;
        }
        await refreshProviderStatuses();
        onProvidersChanged();
        setProviderFeedback({
          type: 'info',
          text: '已移除该提供商凭证',
        });
      } else {
        setStatuses((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        onProvidersChanged();
        setProviderFeedback({
          type: 'info',
          text: '已移除该提供商凭证',
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '解除绑定时发生异常',
      });
    } finally {
      setBusyProviderAction(false);
    }
  };

  /** 对单个提供商直连厂商官方 /models 接口（或本地 Ollama 端点）动态拉取最新模型 */
  const handleFetchLiveModels = async (item: ProviderCatalogItem) => {
    setIsFetchingLiveModels(true);
    setProviderFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.fetchProviderLiveModels) {
        const res = await bridge.fetchProviderLiveModels(item.id, {
          baseUrlOverride: item.authMode === 'local' ? localBaseUrl.trim() || undefined : undefined,
          autoSync: true,
        });
        setLiveFetchByProvider((prev) => ({ ...prev, [item.id]: res }));
        await refreshProviderStatuses();
        if (res.success) {
          onProvidersChanged();
          if (item.authMode === 'local' && res.models.length > 0) {
            setLocalModelId(res.models.map((m) => m.id).join(', '));
          }
          setProviderFeedback({
            type: 'success',
            text: res.message,
          });
        } else {
          setProviderFeedback({
            type: 'error',
            text: res.message || res.error || '拉取最新模型失败',
          });
        }
      } else {
        setProviderFeedback({
          type: 'info',
          text: '桌面客户端内将直连厂商官方 /models 接口实时拉取最新模型',
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '拉取最新模型失败',
      });
    } finally {
      setIsFetchingLiveModels(false);
    }
  };

  /** 向指定提供商的原生 models.json 添加或移除单个模型 ID */
  const handleUpdateCustomModel = async (
    item: ProviderCatalogItem,
    action: 'add' | 'remove',
    model: {
      id: string;
      name?: string;
      contextWindow?: number;
      maxTokens?: number;
      reasoning?: boolean;
      manualContextWindow?: boolean;
    }
  ) => {
    const cleanId = model.id.trim();
    if (!cleanId) return;
    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      const bridge = getShellBridge();
      if (bridge?.updateProviderCustomModels) {
        const res = await bridge.updateProviderCustomModels(item.id, action, {
          ...model,
          id: cleanId,
          baseUrl: item.authMode === 'local' ? localBaseUrl.trim() || undefined : undefined,
        });
        if (!res.success) {
          setProviderFeedback({
            type: 'error',
            text: res.error || (action === 'add' ? '添加模型失败' : '移除模型失败'),
          });
          return;
        }
        // 同步更新本地已探测列表里的 isNew / inCustomModelsJson 状态
        setLiveFetchByProvider((prev) => {
          const cur = prev[item.id];
          if (!cur) return prev;
          return {
            ...prev,
            [item.id]: {
              ...cur,
              models: cur.models.map((m) =>
                m.id === cleanId
                  ? {
                      ...m,
                      inCustomModelsJson: action === 'add',
                      isNew: action === 'add' ? false : !m.inBuiltinCatalog,
                    }
                  : m
              ),
            },
          };
        });
        if (action === 'add') {
          setCustomModelDraft('');
          setCustomModelCtxDraft('');
        }
        await refreshProviderStatuses();
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text:
            action === 'add'
              ? `已启用模型 ${model.name || cleanId}${model.manualContextWindow && model.contextWindow ? `（手动指定窗口 ${formatCompactCtx(model.contextWindow)}）` : ''}`
              : `已移除自定义模型 ${cleanId}`,
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '更新自定义模型失败',
      });
    } finally {
      setBusyProviderAction(false);
    }
  };

  /** 计算单个提供商卡片与抽屉应当展示的实时模型列表（融合 RPC 在线模型 + Pi 原生云端/内置目录 + models.json） */
  const getLiveModelsForProvider = useCallback(
    (providerId: string): { models: ProviderModelSummary[]; customIdSet: Set<string> } => {
      const preview = catalogPreviews[providerId];
      const customIdSet = new Set<string>(preview?.customModelIds || []);
      const rpcModels = availableModels.filter((m) => m.provider === providerId);

      if (rpcModels.length === 0) {
        return { models: preview?.models || [], customIdSet };
      }

      // 将 RPC 当前实际可用模型与 preview 元数据对齐，保持 preview 的最新版本排序
      const byId = new Map<string, ProviderModelSummary>();
      for (const m of preview?.models || []) {
        byId.set(m.id, m);
      }
      const rpcSet = new Set(rpcModels.map((m) => m.id));
      const ordered: ProviderModelSummary[] = [];
      for (const m of preview?.models || []) {
        if (rpcSet.has(m.id)) {
          ordered.push(m);
        }
      }
      for (const m of rpcModels) {
        if (!byId.has(m.id)) {
          ordered.push({
            id: m.id,
            name: m.name || m.id,
            contextWindow: m.contextWindow,
            maxTokens: m.maxTokens,
            reasoning: m.reasoning,
            source: customIdSet.has(m.id) ? 'custom' : 'cloud',
          });
        }
      }
      return { models: ordered, customIdSet };
    },
    [availableModels, catalogPreviews]
  );

  // 统计当前已就绪的提供商数量
  const configuredCount = useMemo(() => {
    return NATIVE_PROVIDERS.filter((p) => statuses[p.id]?.configured).length;
  }, [statuses]);

  // 根据搜索关键词与分类胶囊过滤提供商列表
  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return NATIVE_PROVIDERS.filter((item) => {
      const isConfigured = Boolean(statuses[item.id]?.configured);
      if (activeFilter === 'configured' && !isConfigured) return false;
      if (activeFilter === 'subscription' && item.category !== 'subscription') return false;
      if (activeFilter === 'api_key' && item.category !== 'api_key') return false;
      if (activeFilter === 'local' && item.category !== 'local') return false;

      if (!q) return true;
      const liveModels = getLiveModelsForProvider(item.id).models;
      const haystack = [
        item.id,
        item.name,
        item.badge,
        item.description,
        item.envVar || '',
        ...liveModels.flatMap((m) => [m.id, m.name]),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [searchQuery, activeFilter, statuses, getLiveModelsForProvider]);

  // 按三大类别干净分组（无口号副标题）
  const groupedProviders = useMemo(() => {
    const groups: Array<{
      key: string;
      title: string;
      items: ProviderCatalogItem[];
    }> = [
      {
        key: 'subscription',
        title: '订阅与会员计划',
        items: filteredProviders.filter((p) => p.category === 'subscription'),
      },
      {
        key: 'api_key',
        title: 'API Key 直连',
        items: filteredProviders.filter((p) => p.category === 'api_key'),
      },
      {
        key: 'local',
        title: '本地模型',
        items: filteredProviders.filter((p) => p.category === 'local'),
      },
    ];
    return groups.filter((g) => g.items.length > 0);
  }, [filteredProviders]);

  if (!isOpen) return null;

  /** 渲染某张被点击小卡片正下方的内联配置面板 */
  const renderInlineConfigDrawer = (item: ProviderCatalogItem, alignRightColumn: boolean) => {
    const st = statuses[item.id];
    const isConfigured = Boolean(st?.configured);
    const supportsOAuth = item.authMode === 'oauth' || item.authMode === 'both';
    const supportsApiKey = item.authMode === 'api_key' || item.authMode === 'both';
    const isLocal = item.authMode === 'local';

    return (
      <div
        ref={inlineDrawerRef}
        className="relative mt-2.5 scroll-mb-6 rounded-xl border border-zinc-200 bg-[#F8F9FA] p-4 shadow-[0_6px_20px_rgba(0,0,0,0.04)]"
      >
        {/* 指向对应左/右小卡片的顶部三角指示器 */}
        <div
          className={`hidden sm:block absolute -top-[6px] w-2.5 h-2.5 rotate-45 bg-[#F8F9FA] border-l border-t border-zinc-200 ${
            alignRightColumn ? 'left-[74%]' : 'left-[24%]'
          }`}
        />

        {/* 抽屉顶栏 */}
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-zinc-200/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <ProviderIcon providerId={item.id} className="w-6 h-6" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-zinc-900 truncate">
                  {item.name}
                </span>
                <code className="text-[10.5px] px-1.5 py-0.5 rounded bg-white border border-zinc-200 text-zinc-500">
                  {item.id}
                </code>
              </div>
              {item.docHint && (
                <p className="text-[11px] text-zinc-500 mt-0.5 leading-relaxed">{item.docHint}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isConfigured && (
              <button
                type="button"
                disabled={busyProviderAction}
                onClick={() => void handleRemoveAuth(item)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 cursor-pointer transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                解除绑定
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setExpandedId(null);
                setProviderFeedback(null);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer transition-colors"
            >
              收起
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 主体表单区 */}
        <div className="pt-3.5 space-y-3.5">
          {/* 1. OAuth 账号订阅登录入口 */}
          {supportsOAuth && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={busyProviderAction}
                onClick={() => void handleOAuthLogin(item)}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12.5px] font-medium shadow-2xs disabled:opacity-50 cursor-pointer transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>浏览器授权登录 (pi auth login)</span>
              </button>

              {isConfigured && st?.source === 'auth_json_oauth' && (
                <span className="text-[11.5px] text-emerald-700 font-medium inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  已授权就绪
                </span>
              )}
            </div>
          )}

          {/* 当既支持 OAuth 又支持 API Key 时的轻量分割线 */}
          {supportsOAuth && supportsApiKey && (
            <div className="flex items-center gap-2.5 py-0.5">
              <div className="h-px flex-1 bg-zinc-200" />
              <span className="text-[10.5px] text-zinc-400 font-medium">或使用 API Key</span>
              <div className="h-px flex-1 bg-zinc-200" />
            </div>
          )}

          {/* 2. API Key 输入与保存区 */}
          {supportsApiKey && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type={showApiKey ? 'text' : 'password'}
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && apiKeyDraft.trim()) {
                        void handleSaveApiKey(item);
                      }
                    }}
                    placeholder={
                      st?.maskedKey
                        ? `已配置 (${st.maskedKey})，输入新 Key 可覆盖…`
                        : item.envVar
                          ? `粘贴 API Key（或环境变量 ${item.envVar}）…`
                          : '粘贴 API Key…'
                    }
                    className="w-full h-9 pl-3 pr-9 rounded-lg bg-white border border-zinc-200 text-[12.5px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-900 transition-colors font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-zinc-400 hover:text-zinc-900 cursor-pointer"
                    title={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  >
                    {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!apiKeyDraft.trim() || busyProviderAction}
                  onClick={() => void handleSaveApiKey(item)}
                  className="h-9 px-4 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12.5px] font-medium shrink-0 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  保存
                </button>
              </div>
            </div>
          )}

          {/* 3. 本地端点配置区 */}
          {isLocal && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    Base URL
                  </label>
                  <input
                    type="text"
                    value={localBaseUrl}
                    onChange={(e) => setLocalBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434/v1"
                    className="w-full h-[34px] px-3 rounded-lg bg-white border border-zinc-200 text-[12px] text-zinc-900 font-mono focus:outline-none focus:border-zinc-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-600 mb-1">
                    模型 ID
                  </label>
                  <input
                    type="text"
                    value={localModelId}
                    onChange={(e) => setLocalModelId(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        void handleSaveLocalEndpoint(item);
                      }
                    }}
                    placeholder="qwen2.5-coder:14b"
                    className="w-full h-[34px] px-3 rounded-lg bg-white border border-zinc-200 text-[12px] text-zinc-900 font-mono focus:outline-none focus:border-zinc-900"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busyProviderAction || !localBaseUrl.trim() || !localModelId.trim()}
                  onClick={() => void handleSaveLocalEndpoint(item)}
                  className="h-[34px] px-4 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium shrink-0 disabled:opacity-40 cursor-pointer transition-colors"
                >
                  保存配置
                </button>
              </div>
            </div>
          )}

          {/* 4. 动态模型列表、实时接口拉取与自定义模型 ID 扩展（全厂商通用） */}
          {(isConfigured || isLocal) && (() => {
            const { models: providerModels, customIdSet } = getLiveModelsForProvider(item.id);
            const liveScan = liveFetchByProvider[item.id];
            const newlyDiscovered: LiveDiscoveredModel[] = (liveScan?.models || []).filter(
              (m) => m.isNew && !providerModels.some((pm) => pm.id === m.id)
            );
            const qNew = liveFilterQuery.trim().toLowerCase();
            const filteredNew = qNew
              ? newlyDiscovered.filter((m) =>
                  `${m.name} ${m.id}`.toLowerCase().includes(qNew)
                )
              : newlyDiscovered;
            const visibleActive = showAllActiveModels
              ? providerModels
              : providerModels.slice(0, 10);

            return (
              <div className="pt-3 border-t border-zinc-200/80 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-zinc-800">
                    <span>{isLocal ? '已发现 / 已配置模型' : '当前可用模型'}</span>
                    <span className="px-1.5 py-[0.5px] rounded-full bg-white border border-zinc-200 text-[10.5px] font-mono text-zinc-600">
                      {providerModels.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={isFetchingLiveModels || busyProviderAction}
                    onClick={() => void handleFetchLiveModels(item)}
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] font-medium text-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                    title={
                      isLocal
                        ? '直连本地端点 /v1/models 与 /api/tags 扫描已下载模型'
                        : '同步 Pi 云端最新目录并直连厂商官方 /models 接口拉取最新上线模型'
                    }
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${isFetchingLiveModels ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {isFetchingLiveModels
                        ? '正在拉取…'
                        : isLocal
                          ? '扫描本机模型'
                          : '拉取最新模型'}
                    </span>
                  </button>
                </div>

                {/* 当前已就绪的实时模型标签云 */}
                {providerModels.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {visibleActive.map((m) => {
                      const isCustom = customIdSet.has(m.id) || m.source === 'custom';
                      const isRecognizedCtx =
                        Boolean(m.contextWindow && m.contextWindow > 0) &&
                        m.contextWindowSource !== 'default_fallback';
                      const ctxLabel = isRecognizedCtx ? formatCompactCtx(m.contextWindow) : '';
                      const ctxSourceLabel = formatContextSourceLabel(
                        m.contextWindowSource,
                        m.source,
                        isCustom
                      );
                      return (
                        <span
                          key={m.id}
                          title={`${m.name} (${m.id}) · ${
                            ctxLabel
                              ? `${ctxLabel} 上下文（来源：${ctxSourceLabel}）`
                              : '未识别到上游窗口规格（按默认 128K 回退）'
                          }${isCustom ? ' · 来自原生 models.json' : ''}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-zinc-200/90 text-[11px] text-zinc-700 max-w-full"
                        >
                          <span className="truncate max-w-[180px]">{m.name || m.id}</span>
                          {ctxLabel ? (
                            <span
                              title={`上下文窗口：${ctxLabel} (${m.contextWindow?.toLocaleString()} tokens) · 来源：${ctxSourceLabel}`}
                              className="px-1.5 py-[0.5px] rounded bg-zinc-100 text-[9.5px] font-mono font-medium text-zinc-600 shrink-0"
                            >
                              {ctxLabel}
                            </span>
                          ) : (
                            <span
                              title="尚未从上游实时接口或公开规格库识别到明确窗口大小，按默认 128K 兜底"
                              className="px-1 py-[0.5px] rounded bg-zinc-50 text-[9.5px] text-zinc-400 shrink-0"
                            >
                              默认 128K
                            </span>
                          )}
                          {isCustom && (
                            <button
                              type="button"
                              disabled={busyProviderAction}
                              onClick={() => void handleUpdateCustomModel(item, 'remove', { id: m.id })}
                              className="ml-0.5 text-zinc-400 hover:text-red-600 cursor-pointer"
                              title="从原生 models.json 移除此模型"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </span>
                      );
                    })}
                    {providerModels.length > 10 && (
                      <button
                        type="button"
                        onClick={() => setShowAllActiveModels((v) => !v)}
                        className="px-2 py-0.5 rounded-md text-[11px] text-blue-600 hover:bg-blue-50 cursor-pointer transition-colors"
                      >
                        {showAllActiveModels
                          ? '收起'
                          : `展开全部 (${providerModels.length})`}
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="text-[11.5px] text-zinc-400">
                    {isLocal
                      ? '点击右侧「扫描本机模型」自动发现 Ollama / llama.cpp 已安装模型，或在上方手动填写。'
                      : '点击右侧「拉取最新模型」同步厂商当前可用模型。'}
                  </p>
                )}

                {/* 厂商官方 /models 接口新发现但尚未启用的模型（如 OpenAI / Google / Anthropic / OpenRouter 的最新或预览模型） */}
                {newlyDiscovered.length > 0 && (
                  <div className="rounded-lg bg-white border border-zinc-200/90 p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-medium text-zinc-700">
                        厂商接口新发现 ({newlyDiscovered.length}) · 点击即可启用
                      </span>
                      {newlyDiscovered.length > 8 && (
                        <input
                          type="text"
                          value={liveFilterQuery}
                          onChange={(e) => setLiveFilterQuery(e.target.value)}
                          placeholder="筛选新模型…"
                          className="h-6 w-36 px-2 rounded border border-zinc-200 text-[11px] text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
                        />
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                      {filteredNew.slice(0, 40).map((m) => {
                        const newCtxRecognized =
                          Boolean(m.contextWindow && m.contextWindow > 0) &&
                          m.contextWindowSource !== 'default_fallback';
                        const newCtxLabel = newCtxRecognized
                          ? formatCompactCtx(m.contextWindow)
                          : '';
                        const newCtxSource = formatContextSourceLabel(m.contextWindowSource);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={busyProviderAction}
                            onClick={() =>
                              void handleUpdateCustomModel(item, 'add', {
                                id: m.id,
                                name: m.name,
                                contextWindow: m.contextWindow,
                                maxTokens: m.maxTokens,
                                reasoning: m.reasoning,
                              })
                            }
                            title={`点击启用 ${m.id} · ${
                              newCtxLabel
                                ? `上下文 ${newCtxLabel}（来源：${newCtxSource}）`
                                : '默认 128K'
                            }`}
                            className="group/newm inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-50 hover:bg-zinc-900 hover:text-white border border-zinc-200 text-[11px] text-zinc-700 font-mono transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Plus className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[170px]">{m.name || m.id}</span>
                            {newCtxLabel ? (
                              <span
                                title={`上下文窗口：${newCtxLabel} · 来源：${newCtxSource}`}
                                className="px-1 py-[0.5px] rounded bg-zinc-200/70 group-hover/newm:bg-white/15 text-[9.5px] text-zinc-600 group-hover/newm:text-zinc-200 shrink-0"
                              >
                                {newCtxLabel}
                              </span>
                            ) : (
                              <span className="text-[9.5px] font-sans text-zinc-400 group-hover/newm:text-zinc-300 shrink-0">
                                默认 128K
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 手动添加任意自定义/内测模型 ID（写入原生 models.json，支持可选手动指定上下文窗口） */}
                {!isLocal && (() => {
                  const submitCustomModel = () => {
                    const cleanId = customModelDraft.trim();
                    if (!cleanId) return;
                    const rawCtx = customModelCtxDraft.trim();
                    let manualCtx: number | undefined;
                    if (rawCtx) {
                      const n = Number(rawCtx);
                      if (!Number.isFinite(n) || n < 1024 || n > 100_000_000) {
                        setProviderFeedback({
                          type: 'error',
                          text: '上下文窗口需以完整 Token 数为单位填写（范围 1024 ~ 100000000，例如 128K 请填 128000，1M 请填 1000000），留空则自动识别',
                        });
                        return;
                      }
                      manualCtx = Math.floor(n);
                    }
                    void handleUpdateCustomModel(item, 'add', {
                      id: cleanId,
                      ...(manualCtx
                        ? { contextWindow: manualCtx, manualContextWindow: true }
                        : {}),
                    });
                  };

                  return (
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 pt-0.5">
                      <input
                        type="text"
                        value={customModelDraft}
                        onChange={(e) => setCustomModelDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customModelDraft.trim()) {
                            submitCustomModel();
                          }
                        }}
                        placeholder="手动添加最新 / 内测模型 ID（如 deepseek-chat）…"
                        className="flex-1 min-w-[180px] h-8 px-2.5 rounded-lg bg-white border border-zinc-200 text-[11.5px] text-zinc-900 placeholder:text-zinc-400 font-mono focus:outline-none focus:border-zinc-900"
                      />
                      <input
                        type="number"
                        min={1024}
                        max={100000000}
                        step={1024}
                        value={customModelCtxDraft}
                        onChange={(e) => setCustomModelCtxDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customModelDraft.trim()) {
                            submitCustomModel();
                          }
                        }}
                        placeholder="上下文窗口（tokens，留空自动识别）"
                        title="可选：按完整 Token 数指定上下文窗口（范围 1024 ~ 100000000，如 128000 或 1000000），留空则通过上游 4 级识别链自动探测"
                        className="w-full sm:w-56 h-8 px-2.5 rounded-lg bg-white border border-zinc-200 text-[11.5px] text-zinc-900 placeholder:text-zinc-400 font-mono focus:outline-none focus:border-zinc-900"
                      />
                      <button
                        type="button"
                        disabled={!customModelDraft.trim() || busyProviderAction}
                        onClick={submitCustomModel}
                        className="h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-100 text-[11.5px] font-medium text-zinc-800 inline-flex items-center gap-1 shrink-0 disabled:opacity-40 cursor-pointer transition-colors"
                      >
                        <Plus className="w-3 h-3" />
                        <span>添加</span>
                      </button>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* 操作结果即时反馈提示条 */}
          {providerFeedback && (
            <div
              className={`flex items-start gap-2 px-3 py-2 rounded-lg text-[12px] leading-relaxed border ${
                providerFeedback.type === 'success'
                  ? 'bg-emerald-50/80 border-emerald-200 text-emerald-800'
                  : providerFeedback.type === 'error'
                    ? 'bg-red-50/80 border-red-200 text-red-700'
                    : 'bg-blue-50/80 border-blue-200 text-blue-700'
              }`}
            >
              {providerFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{providerFeedback.text}</span>
            </div>
          )}
        </div>
      </div>
    );
  };

  const agentDirPath =
    piUpdateStatus?.agentDir || runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent';
  const cwdPath = runtime.cwd || '';
  const currentPiVersion = normalizeVersion(
    piUpdateStatus?.currentVersion || runtime.piVersion,
    '1.9.1'
  );
  const currentShellVersion = normalizeVersion(shellStatus?.currentVersion, '0.2.0');
  const hasAnyUpdate = Boolean(shellStatus?.hasUpdate || piUpdateStatus?.hasUpdate);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/20 backdrop-blur-[2px]"
      onClick={onClose}
    >
      {/* 双栏桌面设置弹窗主体：纯净 Antigravity / macOS 设置质感 */}
      <div
        className="w-full max-w-[860px] h-[600px] max-h-[88vh] bg-white rounded-2xl border border-[#ECECEE] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.16)] flex overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ==================== 左栏极简导航（无底部调试灰框） ==================== */}
        <aside className="w-[192px] shrink-0 bg-[#F8F9FA] border-r border-[#ECECEE] flex flex-col p-3 select-none">
          <div className="px-2.5 pt-1.5 pb-3 flex items-center gap-2">
            <div className="w-5 h-5 rounded-md bg-[#18181B] text-white flex items-center justify-center font-mono text-[11px] font-bold">
              π
            </div>
            <span className="text-[13px] font-semibold text-[#18181B] tracking-tight">设置</span>
          </div>

          <nav className="space-y-1">
            {/* 菜单 1：模型与账号 */}
            <button
              type="button"
              onClick={() => setActiveTab('providers')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'providers'
                  ? 'bg-white text-[#18181B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#ECECEE]'
                  : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-[#18181B] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5" />
                <span>模型与账号</span>
              </span>
              {configuredCount > 0 && (
                <span className="px-1.5 py-[1px] rounded-full text-[10.5px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {configuredCount}
                </span>
              )}
            </button>

            {/* 磁盘存在 Antigravity 插件时显示：支持启用态与停用态一键切换（物理删除后彻底消失） */}
            {showAntigravityEntry && (
              <button
                type="button"
                onClick={() => setActiveTab('antigravity')}
                className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                  activeTab === 'antigravity'
                    ? 'bg-white text-[#18181B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#ECECEE]'
                    : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-[#18181B] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2">
                  <ProviderIcon providerId="antigravity" className="w-4 h-4 rounded-[4px]" />
                  <span>Antigravity</span>
                </span>
                {antigravityInstalled ? (
                  typeof antigravityHealthyCount === 'number' && antigravityHealthyCount > 0 && (
                    <span className="px-1.5 py-[1px] rounded-full text-[10.5px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {antigravityHealthyCount}
                    </span>
                  )
                ) : (
                  <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-zinc-100 text-zinc-500 border border-zinc-200">
                    已关闭
                  </span>
                )}
              </button>
            )}

            {/* 菜单 2：扩展与习惯（MCP / Skills / AGENTS.md） */}
            <button
              type="button"
              onClick={() => setActiveTab('extensions')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'extensions'
                  ? 'bg-white text-[#18181B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#ECECEE]'
                  : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-[#18181B] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <Puzzle className="w-3.5 h-3.5" />
                <span>扩展与习惯</span>
              </span>
            </button>

            {/* 菜单 3：软件更新（兼容 'updater'） */}
            <button
              type="button"
              onClick={() => setActiveTab('updater')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'updater'
                  ? 'bg-white text-[#18181B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#ECECEE]'
                  : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-[#18181B] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>软件更新</span>
              </span>
              {hasAnyUpdate && (
                <span className="w-2 h-2 rounded-full bg-blue-600" title="发现可用更新" />
              )}
            </button>

            {/* 菜单 3：常规（兼容 'about'） */}
            <button
              type="button"
              onClick={() => setActiveTab('about')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'about'
                  ? 'bg-white text-[#18181B] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#ECECEE]'
                  : 'text-zinc-600 hover:bg-zinc-200/50 hover:text-[#18181B] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>常规</span>
              </span>
            </button>
          </nav>
        </aside>

        {/* ==================== 右栏主内容区 ==================== */}
        <section className="flex-1 flex flex-col min-w-0 bg-white">
          {/* 右栏极简标题栏（无任何口号副标题） */}
          <header className="h-[52px] px-6 border-b border-[#ECECEE] flex items-center justify-between gap-4 shrink-0">
            <h2 className="text-[15px] font-semibold text-[#18181B]">
              {activeTab === 'providers' && '模型与账号'}
              {activeTab === 'antigravity' && 'Antigravity'}
              {activeTab === 'extensions' && '扩展与习惯'}
              {activeTab === 'updater' && '软件更新'}
              {activeTab === 'about' && '常规'}
            </h2>

            <div className="flex items-center gap-2 shrink-0">
              {activeTab === 'extensions' && (
                <button
                  type="button"
                  onClick={() => void refreshExtensionsState()}
                  disabled={isLoadingEnv}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 cursor-pointer transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoadingEnv ? 'animate-spin' : ''}`} />
                  <span>刷新</span>
                </button>
              )}
              {activeTab === 'providers' && (
                <button
                  type="button"
                  onClick={() => void handleRefreshAllModels()}
                  disabled={isLoadingStatuses || isRefreshingCatalog}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 cursor-pointer transition-colors disabled:opacity-60"
                  title="联网运行 pi update --models 刷新全部最新模型目录与凭证状态"
                >
                  <RefreshCw
                    className={`w-3 h-3 ${isLoadingStatuses || isRefreshingCatalog ? 'animate-spin' : ''}`}
                  />
                  <span>{isRefreshingCatalog ? '正在同步…' : '刷新模型'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer transition-colors"
                title="关闭 (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* ==================== Antigravity 可插拔可视化面板 ==================== */}
          {activeTab === 'antigravity' && showAntigravityEntry && (
            <AntigravityPanel
              onStateChange={handleAntigravityStateChange}
              onSelectModel={onSelectModel}
              onRefreshPiModels={onRefreshPiModels}
              onPluginToggled={onAntigravityToggled}
            />
          )}

          {/* ==================== 页签 1：模型与账号 ==================== */}
          {activeTab === 'providers' && (
            <>
              {/* 搜索框 + 快速分类胶囊 */}
              <div className="px-6 py-2.5 bg-[#FAFAFB] border-b border-[#ECECEE] flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="relative w-44 sm:w-48">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索模型或提供商…"
                    className="w-full h-8 pl-8 pr-6 rounded-lg bg-white border border-zinc-200 text-[12px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400 transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-zinc-400 hover:text-zinc-900 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1 flex-wrap">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      {
                        id: 'configured',
                        label: `已配置${configuredCount ? ` (${configuredCount})` : ''}`,
                      },
                      { id: 'subscription', label: '订阅' },
                      { id: 'api_key', label: 'API Key' },
                      { id: 'local', label: '本地' },
                    ] as Array<{ id: FilterPill; label: string }>
                  ).map((pill) => {
                    const active = activeFilter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        type="button"
                        onClick={() => setActiveFilter(pill.id)}
                        className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#18181B] text-white'
                            : 'bg-white text-zinc-600 border border-zinc-200 hover:bg-zinc-100 hover:text-zinc-900'
                        }`}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 18 家品牌 SVG 小卡片分组滚动列表 */}
              <div className="flex-1 overflow-y-auto px-6 pt-4 pb-6 space-y-5">
                {groupedProviders.length === 0 ? (
                  <div className="py-16 text-center space-y-2">
                    <p className="text-[13px] font-medium text-zinc-500">未找到匹配的模型提供商</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setActiveFilter('all');
                      }}
                      className="text-[12px] text-blue-600 hover:underline cursor-pointer"
                    >
                      重置筛选
                    </button>
                  </div>
                ) : (
                  groupedProviders.map((group) => {
                    const rows = chunkIntoPairs(group.items);
                    return (
                      <div key={group.key} className="space-y-2.5">
                        <h3 className="text-[12px] font-semibold text-zinc-500 tracking-tight">
                          {group.title}
                        </h3>

                        <div className="space-y-2.5">
                          {rows.map((row) => {
                            const activeInRow = row.find((it) => it.id === expandedId);
                            const activeIdx = activeInRow ? row.indexOf(activeInRow) : -1;

                            return (
                              <div key={row.map((r) => r.id).join('-')}>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  {row.map((item) => {
                                    const st = statuses[item.id];
                                    const isConfigured = Boolean(st?.configured);
                                    const isExpanded = expandedId === item.id;
                                    const sourceText = formatAuthSource(st);

                                    return (
                                      <div
                                        key={item.id}
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => toggleExpandCard(item)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            toggleExpandCard(item);
                                          }
                                        }}
                                        className={`group rounded-xl border p-3.5 text-left transition-all cursor-pointer select-none ${
                                          isExpanded
                                            ? 'border-[#18181B] bg-[#FAFAFB] shadow-[0_3px_12px_rgba(0,0,0,0.05)]'
                                            : 'border-[#ECECEE] bg-white hover:border-zinc-300 hover:shadow-[0_2px_8px_rgba(0,0,0,0.03)]'
                                        }`}
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="flex items-center gap-2.5 min-w-0">
                                            <ProviderIcon providerId={item.id} className="w-8 h-8" />
                                            <div className="min-w-0">
                                              <div className="text-[13px] font-semibold text-[#18181B] truncate leading-snug">
                                                {item.name}
                                              </div>
                                              <span className="inline-block mt-0.5 px-1.5 py-[1px] rounded text-[10px] font-medium bg-zinc-100 text-zinc-600">
                                                {formatAuthModeLabel(item)}
                                              </span>
                                            </div>
                                          </div>

                                          <div className="shrink-0 flex flex-col items-end">
                                            {isConfigured ? (
                                              <>
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                                  已就绪
                                                </span>
                                                {sourceText && (
                                                  <span className="text-[9.5px] text-zinc-400 font-mono mt-0.5 max-w-[110px] truncate">
                                                    {sourceText}
                                                  </span>
                                                )}
                                              </>
                                            ) : (
                                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium text-zinc-600 bg-zinc-50 border border-zinc-200/90 group-hover:border-zinc-300 group-hover:text-zinc-900 transition-colors">
                                                {item.authMode === 'oauth' ? '登录' : '配置'}
                                              </span>
                                            )}
                                          </div>
                                        </div>

                                        <p
                                          className="mt-2 text-[11.5px] text-zinc-500 truncate leading-relaxed"
                                          title={item.description}
                                        >
                                          {item.description}
                                        </p>

                                        <div className="mt-2.5 flex items-center justify-between gap-2">
                                          <div className="flex items-center gap-1 min-w-0 overflow-hidden">
                                            {(() => {
                                              const cardModels = getLiveModelsForProvider(item.id).models;
                                              if (cardModels.length === 0) {
                                                return (
                                                  <span className="px-1.5 py-0.5 rounded bg-zinc-50 border border-zinc-200/70 text-[10px] text-zinc-400 truncate">
                                                    {item.authMode === 'local'
                                                      ? '支持自动扫描本机模型'
                                                      : '配置后自动同步最新模型'}
                                                  </span>
                                                );
                                              }
                                              const extraCount = cardModels.length - 2;
                                              return (
                                                <>
                                                  {cardModels.slice(0, 2).map((m) => (
                                                    <span
                                                      key={m.id}
                                                      title={`${m.name} (${m.id})`}
                                                      className="px-1.5 py-0.5 rounded bg-zinc-50 border border-zinc-200/70 text-[10px] font-mono text-zinc-600 truncate max-w-[126px]"
                                                    >
                                                      {m.name || m.id}
                                                    </span>
                                                  ))}
                                                  {extraCount > 0 && (
                                                    <span className="px-1.5 py-0.5 rounded bg-zinc-100/80 text-[10px] font-mono text-zinc-500 shrink-0">
                                                      +{extraCount}
                                                    </span>
                                                  )}
                                                </>
                                              );
                                            })()}
                                          </div>
                                          <ChevronDown
                                            className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150 ${
                                              isExpanded
                                                ? 'rotate-180 text-zinc-900'
                                                : 'group-hover:text-zinc-900'
                                            }`}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>

                                {activeInRow && renderInlineConfigDrawer(activeInRow, activeIdx === 1)}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}

          {/* ==================== 页签 2：扩展与习惯（原生 MCP / Skills / AGENTS.md） ==================== */}
          {activeTab === 'extensions' && (
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {extFeedback && (
                <div
                  className={`px-3 py-2 rounded-lg text-[12px] flex items-center gap-2 ${
                    extFeedback.type === 'success'
                      ? 'bg-emerald-50 border border-emerald-200/80 text-emerald-800'
                      : 'bg-red-50 border border-red-200/80 text-red-700'
                  }`}
                >
                  {extFeedback.type === 'success' ? (
                    <Check className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{extFeedback.text}</span>
                </div>
              )}

              {/* 0. 可插拔扩展插件总开关（仅磁盘存在 Antigravity 插件时呈现） */}
              {showAntigravityEntry && (
                <div className="rounded-xl border border-[#ECECEE] bg-white px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ProviderIcon providerId="antigravity" className="w-6 h-6 rounded-md shrink-0" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium text-[#18181B]">
                          Antigravity 多账号插件
                        </span>
                        <span
                          className={`px-1.5 py-[1px] rounded-full text-[10px] font-medium border ${
                            antigravityInstalled
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-zinc-100 text-zinc-500 border-zinc-200'
                          }`}
                        >
                          {antigravityInstalled ? '已启用' : '已关闭'}
                        </span>
                      </div>
                      <p className="text-[11.5px] text-zinc-500 truncate">
                        关闭后立即卸载模型、停止 agy 后台进程并隐藏顶栏入口，保留账号配置随时可重新开启
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveTab('antigravity')}
                      className="h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] text-zinc-700 cursor-pointer"
                    >
                      管理
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={antigravityInstalled}
                      disabled={isTogglingAntigravityPlugin}
                      onClick={() => void handleQuickToggleAntigravity()}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                        antigravityInstalled ? 'bg-[#18181B]' : 'bg-zinc-200'
                      }`}
                      title={antigravityInstalled ? '关闭 Antigravity 插件' : '启用 Antigravity 插件'}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          antigravityInstalled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              )}

              {/* 1. MCP 工具服务管理（原生 mcp.json） */}
              <div className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Globe className="w-4 h-4 text-zinc-600" />
                    <span className="text-[13px] font-medium text-[#18181B]">
                      MCP 工具服务 ({envSnapshot?.mcpServers.length ?? 0})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleOpenFolder(agentDirPath)}
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] text-zinc-700 cursor-pointer"
                    title="打开 Pi 原生配置目录查看 mcp.json"
                  >
                    <FolderOpen className="w-3 h-3 text-zinc-500" />
                    <span>打开目录</span>
                  </button>
                </div>

                {!envSnapshot || envSnapshot.mcpServers.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[12px] text-zinc-400">
                    暂未配置 MCP 服务（可在 mcp.json 中添加）
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1F2F4]">
                    {envSnapshot.mcpServers.map((srv) => {
                      const isBusy = busyMcpName === srv.name;
                      const canEdit = srv.scope === 'global';
                      return (
                        <div
                          key={`${srv.scope}-${srv.name}`}
                          className="px-4 py-3 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                  srv.enabled ? 'bg-emerald-500' : 'bg-zinc-300'
                                }`}
                              />
                              <span className="text-[13px] font-medium font-mono text-zinc-900">
                                {srv.name}
                              </span>
                              <span className="px-1.5 py-0.2 rounded bg-zinc-100 text-[10px] text-zinc-500">
                                {srv.scope === 'global' ? '全局' : '项目'}
                              </span>
                            </div>
                            {srv.description && (
                              <div className="text-[11.5px] text-zinc-500 line-clamp-2">
                                {srv.description}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <select
                              aria-label={`${srv.name} 工具暴露模式`}
                              disabled={!canEdit || isBusy || !srv.enabled}
                              value={srv.exposure}
                              onChange={(e) =>
                                void handleUpdateMcp(srv.name, {
                                  exposure: e.target.value as PiMcpExposure,
                                })
                              }
                              className="h-7 px-2 rounded-lg bg-[#F8F9FA] border border-zinc-200 text-[11.5px] text-zinc-700 outline-none focus:border-zinc-400 disabled:opacity-50 cursor-pointer"
                              title="控制工具如何暴露给大模型：deferred 按需检索最省 Token，direct 直接声明触发最快"
                            >
                              <option value="deferred">deferred · 按需检索</option>
                              <option value="direct">direct · 直接声明</option>
                              <option value="codemode">codemode · 脚本连招</option>
                              <option value="hidden">hidden · 隐藏</option>
                            </select>

                            <button
                              type="button"
                              disabled={!canEdit || isBusy}
                              onClick={() =>
                                void handleUpdateMcp(srv.name, { enabled: !srv.enabled })
                              }
                              className={`h-7 px-2.5 rounded-lg text-[11.5px] font-medium border transition-colors cursor-pointer disabled:opacity-50 ${
                                srv.enabled
                                  ? 'bg-[#18181B] border-[#18181B] text-white hover:bg-zinc-800'
                                  : 'bg-white border-zinc-200 text-zinc-600 hover:bg-zinc-50'
                              }`}
                            >
                              {isBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : srv.enabled ? (
                                '已开启'
                              ) : (
                                '已停用'
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2. 已发现的原生 Skills */}
              <div className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-zinc-600" />
                    <span className="text-[13px] font-medium text-[#18181B]">
                      原生 Skills ({envSnapshot?.skills.length ?? 0})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleOpenFolder(`${agentDirPath}\\skills`)}
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] text-zinc-700 cursor-pointer"
                  >
                    <FolderOpen className="w-3 h-3 text-zinc-500" />
                    <span>打开 skills 目录</span>
                  </button>
                </div>

                {!envSnapshot || envSnapshot.skills.length === 0 ? (
                  <div className="px-4 py-5 text-center text-[12px] text-zinc-400">
                    暂未发现 SKILL.md 文件
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1F2F4]">
                    {envSnapshot.skills.map((sk) => (
                      <div key={sk.filePath} className="px-4 py-2.5 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <span className="text-[12.5px] font-mono font-medium text-zinc-900">
                            {sk.name}
                          </span>
                          <span className="px-1.5 py-0.2 rounded bg-zinc-100 text-[10px] text-zinc-500">
                            {sk.scope === 'global' ? '全局' : '项目'}
                          </span>
                        </div>
                        {sk.description && (
                          <div className="text-[11.5px] text-zinc-500">{sk.description}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 3. 全局工作习惯（原生 AGENTS.md） */}
              <div className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-zinc-600 shrink-0" />
                    <span className="text-[13px] font-medium text-[#18181B] truncate">
                      全局工作习惯 (AGENTS.md)
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleInsertBrowserHabitTemplate}
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#F8F9FA] border border-zinc-200 hover:bg-zinc-100 text-[11.5px] text-zinc-700 cursor-pointer transition-colors"
                    >
                      <Sparkles className="w-3 h-3 text-zinc-500" />
                      <span>填入前端浏览器验收习惯</span>
                    </button>

                    <button
                      type="button"
                      disabled={isSavingAgentsMd || agentsMdDraft === agentsMdOriginal}
                      onClick={() => void handleSaveAgentsMd()}
                      className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium disabled:opacity-40 cursor-pointer transition-colors"
                    >
                      {isSavingAgentsMd ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Save className="w-3 h-3" />
                      )}
                      <span>保存</span>
                    </button>
                  </div>
                </div>

                <div className="p-3.5">
                  <textarea
                    value={agentsMdDraft}
                    onChange={(e) => setAgentsMdDraft(e.target.value)}
                    rows={5}
                    placeholder="写下你希望 Pi 在所有项目中遵守的个人习惯（留空则不生效）…"
                    className="w-full rounded-lg border border-zinc-200/90 bg-[#FAFAFA] focus:bg-white focus:border-zinc-400 outline-none p-3 text-[12px] font-mono text-zinc-800 leading-relaxed resize-y"
                  />
                </div>
              </div>

              {/* 4. 原生指令模板库（PI_CODING_AGENT_DIR/prompts/*.md） */}
              <div className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Terminal className="w-4 h-4 text-zinc-600 shrink-0" />
                    <span className="text-[13px] font-medium text-[#18181B] truncate">
                      原生指令模板 (prompts/*.md)
                    </span>
                    <span className="text-[11px] font-mono text-zinc-400 shrink-0">
                      {promptTemplates.length}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {promptTemplates.length === 0 && !isPromptEditorOpen && (
                      <button
                        type="button"
                        onClick={() =>
                          handleStartNewPromptTemplate({
                            name: 'review',
                            content:
                              '请审查当前工作区最近的改动（可通过 git diff 查看），重点指出：\n1. 潜在 Bug、空值边界与并发风险\n2. 性能或安全隐患\n3. 给出简洁、可直接落地的修复建议',
                          })
                        }
                        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#F8F9FA] border border-zinc-200 hover:bg-zinc-100 text-[11.5px] text-zinc-700 cursor-pointer transition-colors"
                      >
                        <Sparkles className="w-3 h-3 text-zinc-500" />
                        <span>示例 /review</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleStartNewPromptTemplate()}
                      className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium cursor-pointer transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      <span>新建模板</span>
                    </button>
                  </div>
                </div>

                {isPromptEditorOpen && (
                  <div className="p-3.5 border-b border-[#F1F2F4] bg-[#FAFAFB] space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] font-mono text-zinc-400">/</span>
                      <input
                        type="text"
                        value={promptNameDraft}
                        onChange={(e) => setPromptNameDraft(e.target.value)}
                        placeholder="模板命令名（如 review、explain、refactor）"
                        className="flex-1 h-8 px-2.5 rounded-lg bg-white border border-zinc-200 focus:border-zinc-400 outline-none text-[12px] font-mono text-zinc-900"
                      />
                    </div>
                    <textarea
                      value={promptContentDraft}
                      onChange={(e) => setPromptContentDraft(e.target.value)}
                      rows={4}
                      placeholder="输入 Markdown 指令正文（支持使用 $@ 接收你在 /命令 后附带的补充说明）…"
                      className="w-full rounded-lg border border-zinc-200 bg-white focus:border-zinc-400 outline-none p-2.5 text-[12px] font-mono text-zinc-800 leading-relaxed resize-y"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIsPromptEditorOpen(false)}
                        className="h-7 px-2.5 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-[11.5px] text-zinc-600 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={isSavingPrompt}
                        onClick={() => void handleSavePromptTemplate()}
                        className="inline-flex items-center gap-1 h-7 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium disabled:opacity-40 cursor-pointer"
                      >
                        {isSavingPrompt ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Save className="w-3 h-3" />
                        )}
                        <span>保存模板</span>
                      </button>
                    </div>
                  </div>
                )}

                {promptTemplates.length === 0 ? (
                  <div className="px-4 py-4 text-[12px] text-zinc-400">
                    暂无自定义指令模板。新建保存为 <code className="font-mono text-zinc-600">prompts/名称.md</code> 后，可在对话输入框输入 <code className="font-mono text-zinc-600">/名称</code> 原生唤出。
                  </div>
                ) : (
                  <div className="divide-y divide-[#F4F4F6]">
                    {promptTemplates.map((tpl) => (
                      <div
                        key={tpl.fileName}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAFAFA] transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[12px] font-semibold text-zinc-900">
                              /{tpl.name}
                            </span>
                            <span className="text-[11px] font-mono text-zinc-400 truncate">
                              {tpl.fileName}
                            </span>
                          </div>
                          <div className="text-[11.5px] text-zinc-500 truncate mt-0.5">
                            {tpl.description}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleEditPromptTemplate(tpl)}
                            className="h-7 px-2 rounded-md border border-zinc-200 bg-white hover:bg-zinc-50 text-[11.5px] text-zinc-700 cursor-pointer"
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePromptTemplate(tpl)}
                            className="p-1.5 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                            title="移入回收站"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 5. 联网搜索服务（web_search 可选加速配置） */}
              {(() => {
                const sameProviderMaskedKey =
                  webSearchProviderDraft !== 'free'
                    ? webSearchStatus?.maskedKeys?.[webSearchProviderDraft] ||
                      (webSearchStatus?.provider === webSearchProviderDraft &&
                      webSearchStatus.maskedKey
                        ? webSearchStatus.maskedKey
                        : '')
                    : '';
                const canSavePaidProvider =
                  Boolean(webSearchKeyDraft.trim()) || Boolean(sameProviderMaskedKey);

                return (
                  <div className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
                    <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <Globe className="w-4 h-4 text-zinc-600 shrink-0" />
                        <span className="text-[13px] font-medium text-[#18181B] truncate">
                          联网搜索服务 (web_search)
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium shrink-0 ${
                            webSearchStatus?.provider && webSearchStatus.provider !== 'free'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-zinc-100 text-zinc-600'
                          }`}
                        >
                          {webSearchStatus?.provider === 'bocha'
                            ? '博查 Bocha'
                            : webSearchStatus?.provider === 'tavily'
                              ? 'Tavily'
                              : webSearchStatus?.provider === 'brave'
                                ? 'Brave Search'
                                : '免配置免费源'}
                        </span>
                        {webSearchStatus?.envSource && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 text-[10.5px] font-mono shrink-0">
                            环境变量: {webSearchStatus.envSource}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="p-3.5 space-y-3">
                      <div className="text-[11.5px] text-zinc-500 leading-relaxed">
                        <code className="font-mono text-zinc-700">web_fetch</code> 网页正文抓取永久免费免配；
                        <code className="font-mono text-zinc-700 ml-1">web_search</code> 默认走免配开放源，也可按需填一个免费额度的专业 AI 搜索 Key（国内推荐博查，海外编程推荐 Tavily）。
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { id: 'free' as const, label: '免配置免费源' },
                            { id: 'bocha' as const, label: '博查 Bocha（国内推荐）' },
                            { id: 'tavily' as const, label: 'Tavily（海外推荐）' },
                            { id: 'brave' as const, label: 'Brave Search' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setWebSearchProviderDraft(opt.id);
                              setExtFeedback(null);
                            }}
                            className={`h-7 px-2.5 rounded-lg border text-[11.5px] transition-colors cursor-pointer ${
                              webSearchProviderDraft === opt.id
                                ? 'bg-[#18181B] border-[#18181B] text-white font-medium'
                                : 'bg-white border-zinc-200 text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {webSearchProviderDraft !== 'free' ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="password"
                            value={webSearchKeyDraft}
                            onChange={(e) => setWebSearchKeyDraft(e.target.value)}
                            placeholder={
                              sameProviderMaskedKey
                                ? `已配置 ${sameProviderMaskedKey}（留空保持原密钥，或输入新 Key 替换）`
                                : `输入 ${webSearchProviderDraft.toUpperCase()} API Key…`
                            }
                            className="flex-1 h-8 px-2.5 rounded-lg bg-[#FAFAFA] focus:bg-white border border-zinc-200 focus:border-zinc-400 outline-none text-[12px] font-mono text-zinc-900"
                          />
                          <button
                            type="button"
                            disabled={isSavingWebSearch || !canSavePaidProvider}
                            onClick={() => void handleSaveWebSearchConfig(false)}
                            className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                          >
                            {isSavingWebSearch ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                            <span>保存</span>
                          </button>
                          {Boolean(sameProviderMaskedKey) && (
                            <button
                              type="button"
                              disabled={isSavingWebSearch}
                              onClick={() => void handleSaveWebSearchConfig(true)}
                              className="h-8 px-2.5 rounded-lg border border-zinc-200 bg-white hover:bg-rose-50 hover:text-rose-600 text-[11.5px] text-zinc-600 cursor-pointer shrink-0"
                            >
                              恢复免费
                            </button>
                          )}
                        </div>
                      ) : (
                        webSearchStatus?.provider &&
                        webSearchStatus.provider !== 'free' && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              disabled={isSavingWebSearch}
                              onClick={() => void handleSaveWebSearchConfig(false)}
                              className="h-7 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium cursor-pointer"
                            >
                              确认切回免配置免费源
                            </button>
                          </div>
                        )
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* 6. Pi 原生增强能力（Codemode 沙箱编排 / 自适应自动压缩 / 敏感路径防误写） */}
              <div
                data-native-enhancements-card="true"
                className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden"
              >
                <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-4 h-4 text-zinc-600 shrink-0" />
                    <span className="text-[13px] font-medium text-[#18181B] truncate">
                      Pi 原生增强能力
                    </span>
                  </div>
                  <span className="text-[11px] text-zinc-400 shrink-0">
                    原生钩子与设置直连 · 零提示词冗余
                  </span>
                </div>

                <div className="divide-y divide-[#F1F2F4]">
                  {/* 6.1 Codemode 沙箱编排 */}
                  <div className="px-4 py-3.5 flex items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[12.5px] font-medium text-[#18181B]">
                          Codemode 沙箱编排
                        </span>
                        <code className="px-1.5 py-0.5 rounded bg-zinc-100 text-[10.5px] font-mono text-zinc-600">
                          builtin:codemode
                        </code>
                      </div>
                      <div className="text-[11.5px] text-zinc-500 leading-relaxed">
                        允许模型在隔离沙箱中用单段代码串联多步工具调用，显著降低多轮往返延迟与上下文消耗（实时读写原生{' '}
                        <code className="font-mono text-zinc-700">settings.json</code>；空闲会话自动热重载，已有对话开启可{' '}
                        <code className="font-mono text-zinc-700">/reload</code> 或新对话生效，关闭需新对话生效）。
                      </div>
                      {codemodeHint && (
                        <div className="text-[11px] text-emerald-700 font-medium pt-0.5">
                          {codemodeHint}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      data-codemode-toggle="true"
                      aria-checked={codemodeStatus.enabled}
                      disabled={isTogglingCodemode}
                      onClick={() => void handleToggleCodemode()}
                      className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                        codemodeStatus.enabled ? 'bg-[#18181B]' : 'bg-zinc-200'
                      }`}
                      title={
                        codemodeStatus.enabled
                          ? '关闭 Codemode 沙箱编排'
                          : '开启 Codemode 沙箱编排'
                      }
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          codemodeStatus.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>
                  </div>

                  {/* 6.2 自适应上下文自动压缩 */}
                  <div className="px-4 py-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="text-[12.5px] font-medium text-[#18181B]">
                          自适应上下文自动压缩
                        </span>
                        <code className="px-1.5 py-0.5 rounded bg-zinc-100 text-[10.5px] font-mono text-zinc-600">
                          /autocompact
                        </code>
                      </div>
                      <span className="text-[11px] text-zinc-400 font-mono">
                        {autocompactCfg.mode === 'auto'
                          ? '当前：智能自适应'
                          : autocompactCfg.mode === 'percent'
                            ? `当前：${autocompactCfg.value ?? 75}%`
                            : autocompactCfg.mode === 'tokens'
                              ? `当前：${(autocompactCfg.value ?? 400000).toLocaleString()} tokens`
                              : '当前：已关闭'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'auto' as const, label: '智能自适应' },
                          { id: 'percent' as const, label: '按比例 %' },
                          { id: 'tokens' as const, label: '固定 Token' },
                          { id: 'off' as const, label: '关闭' },
                        ] as const
                      ).map((opt) => {
                        const active = autocompactModeDraft === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isSavingAutocompact}
                            onClick={() => {
                              setAutocompactModeDraft(opt.id);
                              if (opt.id === 'auto' || opt.id === 'off') {
                                void handleSaveAutocompact({ mode: opt.id });
                              } else if (opt.id === 'percent') {
                                const prevPercent =
                                  autocompactCfg.mode === 'percent' && autocompactCfg.value
                                    ? autocompactCfg.value
                                    : 75;
                                setAutocompactValueDraft(String(prevPercent));
                              } else if (opt.id === 'tokens') {
                                const prevTokens =
                                  autocompactCfg.mode === 'tokens' && autocompactCfg.value
                                    ? autocompactCfg.value
                                    : 400000;
                                setAutocompactValueDraft(String(prevTokens));
                              }
                            }}
                            className={`h-7 px-2.5 rounded-lg border text-[11.5px] transition-colors cursor-pointer disabled:opacity-50 ${
                              active
                                ? 'bg-[#18181B] border-[#18181B] text-white font-medium'
                                : 'bg-white border-zinc-200 text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}

                      {(autocompactModeDraft === 'percent' ||
                        autocompactModeDraft === 'tokens') && (
                        <div className="inline-flex items-center gap-1.5 ml-0.5">
                          <input
                            type="number"
                            min={autocompactModeDraft === 'percent' ? 20 : 16384}
                            max={autocompactModeDraft === 'percent' ? 95 : undefined}
                            step={autocompactModeDraft === 'percent' ? 5 : 16384}
                            value={autocompactValueDraft}
                            onChange={(e) => setAutocompactValueDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                void handleSaveAutocompact({
                                  mode: autocompactModeDraft,
                                  value: Number(autocompactValueDraft),
                                });
                              }
                            }}
                            placeholder={
                              autocompactModeDraft === 'percent' ? '20~95' : '如 400000'
                            }
                            className="w-28 h-7 px-2 rounded-lg bg-[#FAFAFA] focus:bg-white border border-zinc-200 focus:border-zinc-400 outline-none text-[11.5px] font-mono text-zinc-900"
                          />
                          <span className="text-[11px] text-zinc-500 font-mono">
                            {autocompactModeDraft === 'percent' ? '%' : 'tokens'}
                          </span>
                          <button
                            type="button"
                            disabled={isSavingAutocompact || !autocompactValueDraft.trim()}
                            onClick={() =>
                              void handleSaveAutocompact({
                                mode: autocompactModeDraft,
                                value: Number(autocompactValueDraft),
                              })
                            }
                            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium disabled:opacity-40 cursor-pointer transition-colors"
                          >
                            {isSavingAutocompact ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Save className="w-3 h-3" />
                            )}
                            <span>保存</span>
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="text-[11px] text-zinc-500 leading-relaxed">
                      实时读取模型上游真实窗口（如 1M 模型默认 400K、≤256K 按 75%），绝不写死 128K
                    </div>
                  </div>

                  {/* 6.3 敏感路径防误写 */}
                  <div className="px-4 py-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="text-[12.5px] font-medium text-[#18181B]">
                          敏感路径防误写
                        </span>
                        <code className="px-1.5 py-0.5 rounded bg-zinc-100 text-[10.5px] font-mono text-zinc-600">
                          protected-paths
                        </code>
                        <span className="text-[11px] font-mono text-zinc-400">
                          {protectedPathsCfg.paths.length} 条规则
                        </span>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={protectedPathsCfg.enabled}
                        disabled={isSavingProtectedPaths}
                        onClick={() =>
                          void handleSaveProtectedPaths(
                            { enabled: !protectedPathsCfg.enabled },
                            !protectedPathsCfg.enabled
                              ? '已开启敏感路径防误写拦截'
                              : '已暂停敏感路径防误写拦截'
                          )
                        }
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                          protectedPathsCfg.enabled ? 'bg-[#18181B]' : 'bg-zinc-200'
                        }`}
                        title={
                          protectedPathsCfg.enabled ? '关闭敏感路径保护' : '开启敏感路径保护'
                        }
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                            protectedPathsCfg.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {protectedPathsCfg.paths.length === 0 ? (
                        <span className="text-[11.5px] text-zinc-400">
                          暂无受保护路径规则，可在下方输入文件名、通配符或目录前缀添加
                        </span>
                      ) : (
                        protectedPathsCfg.paths.map((rule) => (
                          <span
                            key={rule}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono ${
                              protectedPathsCfg.enabled
                                ? 'bg-[#FAFAFB] border-zinc-200 text-zinc-700'
                                : 'bg-zinc-50 border-zinc-200/60 text-zinc-400'
                            }`}
                          >
                            <span className="truncate max-w-[240px]" title={rule}>
                              {rule}
                            </span>
                            <button
                              type="button"
                              disabled={isSavingProtectedPaths}
                              onClick={() =>
                                void handleSaveProtectedPaths(
                                  {
                                    paths: protectedPathsCfg.paths.filter((p) => p !== rule),
                                  },
                                  `已移除敏感路径规则：${rule}`
                                )
                              }
                              className="text-zinc-400 hover:text-rose-600 cursor-pointer disabled:opacity-40"
                              title={`移除保护规则 ${rule}`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newProtectedPathDraft}
                        onChange={(e) => setNewProtectedPathDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && newProtectedPathDraft.trim()) {
                            void handleAddProtectedPathRule();
                          }
                        }}
                        placeholder="添加保护路径或底稿目录（如 D:/docs/originals/ 或 *.pem）…"
                        className="flex-1 h-8 px-2.5 rounded-lg bg-[#FAFAFA] focus:bg-white border border-zinc-200 focus:border-zinc-400 outline-none text-[11.5px] font-mono text-zinc-900 placeholder:text-zinc-400"
                      />
                      <button
                        type="button"
                        disabled={isSavingProtectedPaths || !newProtectedPathDraft.trim()}
                        onClick={() => void handleAddProtectedPathRule()}
                        className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] font-medium text-zinc-800 disabled:opacity-40 cursor-pointer transition-colors shrink-0"
                      >
                        <Plus className="w-3 h-3" />
                        <span>添加</span>
                      </button>
                    </div>
                  </div>

                  {/* 6.4 底部精炼状态条说明 */}
                  <div className="px-4 py-2.5 bg-[#FAFAFB] text-[11px] text-zinc-500 leading-relaxed">
                    已托管官方原生命令：<code className="font-mono text-zinc-700">/handoff</code>
                    （提纯交接新会话）· <code className="font-mono text-zinc-700">/bookmark</code>
                    （分支书签）· <code className="font-mono text-zinc-700">/autocompact</code> ·{' '}
                    <code className="font-mono text-zinc-700">/protect</code>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ==================== 页签 2：软件更新（双轨更新中心） ==================== */}
          {activeTab === 'updater' && (
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              {/* ---------- 卡片 1：Pi Shell 客户端（外壳更新 · GitHub） ---------- */}
              <div className="rounded-xl border border-[#ECECEE] bg-white p-5 space-y-4">
                {/* 顶行：标题 + 当前版本 + 状态徽章 */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-[#18181B] text-white flex items-center justify-center font-mono text-base font-bold shrink-0">
                      π
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-[14px] font-semibold text-[#18181B]">
                          Pi Shell 客户端
                        </h3>
                        <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-800 font-mono text-[11.5px] font-medium">
                          v{currentShellVersion}
                        </span>
                        <span className="text-[11px] text-zinc-400">GitHub</span>
                      </div>
                    </div>
                  </div>

                  {/* 右侧状态徽章 */}
                  <div className="shrink-0">
                    {isCheckingShell ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-zinc-100 text-zinc-600">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        检查中…
                      </span>
                    ) : shellStatus?.hasUpdate ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                        {shellStatus.latestVersionOrCommit
                          ? `发现新版本 (${shellStatus.latestVersionOrCommit})`
                          : '发现可用更新'}
                      </span>
                    ) : shellStatus?.repoSlug ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        已是最新
                        {shellStatus.latestVersionOrCommit
                          ? ` (${shellStatus.latestVersionOrCommit})`
                          : ''}
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-zinc-100 text-zinc-500">
                        未绑定仓库
                      </span>
                    )}
                  </div>
                </div>

                {/* 中段：GitHub 仓库绑定行 */}
                <div className="flex items-center gap-2">
                  <div className="flex-1 flex items-center h-9 rounded-lg border border-zinc-200 bg-[#FAFAFB] focus-within:bg-white focus-within:border-zinc-400 overflow-hidden transition-colors">
                    <span className="pl-3 pr-1.5 text-[12px] font-mono text-zinc-400 select-none shrink-0">
                      github.com/
                    </span>
                    <input
                      type="text"
                      value={shellRepoDraft}
                      onChange={(e) => {
                        repoDraftEditedRef.current = true;
                        setShellRepoDraft(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void handleSaveShellRepo();
                        }
                      }}
                      placeholder="yourname/pi-shell"
                      className="flex-1 h-full pr-3 bg-transparent text-[12.5px] font-mono text-zinc-900 placeholder:text-zinc-400 focus:outline-none min-w-0"
                    />
                  </div>

                  <button
                    type="button"
                    disabled={isSavingShellRepo}
                    onClick={() => void handleSaveShellRepo()}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12.5px] font-medium text-zinc-800 shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    {isSavingShellRepo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>保存仓库</span>
                  </button>
                </div>

                {/* 底栏：操作按钮与日志折叠开关 */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isCheckingShell || isRunningShellUpdate}
                      onClick={() => void handleCheckShellUpdate()}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isCheckingShell ? 'animate-spin' : ''}`} />
                      <span>检查更新</span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningShellUpdate}
                      onClick={() => void handleRunShellUpdate()}
                      className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      {isRunningShellUpdate ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                      )}
                      <span>立即更新客户端</span>
                    </button>

                    {shellUpdateResult?.needRelaunch && (
                      <button
                        type="button"
                        onClick={() => void handleRelaunchApp()}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-medium shadow-2xs cursor-pointer transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>立即重启客户端生效</span>
                      </button>
                    )}
                  </div>

                  {(isRunningShellUpdate || shellUpdateResult?.output) && (
                    <button
                      type="button"
                      onClick={() => setShowShellOutput((v) => !v)}
                      className="inline-flex items-center gap-1 text-[12px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                      <span>{showShellOutput ? '收起日志' : '更新日志'}</span>
                    </button>
                  )}
                </div>

                {/* 外壳即时消息或状态提示 */}
                {shellFeedback && (
                  <div
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg text-[12px] border ${
                      shellFeedback.type === 'success'
                        ? 'bg-emerald-50/80 border-emerald-200 text-emerald-800'
                        : shellFeedback.type === 'error'
                          ? 'bg-red-50/80 border-red-200 text-red-700'
                          : 'bg-zinc-50 border-zinc-200 text-zinc-700'
                    }`}
                  >
                    {shellFeedback.type === 'success' ? (
                      <Check className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{shellFeedback.text}</span>
                  </div>
                )}

                {/* 可折叠外壳更新日志 */}
                {(isRunningShellUpdate || shellUpdateResult) && showShellOutput && (
                  <pre className="m-0 p-3 rounded-lg bg-[#14171C] text-zinc-200 font-mono text-[11.5px] leading-relaxed max-h-36 overflow-y-auto whitespace-pre-wrap">
                    {isRunningShellUpdate
                      ? '正在从 GitHub 拉取最新代码并构建客户端…'
                      : shellUpdateResult?.output || '已完成'}
                  </pre>
                )}
              </div>

              {/* ---------- 卡片 2：Pi Coding Agent（底层内核更新） ---------- */}
              <div className="rounded-xl border border-[#ECECEE] bg-white p-5 space-y-4">
                {/* 顶行：标题 + 当前内核版本 + 最新线上版本状态徽章 */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-zinc-100 border border-zinc-200/80 text-zinc-800 flex items-center justify-center shrink-0">
                      <Terminal className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-[14px] font-semibold text-[#18181B]">
                          Pi Coding Agent
                        </h3>
                        <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-800 font-mono text-[11.5px] font-medium">
                          {piUpdateStatus?.installed === false
                            ? '未安装'
                            : `v${currentPiVersion}`}
                        </span>
                        <span className="text-[11px] text-zinc-400">底层内核</span>
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 flex flex-col items-end gap-1">
                    {isCheckingPi ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-zinc-100 text-zinc-600">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        检查中…
                      </span>
                    ) : piUpdateStatus?.hasUpdate || piUpdateStatus?.installed === false ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                        {piUpdateStatus?.latestVersion
                          ? `发现新版本 v${piUpdateStatus.latestVersion}`
                          : '可安装最新内核'}
                      </span>
                    ) : piUpdateStatus?.latestVersion ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        已是最新 (v{piUpdateStatus.latestVersion})
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-zinc-100 text-zinc-600">
                        v{currentPiVersion}
                      </span>
                    )}
                    {piUpdateStatus?.error && (
                      <span className="text-[11px] text-amber-700">{piUpdateStatus.error}</span>
                    )}
                  </div>
                </div>

                {/* 底栏：检查更新 + 更新内核按钮 + 可折叠日志开关 */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isCheckingPi || isRunningPiUpdate}
                      onClick={() => void handleCheckPiUpdate()}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isCheckingPi ? 'animate-spin' : ''}`} />
                      <span>检查更新</span>
                    </button>

                    <button
                      type="button"
                      disabled={isRunningPiUpdate}
                      onClick={() => void handleRunPiUpdate()}
                      className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      {isRunningPiUpdate ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ArrowUpCircle className="w-3.5 h-3.5" />
                      )}
                      <span>更新内核 (pi update --all)</span>
                    </button>
                  </div>

                  {(isRunningPiUpdate || piUpdateResult) && (
                    <button
                      type="button"
                      onClick={() => setShowPiOutput((v) => !v)}
                      className="inline-flex items-center gap-1 text-[12px] text-zinc-500 hover:text-zinc-900 cursor-pointer"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                      <span>{showPiOutput ? '收起日志' : '更新日志'}</span>
                    </button>
                  )}
                </div>

                {/* 可折叠内核更新日志框 */}
                {(isRunningPiUpdate || piUpdateResult) && showPiOutput && (
                  <pre className="m-0 p-3 rounded-lg bg-[#14171C] text-zinc-200 font-mono text-[11.5px] leading-relaxed max-h-36 overflow-y-auto whitespace-pre-wrap">
                    {isRunningPiUpdate
                      ? '正在执行 pi update --all…'
                      : piUpdateResult?.output || '已完成'}
                  </pre>
                )}
              </div>
            </div>
          )}

          {/* ==================== 页签 3：常规（会话偏好 + 桌面环境 + 工作区列表） ==================== */}
          {activeTab === 'about' && (
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              {/* 卡片 0：会话偏好（对标 DSH 通用设置 · 直写 Pi 原生 settings.json） */}
              <div className="space-y-2">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[12px] font-medium text-zinc-500">会话偏好</span>
                  {prefsFeedback && (
                    <span className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                      <Check className="w-3 h-3" />
                      {prefsFeedback}
                    </span>
                  )}
                </div>

                <div
                  data-session-prefs-card="true"
                  className="rounded-xl border border-[#ECECEE] divide-y divide-[#F1F2F4] bg-white"
                >
                  {/* 1. 新会话默认模型 */}
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[13px] font-medium text-[#18181B]">新会话默认模型</div>
                      <div className="text-[12px] text-zinc-500">
                        写入 Pi 原生 settings.json（defaultProvider / defaultModel）
                      </div>
                    </div>
                    <select
                      data-pref-default-model="true"
                      value={
                        sessionPrefs.defaultProvider && sessionPrefs.defaultModel
                          ? `${sessionPrefs.defaultProvider}::${sessionPrefs.defaultModel}`
                          : ''
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (!raw) {
                          void handleUpdateSessionPrefs({ defaultProvider: '', defaultModel: '' });
                        } else {
                          const [provider, ...rest] = raw.split('::');
                          void handleUpdateSessionPrefs({
                            defaultProvider: provider,
                            defaultModel: rest.join('::'),
                          });
                        }
                      }}
                      className="h-8 max-w-[210px] px-2.5 rounded-lg bg-[#F8F9FA] border border-zinc-200 hover:border-zinc-300 text-[12px] text-zinc-800 focus:outline-none focus:border-zinc-900 cursor-pointer shrink-0"
                    >
                      <option value="">跟随上次使用</option>
                      {availableModels.map((m) => (
                        <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                          {m.name || m.id} ({m.provider})
                        </option>
                      ))}
                      {sessionPrefs.defaultProvider &&
                        sessionPrefs.defaultModel &&
                        !availableModels.some(
                          (m) =>
                            m.provider === sessionPrefs.defaultProvider &&
                            m.id === sessionPrefs.defaultModel
                        ) && (
                          <option value={`${sessionPrefs.defaultProvider}::${sessionPrefs.defaultModel}`}>
                            {sessionPrefs.defaultModel} ({sessionPrefs.defaultProvider})
                          </option>
                        )}
                    </select>
                  </div>

                  {/* 2. 新会话默认思考推理强度 */}
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[13px] font-medium text-[#18181B]">新会话默认思考强度</div>
                      <div className="text-[12px] text-zinc-500">
                        写入原生 defaultThinkingLevel（超出模型档位时自动安全对齐）
                      </div>
                    </div>
                    <select
                      data-pref-default-thinking="true"
                      value={sessionPrefs.defaultThinkingLevel}
                      onChange={(e) =>
                        void handleUpdateSessionPrefs({
                          defaultThinkingLevel: e.target
                            .value as SessionPreferences['defaultThinkingLevel'],
                        })
                      }
                      className="h-8 px-2.5 rounded-lg bg-[#F8F9FA] border border-zinc-200 hover:border-zinc-300 text-[12px] text-zinc-800 focus:outline-none focus:border-zinc-900 cursor-pointer shrink-0"
                    >
                      <option value="off">关闭 (Off)</option>
                      <option value="minimal">极低 (Minimal)</option>
                      <option value="low">低 (Low)</option>
                      <option value="medium">中 (Medium)</option>
                      <option value="high">高 (High)</option>
                      <option value="xhigh">超高 (XHigh)</option>
                      <option value="max">满血 (Max)</option>
                    </select>
                  </div>

                  {/* 3. 新会话默认安全权限 */}
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[13px] font-medium text-[#18181B]">会话默认权限</div>
                      <div className="text-[12px] text-zinc-500">
                        选择新会话启动时的默认执行权限与审批策略
                      </div>
                    </div>
                    <select
                      data-pref-default-safety="true"
                      value={sessionPrefs.defaultSafetyMode}
                      onChange={(e) =>
                        void handleUpdateSessionPrefs({
                          defaultSafetyMode: e.target.value as DefaultSafetyMode,
                        })
                      }
                      className="h-8 px-2.5 rounded-lg bg-[#F8F9FA] border border-zinc-200 hover:border-zinc-300 text-[12px] text-zinc-800 focus:outline-none focus:border-zinc-900 cursor-pointer shrink-0"
                    >
                      <option value="auto">全自动（完全权限）</option>
                      <option value="guard">安全护栏（高危拦截确认）</option>
                      <option value="plan">只读规划（审批方案后执行）</option>
                    </select>
                  </div>

                  {/* 4. 思考与步骤展示习惯 */}
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[13px] font-medium text-[#18181B]">思考与步骤展示</div>
                      <div className="text-[12px] text-zinc-500">
                        控制对话流中思考过程的展开与自动收起时机（0 模型干扰）
                      </div>
                    </div>
                    <select
                      data-pref-thinking-display="true"
                      value={sessionPrefs.thinkingDisplayMode}
                      onChange={(e) =>
                        void handleUpdateSessionPrefs({
                          thinkingDisplayMode: e.target.value as ThinkingDisplayMode,
                        })
                      }
                      className="h-8 px-2.5 rounded-lg bg-[#F8F9FA] border border-zinc-200 hover:border-zinc-300 text-[12px] text-zinc-800 focus:outline-none focus:border-zinc-900 cursor-pointer shrink-0"
                    >
                      <option value="collapsed">简洁（默认折叠）</option>
                      <option value="expand-during-stream">过程展开，答完收起</option>
                      <option value="expanded">保持展开（可控滚框）</option>
                    </select>
                  </div>

                  {/* 5. 右侧「能力」栏默认展开状态 */}
                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[13px] font-medium text-[#18181B]">右侧「能力」栏默认显示</div>
                      <div className="text-[12px] text-zinc-500">
                        启动客户端时默认展开为三栏工作台或保持两栏极简态
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={sessionPrefs.rightCapabilitiesDefaultOpen}
                      onClick={() =>
                        void handleUpdateSessionPrefs({
                          rightCapabilitiesDefaultOpen: !sessionPrefs.rightCapabilitiesDefaultOpen,
                        })
                      }
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                        sessionPrefs.rightCapabilitiesDefaultOpen ? 'bg-[#18181B]' : 'bg-zinc-200'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          sessionPrefs.rightCapabilitiesDefaultOpen
                            ? 'translate-x-[18px]'
                            : 'translate-x-[3px]'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[#ECECEE] divide-y divide-[#F1F2F4] bg-white">
                {/* 1. 桌面快捷方式 */}
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#18181B]">桌面快捷方式</div>
                    {shortcutFeedback && (
                      <div
                        className={`mt-1 inline-flex items-center gap-1 text-[11.5px] ${
                          shortcutFeedback.type === 'success' ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {shortcutFeedback.type === 'success' ? (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{shortcutFeedback.text}</span>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={isCreatingShortcut}
                    onClick={() => void handleCreateDesktopShortcut()}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    {isCreatingShortcut ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Monitor className="w-3.5 h-3.5 text-zinc-500" />
                    )}
                    <span>在桌面生成图标</span>
                  </button>
                </div>

                {/* 2. Pi 数据存储位置 */}
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[13px] font-medium text-[#18181B]">Pi 数据存储位置</div>
                    <div
                      className="text-[12px] font-mono text-zinc-500 truncate"
                      title={agentDirPath}
                    >
                      {agentDirPath}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleOpenFolder(agentDirPath)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 shrink-0 cursor-pointer transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-zinc-500" />
                    <span>打开文件夹</span>
                  </button>
                </div>

                {/* 3. 当前工作区位置（右侧为可选下拉操作框：打开文件夹 / 更换工作区） */}
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[13px] font-medium text-[#18181B]">当前工作区位置</div>
                    <div className="text-[12px] font-mono text-zinc-500 truncate" title={cwdPath || '未选择工作区'}>
                      {cwdPath || '未选择工作区'}
                    </div>
                  </div>

                  {/* 可选操作框：打开文件夹 / 更换工作区 */}
                  <div ref={workspaceActionRef} className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => setIsWorkspaceActionOpen((v) => !v)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 cursor-pointer transition-colors"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-zinc-500" />
                      <span>操作</span>
                      <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                    </button>

                    {isWorkspaceActionOpen && (
                      <div className="pi-popover-enter absolute right-0 top-full mt-1.5 w-36 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-30">
                        <button
                          type="button"
                          onClick={() => {
                            setIsWorkspaceActionOpen(false);
                            void handleOpenFolder(cwdPath);
                          }}
                          className="w-full px-3 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 flex items-center gap-2 cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5 text-zinc-400" />
                          <span>打开文件夹</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsWorkspaceActionOpen(false);
                            onAddWorkspace();
                          }}
                          className="w-full px-3 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 flex items-center gap-2 cursor-pointer"
                        >
                          <FolderPlus className="w-3.5 h-3.5 text-zinc-400" />
                          <span>更换工作区</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                {/* 3.5 命令行环境（自动探测 Git Bash / 原生 PowerShell，读写官方 settings.json） */}
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-[#18181B]">命令行环境</span>
                      {shellEnvStatus && (
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] text-zinc-500">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              shellEnvStatus.mode === 'powershell'
                                ? 'bg-blue-500'
                                : shellEnvStatus.bashReady
                                  ? 'bg-emerald-500'
                                  : 'bg-amber-400'
                            }`}
                          />
                          <span>
                            {shellEnvStatus.mode === 'powershell'
                              ? 'Pi 原生 PowerShell'
                              : shellEnvStatus.bashReady
                                ? 'Git Bash 已就绪'
                                : '未检测到 bash.exe'}
                          </span>
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[12px] font-mono text-zinc-500 truncate"
                      title={
                        shellEnvStatus?.resolvedBashPath ||
                        shellEnvStatus?.settingsJsonPath ||
                        ''
                      }
                    >
                      {shellEnvStatus?.mode === 'powershell'
                        ? '使用 Pi 官方 defaultTools: ["-bash", "+powershell"]'
                        : shellEnvStatus?.resolvedBashPath
                          ? shellEnvStatus.resolvedBashPath
                          : shellEnvStatus?.minGitOnlyDetected
                            ? '仅检测到精简版 MinGit（缺少 bash.exe），请选择完整 Git Bash 或切至 PowerShell'
                            : '请指定本地 Git Bash (bash.exe) 或切换为 Pi 原生 PowerShell'}
                    </div>
                    {shellEnvFeedback && (
                      <div
                        className={`pt-0.5 inline-flex items-center gap-1 text-[11.5px] ${
                          shellEnvFeedback.type === 'success' ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {shellEnvFeedback.type === 'success' ? (
                          <Check className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>{shellEnvFeedback.text}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isUpdatingShellEnv}
                      onClick={() => void handlePickBashExecutable()}
                      className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 disabled:opacity-50 cursor-pointer transition-colors"
                      title="指定本机 Git Bash (bash.exe)，写入 Pi 原生 settings.json 的 shellPath"
                    >
                      <Terminal className="w-3.5 h-3.5 text-zinc-500" />
                      <span>选择 bash.exe</span>
                    </button>
                    <button
                      type="button"
                      disabled={isUpdatingShellEnv}
                      onClick={() =>
                        void handleToggleShellToolMode(
                          shellEnvStatus?.mode === 'powershell' ? 'bash' : 'powershell'
                        )
                      }
                      className="inline-flex items-center h-8 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] text-zinc-600 hover:text-zinc-900 disabled:opacity-50 cursor-pointer transition-colors"
                      title="使用 Pi 官方 defaultTools 配置切换 Bash / PowerShell"
                    >
                      {shellEnvStatus?.mode === 'powershell' ? '切回 Bash' : '切至 PowerShell'}
                    </button>
                  </div>
                </div>

                {/* 3.5 对话阅读字号与行高舒适度 */}
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[13px] font-medium text-[#18181B]">对话阅读排版</div>
                    <div className="text-[12px] text-zinc-500">
                      {PROSE_DENSITY_PRESETS[proseDensity].hint}
                    </div>
                  </div>
                  <div className="inline-flex items-center rounded-lg bg-[#F1F2F4] p-0.5 shrink-0">
                    {(['compact', 'comfortable', 'spacious'] as const).map((mode) => {
                      const active = proseDensity === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setProseDensity(mode);
                            applyProseDensity(mode);
                          }}
                          className={`px-2.5 py-1 rounded-md text-[11.5px] transition-all cursor-pointer ${
                            active
                              ? 'bg-white text-[#18181B] font-medium shadow-2xs'
                              : 'text-zinc-500 hover:text-zinc-900'
                          }`}
                        >
                          {PROSE_DENSITY_PRESETS[mode].label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3.6 任务完成桌面提醒开关 */}
                <div className="px-4 py-3.5 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[13px] font-medium text-[#18181B]">任务完成桌面提醒</div>
                    <div className="text-[12px] text-zinc-500">
                      后台并发任务完成、长任务在窗口未聚焦时结束或等待确认时发送系统通知
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={desktopNotifyEnabled}
                    onClick={() => void handleToggleDesktopNotify()}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      desktopNotifyEnabled ? 'bg-[#18181B]' : 'bg-zinc-200'
                    }`}
                    title={desktopNotifyEnabled ? '关闭桌面提醒' : '开启桌面提醒'}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                        desktopNotifyEnabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                      }`}
                    />
                  </button>
                </div>
              </div>
              <div className="mt-4 rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-[#F1F2F4] flex items-center justify-between gap-3">
                  <div className="text-[13px] font-medium text-[#18181B]">
                    工作区列表 ({workspaces.length})
                  </div>
                  <button
                    type="button"
                    onClick={onAddWorkspace}
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[11.5px] font-medium cursor-pointer transition-colors"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>添加工作区</span>
                  </button>
                </div>

                <div className="divide-y divide-[#F1F2F4]">
                  {workspaces.map((dir) => {
                    const isCurrent = dir.toLowerCase() === cwdPath.toLowerCase();
                    return (
                      <div
                        key={dir}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAFAFA] transition-colors"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isCurrent ? 'bg-emerald-500' : 'bg-zinc-300'
                            }`}
                          />
                          <span
                            className={`text-[12px] font-mono truncate ${
                              isCurrent ? 'text-zinc-900 font-medium' : 'text-zinc-600'
                            }`}
                            title={dir}
                          >
                            {dir}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isCurrent ? (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-medium">
                              当前
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectWorkspace(dir)}
                              className="h-7 px-2.5 rounded-md bg-white border border-zinc-200 hover:bg-zinc-50 text-[11.5px] text-zinc-700 cursor-pointer"
                            >
                              切换
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleOpenFolder(dir)}
                            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 cursor-pointer"
                            title="在资源管理器中打开"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                          </button>

                          {!isCurrent && (
                            <button
                              type="button"
                              onClick={() => onRemoveWorkspace(dir)}
                              className="p-1.5 rounded-md text-zinc-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                              title="从列表中移除（不会删除电脑上的文件夹）"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
