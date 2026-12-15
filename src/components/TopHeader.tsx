/**
 * ============================================================
 * 【模块说明】一体化极简无边框顶栏（src/components/TopHeader.tsx）
 * 【设计规范】
 *   - 固定 40px（h-10）高度，整条顶栏具备 .app-drag 原生窗口拖拽能力
 *   - 右侧预留 pr-[148px] 安全区，与 Electron Windows 原生 titleBarOverlay 严丝合缝融合
 *   - 左侧：侧栏折展按钮 + 独立「对话 | 轨迹」双视图切换栏 + 会话标题
 *   - 右侧：克制分区的统一高度动作区（扩展/更新轻量入口 | 改动·浏览器·能力 | ⋯ 更多收纳分支树与导出）
 * ============================================================
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Download,
  FileDiff,
  GitBranch,
  Globe,
  MessageSquare,
  MoreHorizontal,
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
  /** 当前工作区 Git 改动文件数（>0 时在按钮旁轻量展示） */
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
  /** Antigravity 插件实时摘要（仅 installed === true 时显示极简 AGY 入口） */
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
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [moreMenuOpen]);

  const agyInstalled = Boolean(antigravitySummary?.installed);
  const agyLowest = antigravitySummary?.lowestQuotaPercent;
  const agyHealthy = antigravitySummary?.healthyCount ?? 0;
  const agyTotal = antigravitySummary?.totalCount ?? 0;

  // 克制的单色健康状态微点，替代容易遮挡拥挤的百分比数字
  const agyDotClass =
    agyHealthy <= 0
      ? 'bg-rose-500'
      : typeof agyLowest === 'number' && agyLowest < 15
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  const agyTooltip =
    agyInstalled && antigravitySummary
      ? `Antigravity 插件：可用账号 ${agyHealthy}/${agyTotal}${
          typeof agyLowest === 'number' && Number.isFinite(agyLowest)
            ? ` · 当前族配额 ${Math.round(agyLowest)}%`
            : ''
        }${antigravitySummary.activeModelIsAgy ? ' · 当前模型使用中' : ''} · 点击管理账号或关闭插件`
      : '打开 Antigravity 管理面板';

  const hasStatusLeftGroup = hasUpdate || agyInstalled;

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
          className="text-[12.5px] font-medium text-zinc-600 truncate max-w-[200px] sm:max-w-[320px]"
          title={sessionTitle || '新对话'}
        >
          {sessionTitle || '新对话'}
        </span>
      </div>

      {/* 右侧：统一 28px 高度、分区留白、低频动作收纳进「⋯」的克制桌面工具栏 */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* 分组 A：轻量状态入口（仅按需显示） */}
        {hasStatusLeftGroup && (
          <div className="flex items-center gap-1">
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

            {agyInstalled && (
              <button
                type="button"
                onClick={() => onOpenAntigravity?.()}
                className={`app-no-drag inline-flex items-center gap-1.5 h-7 px-2 rounded-md text-[12px] transition-colors cursor-pointer ${
                  antigravitySummary?.activeModelIsAgy
                    ? 'bg-[#F4F4F5] text-zinc-900 font-medium hover:bg-zinc-200/75'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                }`}
                title={agyTooltip}
              >
                <ProviderIcon providerId="antigravity" className="w-3.5 h-3.5 rounded-[4px]" />
                <span>AGY</span>
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${agyDotClass}`} />
              </button>
            )}
          </div>
        )}

        {hasStatusLeftGroup && (
          <span className="h-3.5 w-px bg-[#E4E4E7] shrink-0" aria-hidden="true" />
        )}

        {/* 分组 B：高频右侧工作区三联（改动 · 浏览器 · 能力），尺寸与节奏完全统一 */}
        <div className="flex items-center gap-0.5">
          {onToggleGit && (
            <button
              type="button"
              onClick={onToggleGit}
              className={`app-no-drag inline-flex items-center gap-1.5 h-7 px-2 rounded-md text-[12px] transition-colors cursor-pointer ${
                isGitOpen
                  ? 'bg-[#F4F4F5] text-zinc-900 font-medium'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
              }`}
              title={
                gitChangedCount > 0
                  ? `查看工作区 ${gitChangedCount} 个未提交改动与红绿 Diff`
                  : '查看工作区 Git 改动与 Diff'
              }
            >
              <FileDiff className="w-3.5 h-3.5 shrink-0" />
              <span>改动</span>
              {gitChangedCount > 0 && (
                <span className="text-[10.5px] font-mono tabular-nums text-amber-700 font-medium">
                  {gitChangedCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleBrowser}
            className={`app-no-drag inline-flex items-center gap-1.5 h-7 px-2 rounded-md text-[12px] transition-colors cursor-pointer ${
              isBrowserOpen
                ? 'bg-[#F4F4F5] text-zinc-900 font-medium'
                : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
            }`}
            title={isBrowserOpen ? '收起内置浏览器' : '打开客户端内置浏览器'}
          >
            <Globe className="w-3.5 h-3.5 shrink-0" />
            <span>浏览器</span>
          </button>

          {onToggleCapabilities && (
            <button
              type="button"
              data-toggle-capabilities="true"
              onClick={onToggleCapabilities}
              className={`app-no-drag inline-flex items-center gap-1.5 h-7 px-2 rounded-md text-[12px] transition-colors cursor-pointer ${
                isCapabilitiesOpen
                  ? 'bg-[#F4F4F5] text-zinc-900 font-medium'
                  : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
              }`}
              title={
                hasCapabilitiesPending
                  ? '本会话「能力」有待发送生效的暂存变更（点击展开/收起）'
                  : isCapabilitiesOpen
                    ? '收起右侧「能力」栏'
                    : '展开右侧「能力」栏（按会话启用技能、工具与 MCP）'
              }
            >
              <span className="relative inline-flex items-center">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                {hasCapabilitiesPending && (
                  <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500" />
                )}
              </span>
              <span>能力</span>
              {capabilitiesActiveCount > 0 && (
                <span className="text-[10.5px] font-mono tabular-nums text-zinc-500 font-medium">
                  {capabilitiesActiveCount}
                </span>
              )}
            </button>
          )}
        </div>

        <span className="h-3.5 w-px bg-[#E4E4E7] shrink-0" aria-hidden="true" />

        {/* 分组 C：低频会话工具收纳菜单（会话分支树 / 导出 HTML），避免顶栏右侧零碎图标堆积 */}
        <div className="relative" ref={moreMenuRef}>
          <button
            type="button"
            onClick={() => setMoreMenuOpen((v) => !v)}
            className={`app-no-drag relative inline-flex items-center justify-center w-7 h-7 rounded-md transition-colors cursor-pointer ${
              moreMenuOpen || isTreeOpen
                ? 'bg-[#F4F4F5] text-zinc-900'
                : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'
            }`}
            title="更多会话工具（分支树 / 导出 HTML）"
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
          >
            <MoreHorizontal className="w-4 h-4" />
            {isTreeOpen && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-zinc-700" />
            )}
          </button>

          {moreMenuOpen && (
            <div
              role="menu"
              className="app-no-drag pi-popover-enter absolute right-0 top-full mt-1.5 w-44 rounded-xl bg-white border border-[#ECECEE] shadow-[0_12px_32px_-8px_rgba(0,0,0,0.14)] py-1 z-50"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onToggleTree();
                }}
                className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <GitBranch className="w-3.5 h-3.5 text-zinc-500" />
                  <span>会话分支树</span>
                </span>
                {isTreeOpen && <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />}
              </button>

              {hasMessages && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onExportHtml();
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-zinc-500" />
                  <span>导出为 HTML</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
