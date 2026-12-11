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
import type {
  BridgeRuntimeInfo,
  PiEnvironmentSnapshot,
  PiMcpExposure,
  PiShellApi,
  PiUpdateRunResult,
  PiUpdateStatus,
  ProviderAuthStatus,
  ProviderCatalogItem,
  ShellUpdateRunResult,
  ShellUpdateStatus,
} from '../types/pi';
import { ProviderIcon } from './ProviderIcons';

/** 设置弹窗对外暴露的标准 Props 签名 */
export interface SettingsModalProps {
  /** 是否打开设置弹窗 */
  isOpen: boolean;
  /** 默认激活的标签页：模型与账号 | 扩展与习惯 | 软件更新 | 常规 */
  initialTab?: 'providers' | 'extensions' | 'updater' | 'about';
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 当前后台 RPC 桥接运行信息 */
  runtime: BridgeRuntimeInfo;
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
}

type SettingsTab = 'providers' | 'extensions' | 'updater' | 'about';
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

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  initialTab = 'providers',
  onClose,
  runtime,
  workspaces,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onProvidersChanged,
}) => {
  // 当前左侧选中的导航页签
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  // -------------------- 页签 1：模型与账号状态 --------------------
  const [statuses, setStatuses] = useState<Record<string, ProviderAuthStatus>>({});
  const [isLoadingStatuses, setIsLoadingStatuses] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterPill>('all');

  // 当前展开内联配置抽屉的提供商 ID 与表单草稿
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [localBaseUrl, setLocalBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [localModelId, setLocalModelId] = useState('qwen2.5-coder:14b');
  const [busyProviderAction, setBusyProviderAction] = useState(false);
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
  const [isWorkspaceActionOpen, setIsWorkspaceActionOpen] = useState(false);
  const workspaceActionRef = useRef<HTMLDivElement | null>(null);

  // -------------------- 页签 2：扩展与习惯（MCP / Skills / AGENTS.md） --------------------
  const [envSnapshot, setEnvSnapshot] = useState<PiEnvironmentSnapshot | null>(null);
  const [isLoadingEnv, setIsLoadingEnv] = useState(false);
  const [busyMcpName, setBusyMcpName] = useState<string | null>(null);
  const [agentsMdDraft, setAgentsMdDraft] = useState('');
  const [agentsMdOriginal, setAgentsMdOriginal] = useState('');
  const [isSavingAgentsMd, setIsSavingAgentsMd] = useState(false);
  const [extFeedback, setExtFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // 记录本次打开弹窗周期内是否已完成首次双轨版本检查
  const hasCheckedOnOpenRef = useRef(false);
  // 指向当前展开的内联配置面板 DOM，便于自动平滑滚动进可视区
  const inlineDrawerRef = useRef<HTMLDivElement | null>(null);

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

  // 每次打开弹窗或外部指定 initialTab 变化时，自动切到目标页签
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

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
          cwd: runtime.cwd || 'D:\\aiwork',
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

  /** 读取本机模型提供商的最新凭证就绪状态 */
  const refreshProviderStatuses = useCallback(async () => {
    const bridge = getShellBridge();
    if (!bridge?.getProviderStatuses) return;
    setIsLoadingStatuses(true);
    try {
      const next = await bridge.getProviderStatuses();
      setStatuses(next || {});
    } catch {
      // 保持静默容错，避免打断设置面板交互
    } finally {
      setIsLoadingStatuses(false);
    }
  }, []);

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
          currentVersion: '0.2.0',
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
          const ver = normalizeVersion(shellStatus?.currentVersion, '0.2.0');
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

  // 弹窗打开时立即刷新一次提供商凭证状态
  useEffect(() => {
    if (isOpen) {
      void refreshProviderStatuses();
    } else {
      setShortcutFeedback(null);
    }
  }, [isOpen, refreshProviderStatuses]);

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
    setProviderFeedback(null);
    setLocalBaseUrl('http://127.0.0.1:11434/v1');
    setLocalModelId(item.featuredModels?.[0] || 'qwen2.5-coder:14b');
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
          text: '已保存密钥并同步模型列表',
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
      const haystack = [
        item.id,
        item.name,
        item.badge,
        item.description,
        item.envVar || '',
        ...(item.featuredModels || []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [searchQuery, activeFilter, statuses]);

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
  const cwdPath = runtime.cwd || 'D:\\aiwork';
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
                  onClick={() => {
                    void refreshProviderStatuses();
                    onProvidersChanged();
                  }}
                  disabled={isLoadingStatuses}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] font-medium text-zinc-800 cursor-pointer transition-colors"
                  title="刷新凭证状态"
                >
                  <RefreshCw className={`w-3 h-3 ${isLoadingStatuses ? 'animate-spin' : ''}`} />
                  <span>刷新状态</span>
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
                                            {(item.featuredModels || []).slice(0, 2).map((m) => (
                                              <span
                                                key={m}
                                                className="px-1.5 py-0.5 rounded bg-zinc-50 border border-zinc-200/70 text-[10px] font-mono text-zinc-600 truncate max-w-[122px]"
                                              >
                                                {m}
                                              </span>
                                            ))}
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

          {/* ==================== 页签 3：常规（仅 3 项纯粹设置，零冗余解释） ==================== */}
          {activeTab === 'about' && (
            <div className="flex-1 overflow-y-auto px-6 py-5">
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
                    <div className="text-[12px] font-mono text-zinc-500 truncate" title={cwdPath}>
                      {cwdPath}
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
              </div>

              {/* 4. 多工作区管理列表（支持添加、一键切换、打开与移出收藏） */}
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
