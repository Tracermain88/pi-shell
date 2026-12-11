/**
 * ============================================================
 * 【模块说明】左侧原生工作区与会话导航栏（src/components/SessionSidebar.tsx）
 * 【核心原则与视觉升级】
 *   1. 所有历史会话 100% 直接扫描自 Pi 原生目录 `PI_CODING_AGENT_DIR/sessions/*.jsonl`，
 *      零私有数据库，与终端命令行 `pi` 完全互通。
 *   2. 支持优雅折叠隐藏（`collapsed`），一键释放沉浸式大屏工作空间。
 *   3. 顶部品牌栏采用 48px（h-12）与右侧主顶栏 `TopHeader` 像素级齐平分割线，层次干净利落。
 *   4. 底部升级为精致的「模型与设置」快捷卡片入口，一键呼出可视化小卡片设置中心，
 *      并透明展示 D 盘原生数据目录（支持点击直接在 Windows 资源管理器中打开）。
 * ============================================================
 */
import React, { useState } from 'react';
import {
  Check,
  CopyPlus,
  Edit3,
  ExternalLink,
  FolderOpen,
  MessageSquare,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  TerminalSquare,
  X,
} from 'lucide-react';
import type { BridgeRuntimeInfo, NativeSessionSummary } from '../types/pi';

export interface SessionSidebarProps {
  runtime: BridgeRuntimeInfo;
  sessions: NativeSessionSummary[];
  activeSessionId?: string;
  activeSessionName?: string;
  /** 当前已就绪的可用模型数量（用于在底部设置入口展示温和的状态提示） */
  modelCount: number;
  /** 是否折叠隐藏整个侧边栏 */
  collapsed: boolean;
  showAllWorkspaces: boolean;
  onToggleShowAll: (all: boolean) => void;
  onPickWorkspace: () => void;
  onNewSession: () => void;
  onSelectSession: (session: NativeSessionSummary) => void;
  onRefreshSessions: () => void;
  onCloneSession: () => void;
  onRenameSession: (name: string) => void;
  /** 打开可视化模型与设置中心 */
  onOpenSettings: (tab?: 'providers' | 'updater' | 'about') => void;
}

/** 把绝对路径缩略为末尾两级目录，保持侧栏排版清爽不拥挤 */
function shortenPath(fullPath: string): string {
  if (!fullPath) return '未选择目录';
  const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join('/')}`;
}

/** 格式化友好相对时间（如 刚刚 / 12分钟前 / 12-11） */
function formatShortTime(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const SessionSidebar: React.FC<SessionSidebarProps> = ({
  runtime,
  sessions,
  activeSessionId,
  activeSessionName,
  modelCount,
  collapsed,
  showAllWorkspaces,
  onToggleShowAll,
  onPickWorkspace,
  onNewSession,
  onSelectSession,
  onRefreshSessions,
  onCloneSession,
  onRenameSession,
  onOpenSettings,
}) => {
  // 重命名当前会话的内联编辑态
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

  if (collapsed) {
    return null;
  }

  const startRename = () => {
    setRenameDraft(activeSessionName || '');
    setIsRenaming(true);
  };

  const commitRename = () => {
    const trimmed = renameDraft.trim();
    if (trimmed) {
      onRenameSession(trimmed);
    }
    setIsRenaming(false);
  };

  const handleOpenAgentDir = () => {
    if (window.piShell?.openPathInExplorer && runtime.agentDir) {
      void window.piShell.openPathInExplorer(runtime.agentDir);
    }
  };

  return (
    <aside className="w-64 shrink-0 h-full bg-[#F8F8F6] border-r border-[#EAEAE6] flex flex-col justify-between select-none">
      {/* 1. 顶部品牌栏：固定 h-12 与右侧 TopHeader 底边 1px 细线完美齐平 */}
      <div>
        <div className="h-12 px-3.5 border-b border-[#EAEAE6] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-6 h-6 rounded-lg bg-[#18181B] text-white flex items-center justify-center font-mono text-xs font-bold shadow-2xs">
              π
            </div>
            <div className="flex items-baseline gap-1.5">
              <h1 className="text-[13.5px] font-semibold tracking-tight text-[#18181B]">
                Pi Shell
              </h1>
              <span className="text-[10px] font-medium text-[#8E8E93]">Native</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onRefreshSessions}
            className="p-1.5 rounded-lg text-[#787774] hover:bg-[#EAEAE6] hover:text-[#18181B] transition-colors cursor-pointer"
            title="重新扫描磁盘原生 .jsonl 会话"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 2. 工作区目录卡片 + 核心会话操作组 */}
        <div className="p-3 space-y-2.5 border-b border-[#EAEAE6]">
          <button
            type="button"
            onClick={onPickWorkspace}
            className="w-full px-2.5 py-2 rounded-xl bg-white border border-[#E6E6E2] hover:border-[#CFCFCB] shadow-2xs flex items-center gap-2.5 text-left transition-all cursor-pointer"
            title={`当前工作区：${runtime.cwd}\n点击切换项目文件夹`}
          >
            <div className="w-7 h-7 rounded-lg bg-[#F6F6F4] border border-[#EAEAE6] flex items-center justify-center shrink-0">
              <FolderOpen className="w-3.5 h-3.5 text-[#52525B]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[10px] text-[#8E8E93] leading-tight">当前工作区</div>
              <div className="text-xs font-medium text-[#18181B] truncate mt-0.5">
                {shortenPath(runtime.cwd)}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onNewSession}
              className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-xl bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] shadow-2xs transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新建会话
            </button>

            <button
              type="button"
              onClick={onCloneSession}
              className="h-8 w-8 inline-flex items-center justify-center rounded-xl bg-white border border-[#E6E6E2] text-[#57585A] hover:bg-[#EFEFED] hover:text-[#18181B] transition-colors cursor-pointer"
              title="克隆当前会话活跃分支（原生 clone）"
            >
              <CopyPlus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={startRename}
              className="h-8 w-8 inline-flex items-center justify-center rounded-xl bg-white border border-[#E6E6E2] text-[#57585A] hover:bg-[#EFEFED] hover:text-[#18181B] transition-colors cursor-pointer"
              title="重命名当前会话（原生 set_session_name）"
            >
              <Edit3 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 内联重命名输入框 */}
          {isRenaming && (
            <div className="flex items-center gap-1 bg-white border border-[#18181B] rounded-xl px-2.5 py-1.5 shadow-2xs">
              <input
                type="text"
                value={renameDraft}
                autoFocus
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename();
                  if (e.key === 'Escape') setIsRenaming(false);
                }}
                placeholder="输入新会话名称..."
                className="flex-1 min-w-0 text-xs text-[#18181B] focus:outline-none"
              />
              <button
                type="button"
                onClick={commitRename}
                className="p-0.5 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
                title="确认保存"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsRenaming(false)}
                className="p-0.5 text-[#787774] hover:bg-[#F3F3F0] rounded cursor-pointer"
                title="取消"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 3. 中间区域：原生磁盘 .jsonl 会话列表 */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="px-3.5 pt-2.5 pb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#8E8E93]">
            历史会话 ({sessions.length})
          </span>
          <div className="flex items-center rounded-lg bg-[#EAEAE6]/80 p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => onToggleShowAll(false)}
              className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                !showAllWorkspaces
                  ? 'bg-white text-[#18181B] font-medium shadow-2xs'
                  : 'text-[#64666A] hover:text-[#18181B]'
              }`}
            >
              本目录
            </button>
            <button
              type="button"
              onClick={() => onToggleShowAll(true)}
              className={`px-2 py-0.5 rounded-md transition-all cursor-pointer ${
                showAllWorkspaces
                  ? 'bg-white text-[#18181B] font-medium shadow-2xs'
                  : 'text-[#64666A] hover:text-[#18181B]'
              }`}
            >
              全部
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
          {sessions.length === 0 ? (
            <div className="px-4 py-8 text-center space-y-1.5">
              <div className="w-8 h-8 rounded-xl bg-white border border-[#EAEAE6] flex items-center justify-center mx-auto shadow-2xs">
                <TerminalSquare className="w-4 h-4 text-[#9B9A97]" />
              </div>
              <p className="text-xs font-medium text-[#64666A] pt-1">暂无会话记录</p>
              <p className="text-[10.5px] text-[#9B9A97] leading-relaxed">
                发出首条消息后，Pi 将自动在原生目录写入{' '}
                <code className="px-1 py-0.5 rounded bg-white border border-[#EAEAE6] font-mono text-[10px] text-[#64666A]">
                  .jsonl
                </code>{' '}
                会话树
              </p>
            </div>
          ) : (
            sessions.map((item) => {
              const isActive = item.sessionId === activeSessionId;
              return (
                <button
                  key={item.filePath}
                  type="button"
                  onClick={() => onSelectSession(item)}
                  className={`w-full px-2.5 py-2 rounded-xl text-left transition-all cursor-pointer ${
                    isActive
                      ? 'bg-white border border-[#E5E5E0] text-[#18181B] shadow-2xs'
                      : 'border border-transparent text-[#52525B] hover:bg-[#EFEFED]/80 hover:text-[#18181B]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <MessageSquare
                      className={`w-3.5 h-3.5 shrink-0 ${
                        isActive ? 'text-[#18181B]' : 'text-[#9B9A97]'
                      }`}
                    />
                    <span className="text-xs font-medium truncate flex-1">{item.title}</span>
                  </div>
                  <div className="mt-1 pl-5 flex items-center justify-between text-[10px] text-[#8E8E93]">
                    <span className="truncate max-w-[130px] font-mono">
                      {shortenPath(item.cwd)}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatShortTime(item.updatedAt)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 4. 底部区域：可视化模型与设置快捷入口 + 原生数据目录透明指示 */}
      <div className="p-3 border-t border-[#EAEAE6] space-y-2 bg-[#F8F8F6]">
        <button
          type="button"
          onClick={() => onOpenSettings('providers')}
          className="w-full px-2.5 py-2 rounded-xl bg-white hover:bg-[#F3F3F0] border border-[#E6E6E2] hover:border-[#D4D4CE] shadow-2xs flex items-center justify-between gap-2 text-left transition-all cursor-pointer"
          title="打开设置中心：可视化配置订阅账号、API Key、本地模型与一键更新 Pi"
        >
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded-lg bg-[#F6F6F4] border border-[#EAEAE6] flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#18181B]" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#18181B] leading-tight">模型与设置</div>
              <div className="text-[10px] text-[#8E8E93] truncate mt-0.5">
                {modelCount > 0 ? `已就绪 ${modelCount} 个可用模型` : '订阅登录 · API Key · 更新'}
              </div>
            </div>
          </div>

          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              modelCount > 0 ? 'bg-emerald-500' : 'bg-amber-400'
            }`}
          />
        </button>

        <button
          type="button"
          onClick={handleOpenAgentDir}
          className="w-full px-1 flex items-center justify-between gap-1 text-[10px] text-[#8E8E93] hover:text-[#52525B] transition-colors cursor-pointer"
          title={`原生数据目录（零 C 盘污染）：${runtime.agentDir}\n点击在资源管理器中打开`}
        >
          <span className="truncate font-mono">目录: {shortenPath(runtime.agentDir)}</span>
          <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" />
        </button>
      </div>
    </aside>
  );
};
