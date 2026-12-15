/**
 * ============================================================
 * 【模块说明】一体化极简无边框顶栏（src/components/TopHeader.tsx）
 * 【设计规范】
 *   - 固定 40px（h-10）高度，整条顶栏具备 .app-drag 原生窗口拖拽能力
 *   - 右侧预留 pr-[148px] 安全区，与 Electron Windows 原生 titleBarOverlay 严丝合缝融合
 *   - 左侧：侧栏折展按钮 + 独立「对话 | 轨迹」双视图切换栏 + 会话标题
 *   - 右侧：极致精简，所有扩展/右侧面板/会话操作（AGY、改动、浏览器、能力、分支树、导出）
 *     统一合拢进单个「工作台」下拉菜单，顶栏零堆积
 * ============================================================
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  Download,
  FileDiff,
  GitBranch,
  Globe,
  LayoutGrid,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
} from 'lucide-react';
import { ProviderIcon } from './ProviderIcons';

export type MainViewTab = 'chat' | 'trace' | 'skills';

export interface TopHeaderProps {
  /** 当前活跃会话显示标题 */
  sessionTitle: string;
  /** 当前主视图标签：对话 / 轨迹 */
  activeView: MainViewTab;
  /** 切换主视图标签（对话 | 轨迹） */
  onChangeView: (view: MainViewTab) => void;
  /** 左侧会话导航栏是否处于收起状态 */
  isSidebarCollapsed: boolean;
  /** 右侧内置浏览器面板是否展开 */
  isBrowserOpen: boolean;
  /** 右侧工作区 Git 改动复核面板是否展开 */
  isGitOpen?: boolean;
  /** 当前工作区 Git 改动文件数（>0 时在菜单项旁轻量展示） */
  gitChangedCount?: number;
  /** 右侧原生分支树抽屉是否展开 */
  isTreeOpen: boolean;
  /** 右侧「能力」栏是否展开 */
  isCapabilitiesOpen?: boolean;
  /** 当前会话「能力」暂存/已启用的总项数 */
  capabilitiesActiveCount?: number;
  /** 右侧「能力」是否存在待发消息生效的暂存变更 */
  hasCapabilitiesPending?: boolean;
  /** 当前执行轨迹步数（用于在「轨迹」标签旁轻量展示实时步数） */
  traceStepCount: number;
  /** 模型当前是否处于运行流式状态 */
  isStreaming: boolean;
  /** 当前会话是否已有对话消息（空对话时隐藏导出按钮） */
  hasMessages: boolean;
  /** 是否检测到 Pi 内核或 Pi Shell 客户端有新版本可用 */
  hasUpdate: boolean;
  /** 切换左侧栏展开/收起 */
  onToggleSidebar: () => void;
  /** 切换右侧内置浏览器面板 */
  onToggleBrowser: () => void;
  /** 切换右侧工作区 Git 改动复核面板 */
  onToggleGit?: () => void;
  /** 切换右侧原生分支树抽屉 */
  onToggleTree: () => void;
  /** 切换右侧「能力」栏 */
  onToggleCapabilities?: () => void;
  /** 导出当前会话为原生 HTML 档案 */
  onExportHtml: () => void;
  /** 打开设置中心指定标签页 */
  onOpenSettings: (tab: 'providers' | 'antigravity' | 'extensions' | 'updater' | 'about') => void;
  /** Antigravity 插件实时摘要（仅 installed === true 时在合拢菜单中展示 AGY 管理入口） */
  antigravitySummary?: {
    installed: boolean;
    healthyCount: number;
    totalCount: number;
    lowestQuotaPercent?: number | null;
    activeModelIsAgy?: boolean;
  } | null;
  /** 点击 AGY 入口一键直达 Antigravity 可视化管理面板 */
  onOpenAntigravity?: () => void;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  sessionTitle,
  activeView,
  onChangeView,
  isSidebarCollapsed,
  isBrowserOpen,
  isGitOpen = false,
  gitChangedCount = 0,
  isTreeOpen,
  isCapabilitiesOpen = false,
  capabilitiesActiveCount = 0,
  hasCapabilitiesPending = false,
  traceStepCount,
  isStreaming,
  hasMessages,
  hasUpdate,
  onToggleSidebar,
  onToggleBrowser,
  onToggleGit,
  onToggleTree,
  onToggleCapabilities,
  onExportHtml,
  onOpenSettings,
  antigravitySummary,
  onOpenAntigravity,
}) => {
  const [workbenchMenuOpen, setWorkbenchMenuOpen] = useState(false);
  const workbenchMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!workbenchMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (workbenchMenuRef.current && !workbenchMenuRef.current.contains(e.target as Node)) {
        setWorkbenchMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setWorkbenchMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [workbenchMenuOpen]);

  const agyInstalled = Boolean(antigravitySummary?.installed);
  const agyLowest = antigravitySummary?.lowestQuotaPercent;
  const agyHealthy = antigravitySummary?.healthyCount ?? 0;
  const agyTotal = antigravitySummary?.totalCount ?? 0;

  const agyDotClass =
    agyHealthy <= 0
      ? 'bg-rose-500'
      : typeof agyLowest === 'number' && agyLowest < 15
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  // 若右侧某个面板正处于展开态，在合拢按钮上轻轻标出当前展开项，清晰但不臃肿
  const activePanelLabel = isCapabilitiesOpen
    ? '能力'
    : isGitOpen
      ? '改动'
      : isBrowserOpen
        ? '浏览器'
        : isTreeOpen
          ? '分支树'
          : null;

  const hasAlertDot = hasCapabilitiesPending || gitChangedCount > 0;

  return (
    <header className="app-drag h-10 shrink-0 pl-3 pr-[148px] bg-white flex items-center justify-between gap-3 select-none z-20">
      {/* 左侧：侧栏开关 + 独立「对话 | 轨迹」主视图切换栏 + 会话标题 */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="app-no-drag p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer shrink-0"
          title={isSidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
        >
          {isSidebarCollapsed ? (
            <PanelLeftOpen className="w-4 h-4" />
          ) : (
            <PanelLeftClose className="w-4 h-4" />
          )}
        </button>

        {/* 独立顶层视图切换栏：对话 | 轨迹 */}
        <div
          role="tablist"
          aria-label="主视图切换"
          className="app-no-drag inline-flex items-center p-[2px] rounded-lg bg-[#F4F4F5] shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'chat'}
            data-view-tab="chat"
            onClick={() => onChangeView('chat')}
            className={`inline-flex items-center gap-1.5 h-[24px] px-2.5 rounded-[6px] text-[12px] transition-all cursor-pointer ${
              activeView === 'chat'
                ? 'bg-white text-zinc-900 font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-zinc-500 hover:text-zinc-800'
            }`}
            title="返回对话界面"
          >
            <MessageSquare className="w-3.5 h-3.5 shrink-0" />
            <span>对话</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'trace'}
            data-view-tab="trace"
            onClick={() => onChangeView('trace')}
            className={`inline-flex items-center gap-1.5 h-[24px] px-2.5 rounded-[6px] text-[12px] transition-all cursor-pointer ${
              activeView === 'trace'
                ? 'bg-white text-zinc-900 font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-zinc-500 hover:text-zinc-800'
            }`}
            title="查看本场执行轨迹（默认简版，可一键切换全量）"
          >
            <span className="relative inline-flex items-center">
              <Activity className="w-3.5 h-3.5 shrink-0" />
              {isStreaming && (
                <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
              )}
            </span>
            <span>轨迹</span>
            {traceStepCount > 0 && (
              <span
                className={`text-[10.5px] font-mono tabular-nums ${
                  activeView === 'trace' ? 'text-zinc-500' : 'text-zinc-400'
                }`}
              >
                {traceStepCount}
              </span>
            )}
          </button>
        </div>

        <span className="h-3.5 w-px bg-[#E4E4E7] shrink-0" aria-hidden="true" />

        <span
          className="text-[12.5px] font-medium text-zinc-600 truncate max-w-[200px] sm:max-w-[340px]"
          title={sessionTitle || '新对话'}
        >
          {sessionTitle || '新对话'}
        </span>
      </div>

      {/* 右侧：全部顶栏功能合拢为单个清爽「工作台」入口（仅检测到更新时额外呈现极简蓝点） */}
      <div className="flex items-center gap-1.5 shrink-0">
        {hasUpdate && (
          <button
            type="button"
            onClick={() => onOpenSettings('updater')}
            className="app-no-drag inline-flex items-center gap-1.5 h-7 px-2 rounded-md bg-blue-50/90 hover:bg-blue-100/80 text-blue-600 text-[11.5px] font-medium transition-colors cursor-pointer"
            title="检测到可用更新，点击前往软件更新中心"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" />
            <span>更新</span>
          </button>
        )}

        <div className="relative" ref={workbenchMenuRef}>
          <button
            type="button"
            data-topbar-tools-trigger="true"
            onClick={() => setWorkbenchMenuOpen((v) => !v)}
            className={`app-no-drag inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[12px] transition-colors cursor-pointer ${
              workbenchMenuOpen || activePanelLabel
                ? 'bg-[#F4F4F5] text-zinc-900 font-medium hover:bg-zinc-200/75'
                : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
            }`}
            title="展开工作台工具（能力 / 改动 / 浏览器 / 分支树 / 插件管理 / 导出）"
            aria-expanded={workbenchMenuOpen}
            aria-haspopup="menu"
          >
            <span className="relative inline-flex items-center">
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
              {hasAlertDot && !activePanelLabel && (
                <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500" />
              )}
            </span>
            <span>{activePanelLabel ?? '工作台'}</span>
            <ChevronDown
              className={`w-3 h-3 text-zinc-400 transition-transform duration-150 ${
                workbenchMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {workbenchMenuOpen && (
            <div
              role="menu"
              className="app-no-drag pi-popover-enter absolute right-0 top-full mt-1.5 w-56 rounded-xl bg-white border border-[#ECECEE] shadow-[0_14px_36px_-10px_rgba(0,0,0,0.16)] py-1.5 z-50"
            >
              {/* 分组 1：右侧工作面板 */}
              <div className="px-3 py-1 text-[10px] font-medium tracking-wide text-zinc-400">
                右侧面板
              </div>

              {onToggleCapabilities && (
                <button
                  type="button"
                  role="menuitem"
                  data-toggle-capabilities="true"
                  onClick={() => {
                    setWorkbenchMenuOpen(false);
                    onToggleCapabilities();
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span className="relative inline-flex items-center shrink-0">
                      <Sparkles className="w-3.5 h-3.5 text-zinc-500" />
                      {hasCapabilitiesPending && (
                        <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500" />
                      )}
                    </span>
                    <span className="truncate">本会话能力</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    {capabilitiesActiveCount > 0 && (
                      <span className="px-1.5 py-[0.5px] rounded bg-zinc-100 text-[10px] font-mono tabular-nums text-zinc-600">
                        {capabilitiesActiveCount}
                      </span>
                    )}
                    {isCapabilitiesOpen && <Check className="w-3.5 h-3.5 text-zinc-900" />}
                  </span>
                </button>
              )}

              {onToggleGit && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setWorkbenchMenuOpen(false);
                    onToggleGit();
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <FileDiff className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span className="truncate">代码改动 (Git)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    {gitChangedCount > 0 && (
                      <span className="px-1.5 py-[0.5px] rounded bg-amber-50 text-[10px] font-mono tabular-nums text-amber-700 font-medium">
                        {gitChangedCount}
                      </span>
                    )}
                    {isGitOpen && <Check className="w-3.5 h-3.5 text-zinc-900" />}
                  </span>
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setWorkbenchMenuOpen(false);
                  onToggleBrowser();
                }}
                className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Globe className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate">内置浏览器</span>
                </span>
                {isBrowserOpen && <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setWorkbenchMenuOpen(false);
                  onToggleTree();
                }}
                className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <GitBranch className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate">会话分支树</span>
                </span>
                {isTreeOpen && <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />}
              </button>

              {/* 分组 2：已挂载插件管理（仅启用 Antigravity 插件时显示） */}
              {agyInstalled && (
                <>
                  <div className="my-1 border-t border-[#F1F2F4]" />
                  <div className="px-3 py-1 text-[10px] font-medium tracking-wide text-zinc-400">
                    扩展插件
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setWorkbenchMenuOpen(false);
                      onOpenAntigravity?.();
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                    title={
                      typeof agyLowest === 'number' && Number.isFinite(agyLowest)
                        ? `可用账号 ${agyHealthy}/${agyTotal} · 当前族配额 ${Math.round(agyLowest)}%`
                        : `可用账号 ${agyHealthy}/${agyTotal}`
                    }
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <ProviderIcon
                        providerId="antigravity"
                        className="w-3.5 h-3.5 rounded-[4px] shrink-0"
                      />
                      <span className="truncate">Antigravity (AGY)</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      <span className="text-[10.5px] font-mono tabular-nums text-zinc-400">
                        {agyHealthy}/{agyTotal}
                      </span>
                      <span className={`w-1.5 h-1.5 rounded-full ${agyDotClass}`} />
                    </span>
                  </button>
                </>
              )}

              {/* 分组 3：会话导出（仅已有消息时显示） */}
              {hasMessages && (
                <>
                  <div className="my-1 border-t border-[#F1F2F4]" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setWorkbenchMenuOpen(false);
                      onExportHtml();
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    <span>导出为 HTML</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
