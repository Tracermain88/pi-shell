/**
 * ============================================================
 * 【模块说明】一体化极简无边框顶栏（src/components/TopHeader.tsx）
 * 【设计规范】
 *   复刻 Antigravity 2.0 / Claude Desktop 的一体化桌面窗口顶栏：
 *   - 固定 40px（h-10）高度，整条顶栏具备 .app-drag 原生窗口拖拽能力
 *   - 右侧预留 pr-[144px] 安全区，与 Electron Windows 原生 titleBarOverlay 系统按钮严丝合缝融为一体
 *   - 左侧仅保留侧栏展开/收起按钮与纯净无框会话标题（空对话显示“新对话”）
 *   - 右侧仅保留克制的无框幽灵图标按钮（仅在有更新时显示微蓝点“有更新”胶囊；分支树开关；仅在有消息时显示导出 HTML）
 * ============================================================
 */
import React from 'react';
import {
  Activity,
  ArrowLeft,
  Download,
  GitBranch,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';

export interface TopHeaderProps {
  /** 当前活跃会话显示标题 */
  sessionTitle: string;
  /** 左侧会话导航栏是否处于收起状态 */
  isSidebarCollapsed: boolean;
  /** 右侧内置浏览器面板是否展开 */
  isBrowserOpen: boolean;
  /** 右侧原生分支树抽屉是否展开 */
  isTreeOpen: boolean;
  /** 右侧执行轨迹摘要面板是否展开 */
  isTraceOpen: boolean;
  /** 主画布是否正处于「全量全景轨迹」模式 */
  isTracePanoramaOpen?: boolean;
  /** 当前执行轨迹步数（用于在右上角微弱展示实时步数） */
  traceStepCount: number;
  /** 模型当前是否处于运行流式状态 */
  isStreaming: boolean;
  /** 当前会话是否已有对话消息（空对话时隐藏导出按钮） */
  hasMessages: boolean;
  /** 是否检测到 Pi 内核或 Pi Shell 客户端有新版本可用 */
  hasUpdate: boolean;
  /** 切换左侧栏展开/收起 */
  onToggleSidebar: () => void;
  /** 退出全景轨迹模式一键返回对话 */
  onExitTracePanorama?: () => void;
  /** 切换右侧内置浏览器面板 */
  onToggleBrowser: () => void;
  /** 切换右侧执行轨迹摘要抽屉 */
  onToggleTrace: () => void;
  /** 切换右侧原生分支树抽屉 */
  onToggleTree: () => void;
  /** 导出当前会话为原生 HTML 档案 */
  onExportHtml: () => void;
  /** 打开设置中心指定标签页 */
  onOpenSettings: (tab: 'providers' | 'extensions' | 'updater' | 'about') => void;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  sessionTitle,
  isSidebarCollapsed,
  isBrowserOpen,
  isTreeOpen,
  isTraceOpen,
  isTracePanoramaOpen = false,
  traceStepCount,
  isStreaming,
  hasMessages,
  hasUpdate,
  onToggleSidebar,
  onExitTracePanorama,
  onToggleBrowser,
  onToggleTrace,
  onToggleTree,
  onExportHtml,
  onOpenSettings,
}) => {
  const isAnyTraceActive = isTraceOpen || isTracePanoramaOpen;
  return (
    <header className="app-drag h-10 shrink-0 pl-3 pr-[144px] bg-white flex items-center justify-between gap-3 select-none z-20">
      {/* 左侧：极简侧栏开关 + 纯净无框当前会话标题 */}
      <div className="flex items-center gap-2 min-w-0">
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

        {isTracePanoramaOpen && onExitTracePanorama && (
          <button
            type="button"
            onClick={onExitTracePanorama}
            className="app-no-drag inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-[#F4F4F5] hover:bg-zinc-200/80 text-zinc-800 text-[12px] font-medium transition-colors cursor-pointer shrink-0"
            title="退出全景复盘并返回对话（也可按 Esc 返回）"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回对话</span>
          </button>
        )}

        <span
          className="text-[13px] font-medium text-zinc-700 truncate max-w-[260px] sm:max-w-[380px]"
          title={sessionTitle || '新对话'}
        >
          {sessionTitle || '新对话'}
        </span>

        {isTracePanoramaOpen && (
          <span className="hidden md:inline-flex items-center px-2 py-0.5 rounded-full bg-zinc-100 text-[10.5px] font-medium text-zinc-500 shrink-0">
            全景轨迹
          </span>
        )}
      </div>

      {/* 右侧（位于 Windows 系统窗口控制按钮左侧）：无框幽灵动作区 */}
      <div className="flex items-center gap-1 shrink-0">
        {/* 1. 仅当检测到内核或外壳有更新时展示微蓝点胶囊，平时零视觉噪音 */}
        {hasUpdate && (
          <button
            type="button"
            onClick={() => onOpenSettings('updater')}
            className="app-no-drag inline-flex items-center gap-1.5 h-6 px-2 mr-1 rounded-full bg-blue-50 hover:bg-blue-100/80 text-blue-600 text-[11px] font-medium transition-colors cursor-pointer"
            title="检测到可用更新，点击前往软件更新中心"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0" />
            <span>有更新</span>
          </button>
        )}

        {/* 2. 右侧内置浏览器快捷开关（随时点击展开/收起） */}
        <button
          type="button"
          onClick={onToggleBrowser}
          className={`app-no-drag inline-flex items-center gap-1 h-7 px-2 rounded-md text-[12px] transition-colors cursor-pointer ${
            isBrowserOpen
              ? 'bg-zinc-100 text-zinc-900 font-medium'
              : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'
          }`}
          title={isBrowserOpen ? '收起内置浏览器' : '打开客户端内置浏览器'}
        >
          <Globe className="w-3.5 h-3.5" />
          <span>浏览器</span>
        </button>

        {/* 3. 执行轨迹面板开关（全景态点此直接退出回对话；关闭态点击始终默认进简版抽屉） */}
        <button
          type="button"
          onClick={onToggleTrace}
          className={`app-no-drag inline-flex items-center gap-1 h-7 px-2 rounded-md text-[12px] transition-colors cursor-pointer ${
            isAnyTraceActive
              ? 'bg-zinc-100 text-zinc-900 font-medium'
              : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'
          }`}
          title={
            isTracePanoramaOpen
              ? '退出全景轨迹返回对话'
              : isTraceOpen
                ? '收起执行轨迹摘要'
                : '展开执行轨迹摘要（默认简版，支持切入全景复盘）'
          }
        >
          <span className="relative inline-flex items-center">
            <Activity className="w-3.5 h-3.5" />
            {isStreaming && (
              <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
            )}
          </span>
          <span>轨迹</span>
          {traceStepCount > 0 && (
            <span className="px-1 rounded bg-zinc-200/75 text-[10px] font-mono text-zinc-700 leading-4">
              {traceStepCount}
            </span>
          )}
        </button>

        {/* 3. 会话分支树开关（仅图标） */}
        <button
          type="button"
          onClick={onToggleTree}
          className={`app-no-drag p-1.5 rounded-md transition-colors cursor-pointer ${
            isTreeOpen
              ? 'bg-zinc-100 text-zinc-900'
              : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'
          }`}
          title="会话分支树"
        >
          <GitBranch className="w-4 h-4" />
        </button>

        {/* 4. 导出 HTML（仅在已有对话消息时显示，空会话完全隐藏） */}
        {hasMessages && (
          <button
            type="button"
            onClick={onExportHtml}
            className="app-no-drag p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
            title="导出会话为 HTML"
          >
            <Download className="w-4 h-4" />
          </button>
        )}
      </div>
    </header>
  );
};
