/**
 * ============================================================
 * 【模块说明】Antigravity 2.0 风格左侧导航栏（src/components/SessionSidebar.tsx）
 * 【设计规范】
 *   1. 通顶式 248px 极淡暖冷灰侧边栏（#F8F9FA），细微分割线（#ECECEE）。
 *   2. 顶部 40px（h-10）区域具备 .app-drag 原生窗口拖拽能力，仅放置精致小号 π 标识与“Pi Shell”字样。
 *   3. 主操作区采用轻盈单行“+ 新建对话”按钮与清爽的工作区文件夹选择器。
 *   4. 历史会话列表采用无边框纯净单行条目，悬停时右侧浮现极轻的“重命名”与“克隆”小图标；
 *      空列表仅保留极淡的一行“暂无历史对话”。
 *   5. 底部仅保留干净利落的一行“设置”按钮（未配置模型或有更新时亮起极小圆点，无冗余说明文字）。
 * ============================================================
 */
import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  CopyPlus,
  Folder,
  Pencil,
  Plus,
  Settings,
  X,
} from 'lucide-react';
import type { BridgeRuntimeInfo, NativeSessionSummary } from '../types/pi';

export interface SessionSidebarProps {
  runtime: BridgeRuntimeInfo;
  sessions: NativeSessionSummary[];
  activeSessionId?: string;
  /** 是否在底部“设置”按钮右侧亮起提示小圆点（如尚未配置可用模型或检测到软件更新） */
  showSettingsDot: boolean;
  /** 是否收起隐藏侧边栏 */
  collapsed: boolean;
  /** 是否展示所有工作区的历史会话 */
  showAllWorkspaces: boolean;
  onToggleShowAll: (all: boolean) => void;
  onPickWorkspace: () => void;
  onNewSession: () => void;
  onSelectSession: (session: NativeSessionSummary) => void;
  onCloneSession: (targetSession?: NativeSessionSummary) => void;
  onRenameSession: (name: string, targetSession?: NativeSessionSummary) => void;
  onOpenSettings: (tab?: 'providers' | 'updater' | 'about') => void;
}

/** 将工作区路径格式化为简短清爽的显示文本（如 D:\aiwork 或末尾两级目录） */
function formatShortWorkspace(fullPath: string): string {
  if (!fullPath) return '选择工作区';
  const normalized = fullPath.replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = normalized.split('\\').filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `${parts[0]}\\…\\${parts[parts.length - 1]}`;
}

export const SessionSidebar: React.FC<SessionSidebarProps> = ({
  runtime,
  sessions,
  activeSessionId,
  showSettingsDot,
  collapsed,
  showAllWorkspaces,
  onToggleShowAll,
  onPickWorkspace,
  onNewSession,
  onSelectSession,
  onCloneSession,
  onRenameSession,
  onOpenSettings,
}) => {
  // 当前正在行内重命名的会话 ID 与草稿文字
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<string>('');

  if (collapsed) {
    return null;
  }

  const startRowRename = (e: React.MouseEvent, item: NativeSessionSummary) => {
    e.stopPropagation();
    setRenamingId(item.sessionId);
    setRenameDraft(item.title || '');
  };

  const commitRowRename = (item: NativeSessionSummary) => {
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== item.title) {
      onRenameSession(trimmed, item);
    }
    setRenamingId(null);
  };

  const handleRowClone = (e: React.MouseEvent, item: NativeSessionSummary) => {
    e.stopPropagation();
    onCloneSession(item);
  };

  return (
    <aside className="w-[248px] shrink-0 h-full bg-[#F8F9FA] border-r border-[#ECECEE] flex flex-col select-none">
      {/* 1. 通顶 40px 拖拽品牌栏：精致小号 π + Pi Shell 纯净字样 */}
      <div className="app-drag h-10 shrink-0 px-3.5 flex items-center">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded-md bg-[#18181B] text-white flex items-center justify-center font-mono text-[11px] font-semibold">
            π
          </div>
          <span className="text-[13px] font-semibold tracking-tight text-[#18181B]">
            Pi Shell
          </span>
        </div>
      </div>

      {/* 2. 主操作区：轻盈的“+ 新建对话”按钮 + 清爽单行工作区选择器 */}
      <div className="px-3 pt-1 pb-2 space-y-1.5">
        <button
          type="button"
          onClick={onNewSession}
          className="w-full h-8 px-2.5 rounded-lg bg-white border border-zinc-200/80 shadow-2xs hover:bg-zinc-50 text-zinc-800 text-[12.5px] font-medium flex items-center gap-2 transition-all cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span>新建对话</span>
        </button>

        <button
          type="button"
          onClick={onPickWorkspace}
          className="w-full h-7 px-2 rounded-md text-zinc-600 hover:bg-[#F1F2F4] hover:text-zinc-900 text-[12px] flex items-center gap-2 transition-colors cursor-pointer"
          title={`当前工作区：${runtime.cwd}\n点击切换工作区文件夹`}
        >
          <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="truncate flex-1 text-left font-mono text-[11.5px]">
            {formatShortWorkspace(runtime.cwd)}
          </span>
          <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
        </button>
      </div>

      {/* 3. 会话列表区：极简小标题 + 无框单行历史对话条目 */}
      <div className="flex-1 min-h-0 flex flex-col pt-2">
        <div className="px-3.5 pb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-zinc-400">会话</span>
          <div className="flex items-center gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => onToggleShowAll(false)}
              className={`transition-colors cursor-pointer ${
                !showAllWorkspaces
                  ? 'text-zinc-800 font-medium'
                  : 'text-zinc-400 hover:text-zinc-600'
              }`}
            >
              当前
            </button>
            <span className="text-zinc-300">/</span>
            <button
              type="button"
              onClick={() => onToggleShowAll(true)}
              className={`transition-colors cursor-pointer ${
                showAllWorkspaces
                  ? 'text-zinc-800 font-medium'
                  : 'text-zinc-400 hover:text-zinc-600'
              }`}
            >
              全部
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
          {sessions.length === 0 ? (
            <div className="px-2 py-2.5 text-[12px] text-zinc-400">暂无历史对话</div>
          ) : (
            sessions.map((item) => {
              const isActive = item.sessionId === activeSessionId;
              const isEditingThis = renamingId === item.sessionId;

              if (isEditingThis) {
                return (
                  <div
                    key={item.filePath}
                    className="h-8 px-2 rounded-lg bg-white border border-zinc-300 flex items-center gap-1"
                  >
                    <input
                      type="text"
                      value={renameDraft}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRowRename(item);
                        if (e.key === 'Escape') setRenamingId(null);
                      }}
                      className="flex-1 min-w-0 text-[12px] text-zinc-900 bg-transparent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => commitRowRename(item)}
                      className="p-0.5 rounded text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 cursor-pointer"
                      title="确认"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenamingId(null)}
                      className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 cursor-pointer"
                      title="取消"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              }

              return (
                <div
                  key={item.filePath}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectSession(item)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectSession(item);
                    }
                  }}
                  title={item.title}
                  className={`group w-full h-8 px-2.5 rounded-lg flex items-center justify-between gap-1.5 text-[12.5px] transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-zinc-200/65 text-zinc-900 font-medium'
                      : 'text-zinc-600 hover:bg-zinc-200/35 hover:text-zinc-900'
                  }`}
                >
                  <span className="truncate flex-1 text-left">{item.title || '新对话'}</span>

                  {/* 鼠标悬停时右侧轻巧浮现的“重命名”与“克隆”微图标 */}
                  <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 transition-opacity">
                    <button
                      type="button"
                      onClick={(e) => startRowRename(e, item)}
                      className="p-1 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-300/50 transition-colors cursor-pointer"
                      title="重命名"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleRowClone(e, item)}
                      className="p-1 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-300/50 transition-colors cursor-pointer"
                      title="克隆分支"
                    >
                      <CopyPlus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 4. 侧栏底部：干净纯粹的单行“设置”入口 */}
      <div className="p-2 border-t border-[#ECECEE]">
        <button
          type="button"
          onClick={() => onOpenSettings('providers')}
          className="w-full h-8 px-2.5 rounded-lg text-[12.5px] text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900 flex items-center justify-between transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <Settings className="w-3.5 h-3.5 text-zinc-500" />
            <span>设置</span>
          </span>

          {showSettingsDot && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-blue-500 shrink-0"
              aria-label="需要关注或有更新"
            />
          )}
        </button>
      </div>
    </aside>
  );
};
