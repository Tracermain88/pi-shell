/**
 * ============================================================
 * 【模块说明】Pi Shell 极简高审美桌面设置中心（SettingsModal）
 * 【设计美学】
 *   致敬 Linear / Raycast / Notion / Cursor Settings 的克制桌面视觉语言：
 *   - 经典左右双栏架构（左栏 200px 浅石色 #F7F7F5 导航，右栏纯净白底内容区）
 *   - 细腻 1px 边框（#E6E6E3）、呼吸感留白、圆角小卡片网格与平滑内联配置抽屉
 *   - 100% 纯原生零侵入：直接读写 Pi 官方 auth.json 与 models.json，绝不自建私有配置库
 *   - 完美兼容浏览器预览态（window.piShell 为 undefined 时提供完整静态预览与交互演示）
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { NATIVE_PROVIDERS } from '../constants/providers';
import type {
  BridgeRuntimeInfo,
  PiUpdateRunResult,
  PiUpdateStatus,
  ProviderAuthStatus,
  ProviderCatalogItem,
} from '../types/pi';
import { ProviderIcon } from './ProviderIcons';

/** 设置弹窗对外暴露的标准 Props 签名 */
export interface SettingsModalProps {
  /** 是否打开设置弹窗 */
  isOpen: boolean;
  /** 默认激活的标签页：模型与账号 | Pi 内核与更新 | 存储与原生架构 */
  initialTab?: 'providers' | 'updater' | 'about';
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 当前后台 RPC 桥接运行信息 */
  runtime: BridgeRuntimeInfo;
  /** 当模型凭证或 Pi 内核变更后通知主界面热刷新模型列表 */
  onProvidersChanged: () => void;
}

type SettingsTab = 'providers' | 'updater' | 'about';
type FilterPill = 'all' | 'configured' | 'subscription' | 'api_key' | 'local';

/** 将凭证来源枚举转换为对用户友好直观的简短中文说明 */
function formatAuthSource(status?: ProviderAuthStatus): string {
  if (!status?.configured) return '';
  if (status.source === 'auth_json_oauth') return 'OAuth · auth.json';
  if (status.source === 'auth_json_key') return status.maskedKey || 'auth.json';
  if (status.source === 'env') return status.maskedKey ? `环境变量 (${status.maskedKey})` : '环境变量';
  if (status.source === 'local_models_json') return 'models.json';
  return status.maskedKey || 'auth.json';
}

/** 根据认证模式生成清爽的微标文案 */
function formatAuthModeLabel(item: ProviderCatalogItem): string {
  if (item.badge) return item.badge;
  if (item.authMode === 'oauth') return 'OAuth 订阅';
  if (item.authMode === 'both') return '订阅 / API Key';
  if (item.authMode === 'local') return '本地免 Key';
  return item.category === 'subscription' ? '套餐 API Key' : 'API Key';
}

/** 将数组按每行 2 张小卡片切分，便于在被点击的那一行正下方无缝展开全宽配置面板 */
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
  onProvidersChanged,
}) => {
  // 当前左侧选中的导航页签
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);

  // -------------------- 页签 1：模型与账号状态 --------------------
  const [statuses, setStatuses] = useState<Record<string, ProviderAuthStatus>>({});
  const [isLoadingStatuses, setIsLoadingStatuses] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterPill>('all');

  // 当前展开内联配置抽屉的提供商 ID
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

  // -------------------- 页签 2：Pi 内核与更新状态 --------------------
  const [updateStatus, setUpdateStatus] = useState<PiUpdateStatus | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isRunningUpdate, setIsRunningUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<PiUpdateRunResult | null>(null);
  const [showUpdateOutput, setShowUpdateOutput] = useState(false);

  // 记录本次打开弹窗周期内是否已做过初始版本检查，避免把 updateStatus 放进 useEffect 依赖引发死循环
  const hasCheckedOnOpenRef = useRef(false);
  // 指向当前展开的内联配置面板 DOM，便于自动平滑滚动进可视区
  const inlineDrawerRef = useRef<HTMLDivElement | null>(null);

  const isElectron = typeof window !== 'undefined' && Boolean(window.piShell);

  // 每次打开弹窗或外部指定 initialTab 变化时，自动切到目标页签
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // 支持按键盘 Escape 优雅关闭弹窗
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

  /** 读取本机原生 auth.json / models.json / 环境变量的最新就绪状态 */
  const refreshProviderStatuses = useCallback(async () => {
    if (!window.piShell?.getProviderStatuses) {
      // 浏览器预览态下保留当前内存模拟状态，不报错崩溃
      return;
    }
    setIsLoadingStatuses(true);
    try {
      const next = await window.piShell.getProviderStatuses();
      setStatuses(next || {});
    } catch (err) {
      console.error('读取提供商状态失败:', err);
    } finally {
      setIsLoadingStatuses(false);
    }
  }, []);

  /** 检查本机与 npm 官方源的 Pi CLI 版本状态 */
  const handleCheckUpdate = useCallback(async () => {
    setIsCheckingUpdate(true);
    try {
      if (window.piShell?.checkPiUpdate) {
        const res = await window.piShell.checkPiUpdate();
        setUpdateStatus(res);
      } else {
        // 浏览器预览态优雅回退：展示完整的静态版本检测卡片供视觉验收
        const fallbackVer = (runtime.piVersion || '1.9.1').replace(/^v/i, '');
        setUpdateStatus({
          installed: true,
          currentVersion: fallbackVer,
          latestVersion: fallbackVer,
          hasUpdate: false,
          agentDir: runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent',
          piBinaryPath: 'D:\\aiwork\\dev-env\\npm-global\\pi.cmd',
          checkedAt: Date.now(),
        });
      }
    } catch (err) {
      setUpdateStatus({
        installed: Boolean(runtime.piVersion),
        currentVersion: runtime.piVersion || '未知',
        latestVersion: null,
        hasUpdate: false,
        agentDir: runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent',
        piBinaryPath: 'pi',
        checkedAt: Date.now(),
        error: err instanceof Error ? err.message : '版本检测失败',
      });
    } finally {
      setIsCheckingUpdate(false);
    }
  }, [runtime.agentDir, runtime.piVersion]);

  // 弹窗打开时立即刷新一次提供商凭证状态
  useEffect(() => {
    if (isOpen) {
      void refreshProviderStatuses();
    }
  }, [isOpen, refreshProviderStatuses]);

  // 首次打开弹窗或切换到「Pi 内核与更新」页签时检查一次线上最新版本（严禁依赖 updateStatus 以防无限重入）
  useEffect(() => {
    if (!isOpen) {
      hasCheckedOnOpenRef.current = false;
      return;
    }
    if (activeTab === 'updater' || !hasCheckedOnOpenRef.current) {
      hasCheckedOnOpenRef.current = true;
      void handleCheckUpdate();
    }
  }, [isOpen, activeTab, handleCheckUpdate]);

  // 展开卡片内联配置抽屉后，自动平滑滚动确保下半截输入框完整落入弹窗可视区内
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

  /** 触发原生 OAuth 浏览器 / 设备码订阅登录（pi auth login <provider>） */
  const handleOAuthLogin = async (item: ProviderCatalogItem) => {
    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      if (window.piShell?.loginProviderOAuth) {
        await window.piShell.loginProviderOAuth(item.id);
        setProviderFeedback({
          type: 'info',
          text: `已启动官方登录向导（pi auth login ${item.id}）。完成浏览器授权后，点击右上角「刷新状态」即可自动同步模型列表。`,
        });
      } else {
        setProviderFeedback({
          type: 'info',
          text: `浏览器预览演示：在桌面端将自动拉起终端运行 pi auth login ${item.id} 完成官方账号订阅登录。`,
        });
      }
    } catch (err) {
      setProviderFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '拉起官方 OAuth 登录窗口失败',
      });
    } finally {
      setBusyProviderAction(false);
    }
  };

  /** 保存官方 API Key 到原生 <agent-dir>/auth.json */
  const handleSaveApiKey = async (item: ProviderCatalogItem) => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed) return;

    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      if (window.piShell?.saveProviderApiKey) {
        const res = await window.piShell.saveProviderApiKey(item.id, trimmed);
        if (!res.success) {
          setProviderFeedback({
            type: 'error',
            text: res.error || '写入 auth.json 失败，请检查数据目录权限',
          });
          return;
        }
        setApiKeyDraft('');
        await refreshProviderStatuses();
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text: '已写入原生 auth.json，主界面模型下拉框已实时同步最新模型！',
        });
      } else {
        // 浏览器预览态模拟写入，便于交互与视觉验收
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
          text: '已模拟保存到 auth.json（当前为浏览器预览态，在桌面客户端将真实落盘）。',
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

  /** 保存本地 Ollama / OpenAI 兼容端点到原生 <agent-dir>/models.json */
  const handleSaveLocalEndpoint = async (item: ProviderCatalogItem) => {
    const url = localBaseUrl.trim();
    const model = localModelId.trim();
    if (!url || !model) {
      setProviderFeedback({
        type: 'error',
        text: '请填写完整的本地 Base URL 与模型 ID（如 qwen2.5-coder:14b）',
      });
      return;
    }

    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      if (window.piShell?.saveLocalProviderEndpoint) {
        const res = await window.piShell.saveLocalProviderEndpoint({
          providerId: item.id,
          baseUrl: url,
          modelId: model,
        });
        if (!res.success) {
          setProviderFeedback({
            type: 'error',
            text: res.error || '写入 models.json 失败',
          });
          return;
        }
        await refreshProviderStatuses();
        onProvidersChanged();
        setProviderFeedback({
          type: 'success',
          text: `已写入原生 models.json（${model}），主界面模型列表已即时生效！`,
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
          text: `已模拟配置本地端点 ${url} · ${model}（浏览器预览态）。`,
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

  /** 解除当前提供商绑定（清理 auth.json / models.json 对应项） */
  const handleRemoveAuth = async (item: ProviderCatalogItem) => {
    setBusyProviderAction(true);
    setProviderFeedback(null);
    try {
      if (window.piShell?.removeProviderAuth) {
        const res = await window.piShell.removeProviderAuth(item.id);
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
          text: '已从原生 auth.json 移除该提供商凭证，并同步刷新模型列表。',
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
          text: '已解除该提供商绑定（浏览器预览态）。',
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

  /** 一键执行原生 Pi 内核升级与模型目录同步（pi update --all） */
  const handleRunPiUpdate = async () => {
    setIsRunningUpdate(true);
    setShowUpdateOutput(true);
    setUpdateResult(null);
    try {
      if (window.piShell?.runPiUpdate) {
        const res = await window.piShell.runPiUpdate();
        setUpdateResult(res);
        await handleCheckUpdate();
        if (res.success) {
          onProvidersChanged();
        }
      } else {
        // 浏览器预览态优雅演示日志
        const ver = (runtime.piVersion || '1.9.1').replace(/^v/i, '');
        setUpdateResult({
          success: true,
          newVersion: ver,
          output: [
            '$ pi update --all',
            `[Pi Shell Preview] Checked @earendil-works/pi-coding-agent (v${ver})`,
            '✓ CLI core, provider model catalogs, and extensions are up to date.',
          ].join('\n'),
        });
      }
    } catch (err) {
      setUpdateResult({
        success: false,
        newVersion: updateStatus?.currentVersion || runtime.piVersion || '',
        output: err instanceof Error ? err.message : '执行更新命令失败',
      });
    } finally {
      setIsRunningUpdate(false);
    }
  };

  /** 在系统资源管理器打开指定本地目录 */
  const handleOpenFolder = async (targetPath: string) => {
    if (!targetPath) return;
    if (window.piShell?.openPathInExplorer) {
      await window.piShell.openPathInExplorer(targetPath);
    }
  };

  // 统计当前已就绪的提供商数量
  const configuredCount = useMemo(() => {
    return NATIVE_PROVIDERS.filter((p) => statuses[p.id]?.configured).length;
  }, [statuses]);

  // 根据搜索关键词与顶部胶囊条件过滤提供商列表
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

  // 按三大原生类别分组，保证视觉层次井然有序
  const groupedProviders = useMemo(() => {
    const groups: Array<{
      key: string;
      title: string;
      subtitle: string;
      items: ProviderCatalogItem[];
    }> = [
      {
        key: 'subscription',
        title: '订阅套餐免按量直连',
        subtitle: '复用已有会员额度（ChatGPT / Copilot / AI Ultra / Kimi / GLM / 千问等）',
        items: filteredProviders.filter((p) => p.category === 'subscription'),
      },
      {
        key: 'api_key',
        title: '官方 API Key 按量直连',
        subtitle: '写入原生 auth.json 或自动识别系统环境变量',
        items: filteredProviders.filter((p) => p.category === 'api_key'),
      },
      {
        key: 'local',
        title: '本地私有模型（免 Key）',
        subtitle: '接入本机 Ollama / llama.cpp 等 OpenAI 兼容端点，写入 models.json',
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
        className="relative mt-2.5 scroll-mb-6 rounded-xl border border-[#DCDCD8] bg-[#FAF9F7] p-4 shadow-[0_6px_20px_rgba(15,23,42,0.05)]"
      >
        {/* 指向对应左/右小卡片的精致顶部三角指示器 */}
        <div
          className={`hidden sm:block absolute -top-[6px] w-2.5 h-2.5 rotate-45 bg-[#FAF9F7] border-l border-t border-[#DCDCD8] ${
            alignRightColumn ? 'left-[74%]' : 'left-[24%]'
          }`}
        />

        {/* 抽屉顶栏：当前配置对象 + 已绑定状态 / 解绑 + 收起 */}
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#EAEAE6]">
          <div className="flex items-center gap-2.5 min-w-0">
            <ProviderIcon providerId={item.id} className="w-6 h-6" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-[#1F2328] truncate">
                  配置 {item.name}
                </span>
                <code className="text-[10.5px] px-1.5 py-0.5 rounded bg-white border border-[#E6E6E3] text-[#6B6F76]">
                  {item.id}
                </code>
              </div>
              {item.docHint && (
                <p className="text-[11px] text-[#787774] mt-0.5 leading-relaxed">{item.docHint}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isConfigured && (
              <button
                type="button"
                disabled={busyProviderAction}
                onClick={() => void handleRemoveAuth(item)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium text-[#B42318] bg-white border border-[#FECDCA] hover:bg-[#FEF3F2] disabled:opacity-50 cursor-pointer transition-colors"
                title="从原生 auth.json / models.json 中移除该凭证"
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
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] text-[#6B6F76] hover:bg-[#EAEAE6] hover:text-[#1F2328] cursor-pointer transition-colors"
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
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={busyProviderAction}
                  onClick={() => void handleOAuthLogin(item)}
                  className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg bg-[#1F2328] hover:bg-[#2F353D] text-white text-[12.5px] font-medium shadow-xs disabled:opacity-50 cursor-pointer transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>通过浏览器 / 官方向导登录 (pi auth login)</span>
                </button>

                {isConfigured && st?.source === 'auth_json_oauth' && (
                  <span className="text-[11.5px] text-[#067647] font-medium inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    当前已通过官方 OAuth 授权就绪
                  </span>
                )}
              </div>
              <p className="text-[11.5px] text-[#6B6F76] leading-relaxed">
                将拉起原生 <code className="px-1 py-0.5 rounded bg-white border border-[#E6E6E3] text-[10.5px]">pi auth login {item.id}</code> 授权窗口；登录完成后点击右上角「刷新状态」即可自动同步模型列表。
              </p>
            </div>
          )}

          {/* 当既支持 OAuth 又支持 API Key 时的轻量分割线 */}
          {supportsOAuth && supportsApiKey && (
            <div className="flex items-center gap-2.5 py-0.5">
              <div className="h-px flex-1 bg-[#E6E6E3]" />
              <span className="text-[10.5px] text-[#8A8985] font-medium">或使用 API Key 直连</span>
              <div className="h-px flex-1 bg-[#E6E6E3]" />
            </div>
          )}

          {/* 2. API Key 输入与保存区 */}
          {supportsApiKey && (
            <div className="space-y-2">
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
                        ? `当前已配置 (${st.maskedKey})，输入新 Key 可直接覆盖…`
                        : item.envVar
                          ? `粘贴官方 API Key（或设置环境变量 ${item.envVar}）…`
                          : '粘贴官方 API Key…'
                    }
                    className="w-full h-9 pl-3 pr-9 rounded-lg bg-white border border-[#DCDCD8] text-[12.5px] text-[#1F2328] placeholder:text-[#9B9A97] focus:outline-none focus:border-[#1F2328] transition-colors font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowApiKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-[#787774] hover:text-[#1F2328] cursor-pointer"
                    title={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                  >
                    {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!apiKeyDraft.trim() || busyProviderAction}
                  onClick={() => void handleSaveApiKey(item)}
                  className="h-9 px-3.5 rounded-lg bg-[#1F2328] hover:bg-[#2F353D] text-white text-[12.5px] font-medium shrink-0 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  保存到原生 auth.json
                </button>
              </div>

              {item.envVar && (
                <p className="text-[11px] text-[#787774]">
                  支持环境变量：<code className="font-mono text-[#575653]">{item.envVar}</code>（密钥仅保存在本机 D 盘原生 <code className="font-mono">auth.json</code>，绝不上传第三方服务器）
                </p>
              )}
            </div>
          )}

          {/* 3. 本地私有端点（Ollama / OpenAI 兼容服务）配置区 */}
          {isLocal && (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-[#575653] mb-1">
                    本地兼容接口 Base URL
                  </label>
                  <input
                    type="text"
                    value={localBaseUrl}
                    onChange={(e) => setLocalBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434/v1"
                    className="w-full h-[34px] px-3 rounded-lg bg-white border border-[#DCDCD8] text-[12px] text-[#1F2328] font-mono focus:outline-none focus:border-[#1F2328]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#575653] mb-1">
                    本地模型 ID（如 Ollama 已拉取标签）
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
                    className="w-full h-[34px] px-3 rounded-lg bg-white border border-[#DCDCD8] text-[12px] text-[#1F2328] font-mono focus:outline-none focus:border-[#1F2328]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] text-[#787774]">
                  按 Pi 官方 <code className="font-mono">docs/models.md</code> 规范直接写入原生 <code className="font-mono">models.json</code>。
                </p>
                <button
                  type="button"
                  disabled={busyProviderAction || !localBaseUrl.trim() || !localModelId.trim()}
                  onClick={() => void handleSaveLocalEndpoint(item)}
                  className="h-[34px] px-3.5 rounded-lg bg-[#1F2328] hover:bg-[#2F353D] text-white text-[12px] font-medium shrink-0 disabled:opacity-40 cursor-pointer transition-colors"
                >
                  写入原生 models.json
                </button>
              </div>
            </div>
          )}

          {/* 操作结果即时反馈提示条 */}
          {providerFeedback && (
            <div
              className={`flex items-start gap-2 px-3 py-2 rounded-lg text-[12px] leading-relaxed border ${
                providerFeedback.type === 'success'
                  ? 'bg-[#ECFDF3] border-[#ABEFC6] text-[#067647]'
                  : providerFeedback.type === 'error'
                    ? 'bg-[#FEF3F2] border-[#FECDCA] text-[#B42318]'
                    : 'bg-[#F0F7FF] border-[#B9E6FE] text-[#026AA2]'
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

  const agentDirPath = updateStatus?.agentDir || runtime.agentDir || 'D:\\aiwork\\piwork\\pi-agent';
  const currentVersionDisplay =
    updateStatus?.currentVersion || (runtime.piVersion || '1.9.1').replace(/^v/i, '');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/25 backdrop-blur-[3px]"
      onClick={onClose}
    >
      {/* 双栏桌面设置弹窗主体：宽 max-w-4xl，高 h-[620px]，圆角 rounded-2xl */}
      <div
        className="w-full max-w-4xl h-[620px] max-h-[90vh] bg-white rounded-2xl border border-[#E6E6E3] shadow-[0_24px_70px_-12px_rgba(15,23,42,0.2)] flex overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ==================== 左栏导航（宽 200px，浅灰 #F7F7F5） ==================== */}
        <aside className="w-[200px] shrink-0 bg-[#F7F7F5] border-r border-[#E6E6E3] flex flex-col justify-between p-3 select-none">
          <div className="space-y-1">
            <div className="px-2.5 pt-1.5 pb-2.5 flex items-center gap-2">
              <div className="w-5 h-5 rounded-md bg-[#1F2328] text-white flex items-center justify-center font-mono text-[11px] font-bold">
                π
              </div>
              <span className="text-[13px] font-semibold text-[#1F2328] tracking-tight">
                设置中心
              </span>
            </div>

            {/* 菜单 1：模型与账号 */}
            <button
              type="button"
              onClick={() => setActiveTab('providers')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'providers'
                  ? 'bg-white text-[#1F2328] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#E6E6E3]'
                  : 'text-[#5F5E5B] hover:bg-[#ECECE8] hover:text-[#1F2328] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5" />
                <span>模型与账号</span>
              </span>
              {configuredCount > 0 && (
                <span className="px-1.5 py-[1px] rounded-full text-[10.5px] font-medium bg-[#ECFDF3] text-[#067647] border border-[#ABEFC6]">
                  {configuredCount}
                </span>
              )}
            </button>

            {/* 菜单 2：Pi 内核与更新 */}
            <button
              type="button"
              onClick={() => setActiveTab('updater')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'updater'
                  ? 'bg-white text-[#1F2328] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#E6E6E3]'
                  : 'text-[#5F5E5B] hover:bg-[#ECECE8] hover:text-[#1F2328] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <ArrowUpCircle className="w-3.5 h-3.5" />
                <span>Pi 内核与更新</span>
              </span>
              {updateStatus?.hasUpdate && (
                <span className="w-2 h-2 rounded-full bg-[#2563EB]" title="发现新版本" />
              )}
            </button>

            {/* 菜单 3：存储与原生架构 */}
            <button
              type="button"
              onClick={() => setActiveTab('about')}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-[13px] transition-all cursor-pointer ${
                activeTab === 'about'
                  ? 'bg-white text-[#1F2328] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.04)] border border-[#E6E6E3]'
                  : 'text-[#5F5E5B] hover:bg-[#ECECE8] hover:text-[#1F2328] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2">
                <HardDrive className="w-3.5 h-3.5" />
                <span>存储与原生架构</span>
              </span>
            </button>
          </div>

          {/* 左栏底部轻量状态摘要 */}
          <div className="px-2.5 py-2 rounded-lg bg-[#EFEFED]/70 border border-[#E6E6E3]/80 space-y-1">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#1F2328]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  runtime.connected ? 'bg-[#12B76A]' : isElectron ? 'bg-[#F79009]' : 'bg-[#2563EB]'
                }`}
              />
              <span>
                {runtime.connected
                  ? '原生 RPC 已连接'
                  : isElectron
                    ? 'RPC 待连接'
                    : '浏览器视觉预览'}
              </span>
            </div>
            <p className="text-[10.5px] text-[#787774] font-mono truncate">
              Pi v{currentVersionDisplay}
            </p>
          </div>
        </aside>

        {/* ==================== 右栏主内容区 ==================== */}
        <section className="flex-1 flex flex-col min-w-0 bg-white">
          {/* 右栏通用顶部标题栏 */}
          <header className="px-6 py-4 border-b border-[#EFEFED] flex items-center justify-between gap-4 shrink-0">
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-[#1F2328] leading-snug">
                {activeTab === 'providers' && '模型与账号'}
                {activeTab === 'updater' && 'Pi 内核与更新'}
                {activeTab === 'about' && '存储与原生架构'}
              </h2>
              <p className="text-[12px] text-[#787774] mt-0.5 truncate">
                {activeTab === 'providers' &&
                  '支持已有会员订阅免按量登录或直连官方 API Key，100% 读写原生 auth.json'}
                {activeTab === 'updater' &&
                  '一键检测并跟进 @earendil-works/pi-coding-agent 官方最新内核与模型目录'}
                {activeTab === 'about' &&
                  '所有会话与凭证透明落盘于 D 盘原生目录，与命令行 pi 无缝互通'}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {activeTab === 'providers' && (
                <button
                  type="button"
                  onClick={() => {
                    void refreshProviderStatuses();
                    onProvidersChanged();
                  }}
                  disabled={isLoadingStatuses}
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-white border border-[#E6E6E3] hover:bg-[#F7F7F5] text-[12px] font-medium text-[#1F2328] cursor-pointer transition-colors"
                  title="重新读取磁盘 auth.json / models.json 并同步模型下拉列表"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatuses ? 'animate-spin' : ''}`} />
                  <span>刷新状态</span>
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-[#787774] hover:bg-[#F3F3F0] hover:text-[#1F2328] cursor-pointer transition-colors"
                title="关闭设置 (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* ==================== 页签 1：模型与账号（小卡片网格） ==================== */}
          {activeTab === 'providers' && (
            <>
              {/* 搜索过滤框 + 快速分类胶囊栏 */}
              <div className="px-6 py-2.5 bg-[#FBFBFA] border-b border-[#EFEFED] flex flex-wrap items-center justify-between gap-2 shrink-0">
                {/* 极简搜索框 */}
                <div className="relative w-44 sm:w-48">
                  <Search className="w-3.5 h-3.5 text-[#9B9A97] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索模型或提供商…"
                    className="w-full h-8 pl-8 pr-6 rounded-lg bg-white border border-[#E6E6E3] text-[12px] text-[#1F2328] placeholder:text-[#9B9A97] focus:outline-none focus:border-[#1F2328]/50 transition-colors"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-[#9B9A97] hover:text-[#1F2328] cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* 5 枚快速分类胶囊 */}
                <div className="flex items-center gap-1 flex-wrap">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'configured', label: `已配置${configuredCount ? ` (${configuredCount})` : ''}` },
                      { id: 'subscription', label: '订阅免按量' },
                      { id: 'api_key', label: 'API Key 直连' },
                      { id: 'local', label: '本地模型' },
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
                            ? 'bg-[#1F2328] text-white'
                            : 'bg-white text-[#5F5E5B] border border-[#E6E6E3] hover:bg-[#F3F3F0] hover:text-[#1F2328]'
                        }`}
                      >
                        {pill.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 小卡片分组滚动列表 */}
              <div className="flex-1 overflow-y-auto px-6 pt-4 pb-6 space-y-5">
                {groupedProviders.length === 0 ? (
                  <div className="py-16 text-center space-y-2">
                    <p className="text-[13px] font-medium text-[#5F5E5B]">
                      没有找到匹配的原生模型提供商
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setActiveFilter('all');
                      }}
                      className="text-[12px] text-[#2563EB] hover:underline cursor-pointer"
                    >
                      重置筛选条件
                    </button>
                  </div>
                ) : (
                  groupedProviders.map((group) => {
                    const rows = chunkIntoPairs(group.items);
                    return (
                      <div key={group.key} className="space-y-2.5">
                        {/* 分组标题 */}
                        <div className="flex items-baseline justify-between gap-2">
                          <h3 className="text-[12px] font-semibold text-[#1F2328] tracking-tight">
                            {group.title}
                          </h3>
                          <span className="text-[11px] text-[#8A8985] truncate">
                            {group.subtitle}
                          </span>
                        </div>

                        {/* 按每行 2 张响应式小卡片渲染，点击任意卡片在该行下方平滑展开配置抽屉 */}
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
                                            ? 'border-[#1F2328] bg-[#FBFBFA] shadow-[0_3px_12px_rgba(15,23,42,0.06)]'
                                            : 'border-[#E6E6E3] bg-white hover:border-[#CFCFCB] hover:shadow-[0_2px_8px_rgba(15,23,42,0.04)]'
                                        }`}
                                      >
                                        {/* 卡片顶行：品牌图标 + 名称/类型微标 + 右上角就绪绿点 */}
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="flex items-center gap-2.5 min-w-0">
                                            <ProviderIcon providerId={item.id} className="w-8 h-8" />
                                            <div className="min-w-0">
                                              <div className="text-[13px] font-semibold text-[#1F2328] truncate leading-snug">
                                                {item.name}
                                              </div>
                                              <span className="inline-block mt-0.5 px-1.5 py-[1px] rounded text-[10px] font-medium bg-[#F4F4F1] text-[#6B6F76] border border-[#E6E6E3]">
                                                {formatAuthModeLabel(item)}
                                              </span>
                                            </div>
                                          </div>

                                          {/* 右上角状态指示器 */}
                                          <div className="shrink-0 flex flex-col items-end">
                                            {isConfigured ? (
                                              <>
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#ECFDF3] text-[#067647] border border-[#ABEFC6]">
                                                  <span className="w-1.5 h-1.5 rounded-full bg-[#12B76A]" />
                                                  已就绪
                                                </span>
                                                {sourceText && (
                                                  <span className="text-[9.5px] text-[#787774] font-mono mt-0.5 max-w-[110px] truncate">
                                                    {sourceText}
                                                  </span>
                                                )}
                                              </>
                                            ) : (
                                              <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[11px] font-medium text-[#5F5E5B] bg-[#F7F7F5] border border-[#E6E6E3] group-hover:border-[#1F2328]/30 group-hover:text-[#1F2328] transition-colors">
                                                {item.authMode === 'oauth' ? '登录' : '配置'}
                                              </span>
                                            )}
                                          </div>
                                        </div>

                                        {/* 卡片中段：一行极简描述 */}
                                        <p
                                          className="mt-2 text-[11.5px] text-[#6B6F76] truncate leading-relaxed"
                                          title={item.description}
                                        >
                                          {item.description}
                                        </p>

                                        {/* 卡片底行：代表模型胶囊 + 展开箭头 */}
                                        <div className="mt-2.5 flex items-center justify-between gap-2">
                                          <div className="flex items-center gap-1 min-w-0 overflow-hidden">
                                            {(item.featuredModels || []).slice(0, 2).map((m) => (
                                              <span
                                                key={m}
                                                className="px-1.5 py-0.5 rounded bg-[#F7F7F5] border border-[#EAEAE6] text-[10px] font-mono text-[#575653] truncate max-w-[122px]"
                                              >
                                                {m}
                                              </span>
                                            ))}
                                          </div>
                                          <ChevronDown
                                            className={`w-3.5 h-3.5 text-[#9B9A97] shrink-0 transition-transform duration-150 ${
                                              isExpanded ? 'rotate-180 text-[#1F2328]' : 'group-hover:text-[#1F2328]'
                                            }`}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>

                                {/* 当前行有选中小卡片时，在正下方平滑展开极简配置抽屉 */}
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

          {/* ==================== 页签 2：Pi 内核与更新 ==================== */}
          {activeTab === 'updater' && (
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              {/* 版本状态核心大卡片 */}
              <div className="rounded-2xl border border-[#E6E6E3] bg-gradient-to-b from-white to-[#FAF9F7] p-5 shadow-[0_2px_10px_rgba(15,23,42,0.03)]">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  {/* 左侧：大号 π 徽章 + 当前版本号与路径 */}
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-12 h-12 rounded-xl bg-[#1F2328] text-white flex items-center justify-center font-mono text-2xl font-bold shadow-xs shrink-0">
                      π
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-[15px] font-semibold text-[#1F2328]">
                          Pi Coding Agent 内核
                        </h3>
                        <span className="px-2 py-0.5 rounded-md bg-[#F3F3F0] border border-[#E6E6E3] font-mono text-[12px] font-medium text-[#1F2328]">
                          {updateStatus?.installed === false
                            ? '未安装'
                            : `v${currentVersionDisplay}`}
                        </span>
                      </div>
                      <p
                        className="text-[11.5px] text-[#787774] font-mono mt-1 truncate max-w-[380px]"
                        title={updateStatus?.piBinaryPath || 'pi'}
                      >
                        可执行文件：{updateStatus?.piBinaryPath || 'D:\\aiwork\\dev-env\\npm-global\\pi.cmd'}
                      </p>
                    </div>
                  </div>

                  {/* 右侧：线上最新版本检测结果 */}
                  <div className="shrink-0 flex flex-col items-end gap-1">
                    {isCheckingUpdate ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-[#F4F4F1] text-[#5F5E5B] border border-[#E6E6E3]">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        正在检查官方最新版本…
                      </span>
                    ) : updateStatus?.hasUpdate || updateStatus?.installed === false ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-[#EFF8FF] text-[#175CD3] border border-[#B2DDFF]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#2E90FA]" />
                        {updateStatus?.latestVersion
                          ? `发现新版本 v${updateStatus.latestVersion}`
                          : '可一键安装最新 Pi 内核'}
                      </span>
                    ) : updateStatus?.latestVersion ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-[#ECFDF3] text-[#067647] border border-[#ABEFC6]">
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#12B76A]" />
                        当前已是最新版本 (v{updateStatus.latestVersion})
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-[#F4F4F1] text-[#5F5E5B] border border-[#E6E6E3]">
                        本地版本 v{currentVersionDisplay}
                      </span>
                    )}

                    {updateStatus?.error && (
                      <span className="text-[11px] text-[#B54708]">{updateStatus.error}</span>
                    )}
                  </div>
                </div>

                {/* 操作按钮栏 */}
                <div className="mt-5 pt-4 border-t border-[#EFEFED] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {updateStatus?.hasUpdate || updateStatus?.installed === false ? (
                      <button
                        type="button"
                        disabled={isRunningUpdate}
                        onClick={() => void handleRunPiUpdate()}
                        className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-[#1F2328] hover:bg-[#2F353D] text-white text-[12.5px] font-medium shadow-xs disabled:opacity-50 cursor-pointer transition-colors"
                      >
                        {isRunningUpdate ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ArrowUpCircle className="w-4 h-4" />
                        )}
                        <span>立即一键更新 Pi 内核 (pi update --all)</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isRunningUpdate}
                        onClick={() => void handleRunPiUpdate()}
                        className="inline-flex items-center gap-2 h-9 px-3.5 rounded-lg bg-[#1F2328] hover:bg-[#2F353D] text-white text-[12.5px] font-medium shadow-xs disabled:opacity-50 cursor-pointer transition-colors"
                      >
                        {isRunningUpdate ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        <span>强制更新 / 同步扩展与模型目录 (pi update --all)</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isCheckingUpdate || isRunningUpdate}
                      onClick={() => void handleCheckUpdate()}
                      className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-white border border-[#E6E6E3] hover:bg-[#F7F7F5] text-[12.5px] font-medium text-[#1F2328] disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isCheckingUpdate ? 'animate-spin' : ''}`} />
                      <span>重新检查</span>
                    </button>
                  </div>

                  {(updateResult || isRunningUpdate) && (
                    <button
                      type="button"
                      onClick={() => setShowUpdateOutput((v) => !v)}
                      className="inline-flex items-center gap-1 text-[12px] text-[#5F5E5B] hover:text-[#1F2328] cursor-pointer"
                    >
                      <Terminal className="w-3.5 h-3.5" />
                      <span>{showUpdateOutput ? '收起终端日志' : '查看终端日志'}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 实时进度与终端输出框 */}
              {(isRunningUpdate || updateResult) && (
                <div className="rounded-xl border border-[#E6E6E3] bg-[#FBFBFA] overflow-hidden">
                  <div className="px-4 py-2.5 flex items-center justify-between border-b border-[#EFEFED]">
                    <div className="flex items-center gap-2 text-[12.5px] font-medium">
                      {isRunningUpdate ? (
                        <>
                          <Loader2 className="w-4 h-4 text-[#2563EB] animate-spin" />
                          <span className="text-[#1F2328]">
                            正在平滑挂起 RPC 进程并执行官方 pi update --all，请稍候…
                          </span>
                        </>
                      ) : updateResult?.success ? (
                        <>
                          <CheckCircle2 className="w-4 h-4 text-[#12B76A]" />
                          <span className="text-[#067647]">
                            更新与同步已完成（当前版本 v{updateResult.newVersion || currentVersionDisplay}），后台 RPC 已自动热重连！
                          </span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="w-4 h-4 text-[#D92D20]" />
                          <span className="text-[#B42318]">更新执行未成功，请查看下方终端输出详情</span>
                        </>
                      )}
                    </div>
                  </div>

                  {showUpdateOutput && (
                    <pre className="m-0 p-3.5 bg-[#14171C] text-[#E6EDF3] font-mono text-[11.5px] leading-relaxed max-h-44 overflow-y-auto whitespace-pre-wrap">
                      {isRunningUpdate
                        ? '正在连接 npm / Pi 官方源并同步最新内核、模型清单与已安装扩展…'
                        : updateResult?.output || '（无额外控制台输出）'}
                    </pre>
                  )}
                </div>
              )}

              {/* 三列简洁说明卡片：解释无感更新流程 */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-[#E6E6E3] p-3.5 bg-white space-y-1">
                  <div className="text-[11px] font-mono text-[#8A8985]">STEP 01</div>
                  <div className="text-[12.5px] font-semibold text-[#1F2328]">自动释放文件占用</div>
                  <p className="text-[11.5px] text-[#6B6F76] leading-relaxed">
                    升级前自动优雅挂起后台 <code className="font-mono">pi --mode rpc</code>，避免 Windows 全局包锁死。
                  </p>
                </div>
                <div className="rounded-xl border border-[#E6E6E3] p-3.5 bg-white space-y-1">
                  <div className="text-[11px] font-mono text-[#8A8985]">STEP 02</div>
                  <div className="text-[12.5px] font-semibold text-[#1F2328]">同步最新模型目录</div>
                  <p className="text-[11.5px] text-[#6B6F76] leading-relaxed">
                    调用官方 <code className="font-mono">pi update --all</code>，一次性更新 CLI 内核、模型库与插件。
                  </p>
                </div>
                <div className="rounded-xl border border-[#E6E6E3] p-3.5 bg-white space-y-1">
                  <div className="text-[11px] font-mono text-[#8A8985]">STEP 03</div>
                  <div className="text-[12.5px] font-semibold text-[#1F2328]">热重连无缝续聊</div>
                  <p className="text-[11.5px] text-[#6B6F76] leading-relaxed">
                    更新完成后立即自动拉起 RPC 通道，原有会话历史与账号凭证 100% 保留。
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ==================== 页签 3：存储与原生架构 ==================== */}
          {activeTab === 'about' && (
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {/* 路径透明卡片区 */}
              <div className="rounded-xl border border-[#E6E6E3] divide-y divide-[#EFEFED] bg-white">
                {/* 路径 1：PI_CODING_AGENT_DIR */}
                <div className="p-4 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#1F2328]">
                        Pi 原生数据目录
                      </span>
                      <code className="text-[10.5px] px-1.5 py-0.5 rounded bg-[#F7F7F5] border border-[#E6E6E3] text-[#575653]">
                        PI_CODING_AGENT_DIR
                      </code>
                    </div>
                    <p className="text-[12px] font-mono text-[#575653] truncate" title={agentDirPath}>
                      {agentDirPath}
                    </p>
                    <p className="text-[11px] text-[#787774]">
                      存放原生 <code className="font-mono">auth.json</code>、<code className="font-mono">models.json</code>、<code className="font-mono">settings.json</code> 与 <code className="font-mono">sessions/*.jsonl</code>，全程不污染 C 盘。
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleOpenFolder(agentDirPath)}
                    disabled={!isElectron}
                    className="inline-flex items-center gap-1.5 h-[34px] px-3 rounded-lg bg-white border border-[#E6E6E3] hover:bg-[#F7F7F5] text-[12px] font-medium text-[#1F2328] shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
                    title={isElectron ? '在 Windows 资源管理器中打开' : '桌面端可用'}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>在资源管理器打开</span>
                  </button>
                </div>

                {/* 路径 2：当前工作区目录 */}
                <div className="p-4 flex items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#1F2328]">
                        当前绑定项目工作区
                      </span>
                      <code className="text-[10.5px] px-1.5 py-0.5 rounded bg-[#F7F7F5] border border-[#E6E6E3] text-[#575653]">
                        cwd
                      </code>
                    </div>
                    <p
                      className="text-[12px] font-mono text-[#575653] truncate"
                      title={runtime.cwd || '未绑定本地目录'}
                    >
                      {runtime.cwd || 'D:\\aiwork\\piwork\\pi-shell'}
                    </p>
                    <p className="text-[11px] text-[#787774]">
                      Pi 原生工具（<code className="font-mono">read / write / edit / bash</code>）与输入框 <code className="font-mono">@</code> 文件检索均以此目录为根路径。
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleOpenFolder(runtime.cwd)}
                    disabled={!isElectron || !runtime.cwd}
                    className="inline-flex items-center gap-1.5 h-[34px] px-3 rounded-lg bg-white border border-[#E6E6E3] hover:bg-[#F7F7F5] text-[12px] font-medium text-[#1F2328] shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>在资源管理器打开</span>
                  </button>
                </div>
              </div>

              {/* 为什么 Pi Shell 不会影响模型原生能力的 3 条透明承诺 */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#067647]" />
                  <h3 className="text-[13px] font-semibold text-[#1F2328]">
                    为什么 Pi Shell 100% 不损伤模型原生能力？
                  </h3>
                </div>

                <div className="grid grid-cols-1 gap-2.5">
                  <div className="rounded-xl border border-[#E6E6E3] bg-[#FAF9F7] p-3.5 flex items-start gap-3">
                    <span className="w-5 h-5 rounded-md bg-[#1F2328] text-white font-mono text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <div>
                      <div className="text-[12.5px] font-semibold text-[#1F2328]">
                        零提示词篡改（Zero System Prompt Modification）
                      </div>
                      <p className="text-[11.5px] text-[#6B6F76] mt-0.5 leading-relaxed">
                        绝不向后台注入任何私有 System Prompt 或包装层，也不删改内置四大极简工具与 Skills，确保编码智商与终端命令行版分毫不差。
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#E6E6E3] bg-[#FAF9F7] p-3.5 flex items-start gap-3">
                    <span className="w-5 h-5 rounded-md bg-[#1F2328] text-white font-mono text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <div>
                      <div className="text-[12.5px] font-semibold text-[#1F2328]">
                        零私有会话库（100% Native JSONL & Auth Interop）
                      </div>
                      <p className="text-[11.5px] text-[#6B6F76] mt-0.5 leading-relaxed">
                        不引入 SQLite 或封闭存储；所有树状会话分支、模型凭证均实时落在原生目录，随时可在桌面壳子与终端 <code className="font-mono">pi</code> 之间无缝接力。
                      </p>
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#E6E6E3] bg-[#FAF9F7] p-3.5 flex items-start gap-3">
                    <span className="w-5 h-5 rounded-md bg-[#1F2328] text-white font-mono text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <div>
                      <div className="text-[12.5px] font-semibold text-[#1F2328]">
                        100% 官方 RPC 管道与原生附件策略
                      </div>
                      <p className="text-[11.5px] text-[#6B6F76] mt-0.5 leading-relaxed">
                        纯正对接官方 <code className="font-mono">pi --mode rpc</code> 标准流协议；图片走原生多模态 <code className="font-mono">images</code> 字段，代码文件附件以工作区路径引导 Pi 按需精准 <code className="font-mono">read</code>，绝不粗暴塞爆上下文。
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
