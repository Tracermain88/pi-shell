/**
 * ============================================================
 * 【模块说明】Antigravity 2.0 风格左侧导航栏（src/components/SessionSidebar.tsx）
 * 【核心升级】
 *   1. 多工作区下拉切换面板：支持保存多个常用项目目录、一键切换、添加新目录与移出收藏。
 *   2. 会话删除与归档管理：
 *      - 每条会话悬停显示极简 `···` 菜单（重命名 / 克隆分支 / 归档 / 删除移入回收站），避免按钮堆砌；
 *      - 已归档会话自动收纳至底部极轻的 `▸ 已归档 (N)` 折叠区（不改动原始 .jsonl，随时可恢复或继续打开）。
 *   3. 保持 Antigravity 极简通顶美学与纯净单行底部「设置」入口。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  CopyPlus,
  Folder,
  FolderOpen,
  FolderPlus,
  GitFork,
  Layers,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { BridgeRuntimeInfo, NativeSessionSummary, WorkerSessionBadge } from '../types/pi';

export interface SessionSidebarProps {
  runtime: BridgeRuntimeInfo;
  /** 用户保存的多个工作区目录 */
  workspaces: string[];
  sessions: NativeSessionSummary[];
  activeSessionId?: string;
  /** 后台多会话 Worker 实时运行/完成/等待确认状态徽章 */
  workerBadges?: WorkerSessionBadge[];
  /** 是否在底部“设置”按钮右侧亮起提示小圆点 */
  showSettingsDot: boolean;
  /** 是否收起隐藏侧边栏 */
  collapsed: boolean;
  /** 侧边栏宽度（像素，支持拖拽调宽） */
  width?: number;
  /** 是否展示所有工作区的历史会话 */
  showAllWorkspaces: boolean;
  onToggleShowAll: (all: boolean) => void;
  /** 切换到列表中已有的工作区 */
  onSelectWorkspace: (dirPath: string) => void;
  /** 弹出系统选择框添加并切换到新工作区 */
  onAddWorkspace: () => void;
  /** 从多工作区收藏中移除目录（不删除本地文件夹） */
  onRemoveWorkspace: (dirPath: string) => void;
  onNewSession: () => void;
  onSelectSession: (session: NativeSessionSummary) => void;
  onCloneSession: (targetSession?: NativeSessionSummary) => void;
  onRenameSession: (name: string, targetSession?: NativeSessionSummary) => void;
  /** 归档或恢复会话 */
  onArchiveSession: (session: NativeSessionSummary, archived: boolean) => void;
  /** 删除会话（移入回收站） */
  onDeleteSession: (session: NativeSessionSummary) => void;
  onOpenSettings: (tab?: 'providers' | 'extensions' | 'updater' | 'about') => void;
  /** 是否正处于左侧「技能」管理主画布视图 */
  isSkillsViewActive?: boolean;
  /** 已发现的技能总数（用于在底部技能按钮旁轻量展示） */
  skillsCount?: number;
  /** 打开全画布「技能」管理工作台 */
  onOpenSkillsManager?: () => void;
  /** 当前工作区是否为 Git 仓库（用于显示独立 Worktree 并发新建按钮） */
  isGitRepo?: boolean;
  /** 在 D 盘独立 Git Worktree 中新建隔离并发任务 */
  onNewWorktreeSession?: () => void;
  /** 打开 Ctrl+K 全局快捷搜索面板 */
  onOpenCommandPalette?: () => void;
  /** 在外部开发工具打开当前工作区 */
  onOpenExternalTool?: (tool: 'vscode' | 'terminal' | 'explorer') => void;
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
  workspaces,
  sessions,
  activeSessionId,
  workerBadges = [],
  showSettingsDot,
  collapsed,
  width = 248,
  showAllWorkspaces,
  onToggleShowAll,
  onSelectWorkspace,
  onAddWorkspace,
  onRemoveWorkspace,
  onNewSession,
  onSelectSession,
  onCloneSession,
  onRenameSession,
  onArchiveSession,
  onDeleteSession,
  onOpenSettings,
  isSkillsViewActive = false,
  skillsCount = 0,
  onOpenSkillsManager,
  isGitRepo = false,
  onNewWorktreeSession,
  onOpenCommandPalette,
  onOpenExternalTool,
}) => {
  // 行内重命名状态
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<string>('');

  // 多工作区下拉开关
  const [isWorkspaceMenuOpen, setIsWorkspaceMenuOpen] = useState<boolean>(false);
  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);

  // 当前展开“更多操作 (`···`)”菜单的会话 ID
  const [openMenuSessionId, setOpenMenuSessionId] = useState<string | null>(null);
  const sessionListRef = useRef<HTMLDivElement | null>(null);

  // 是否展开底部“已归档”会话折叠区
  const [showArchivedGroup, setShowArchivedGroup] = useState<boolean>(false);

  // 将会话拆分为“活跃会话”与“已归档会话”
  const { activeSessions, archivedSessions } = useMemo(() => {
    const active: NativeSessionSummary[] = [];
    const archived: NativeSessionSummary[] = [];
    for (const s of sessions) {
      if (s.archived) {
        archived.push(s);
      } else {
        active.push(s);
      }
    }
    return { activeSessions: active, archivedSessions: archived };
  }, [sessions]);

  // 点击外部自动收起工作区下拉与会话操作菜单
  useEffect(() => {
    if (!isWorkspaceMenuOpen && !openMenuSessionId) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        isWorkspaceMenuOpen &&
        workspaceMenuRef.current &&
        !workspaceMenuRef.current.contains(target)
      ) {
        setIsWorkspaceMenuOpen(false);
      }
      if (openMenuSessionId) {
        const el = e.target as HTMLElement | null;
        if (!el?.closest('[data-session-menu-root="true"]')) {
          setOpenMenuSessionId(null);
        }
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isWorkspaceMenuOpen, openMenuSessionId]);

  /** 按 sessionId / 规范化文件路径索引后台并发 Worker 状态（必须在任何早退 return 之前调用，遵守 React Hooks 规则） */
  const badgeLookup = useMemo(() => {
    const byId = new Map<string, WorkerSessionBadge>();
    const byFile = new Map<string, WorkerSessionBadge>();
    for (const b of workerBadges) {
      if (b.sessionId) byId.set(b.sessionId, b);
      if (b.sessionFile) {
        byFile.set(b.sessionFile.replace(/\//g, '\\').toLowerCase(), b);
      }
    }
    return { byId, byFile };
  }, [workerBadges]);

  if (collapsed) {
    return null;
  }

  const startRowRename = (item: NativeSessionSummary) => {
    setOpenMenuSessionId(null);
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

  /** 渲染单条无框极简会话项（供活跃区与归档区复用） */
  const renderSessionRow = (item: NativeSessionSummary) => {
    const isActive = item.sessionId === activeSessionId;
    const isEditingThis = renamingId === item.sessionId;
    const isMenuOpen = openMenuSessionId === item.sessionId;
    const workerBadge =
      badgeLookup.byId.get(item.sessionId) ||
      badgeLookup.byFile.get(item.filePath.replace(/\//g, '\\').toLowerCase());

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
        data-session-menu-root="true"
        className="relative"
      >
        <div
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
              : item.archived
                ? 'text-zinc-400 hover:bg-zinc-200/35 hover:text-zinc-700'
                : 'text-zinc-600 hover:bg-zinc-200/35 hover:text-zinc-900'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {workerBadge && (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  workerBadge.status === 'running'
                    ? 'bg-blue-500 animate-pulse'
                    : workerBadge.status === 'attention'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-emerald-500'
                }`}
                title={
                  workerBadge.status === 'running'
                    ? '后台运行中'
                    : workerBadge.status === 'attention'
                      ? '等待你的确认'
                      : '后台已完成（未读）'
                }
              />
            )}
            <span className="truncate flex-1 text-left">{item.title || '新对话'}</span>
          </div>

          {/* 悬停或菜单展开时显示的极简 ··· 触发图标 */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenMenuSessionId((cur) => (cur === item.sessionId ? null : item.sessionId));
            }}
            className={`p-1 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-300/50 transition-opacity cursor-pointer shrink-0 ${
              isMenuOpen ? 'opacity-100 bg-zinc-300/50 text-zinc-800' : 'opacity-0 group-hover:opacity-100'
            }`}
            title="更多操作"
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 悬浮操作菜单：重命名 / 克隆分支 / 归档(或恢复) / 删除 */}
        {isMenuOpen && (
          <div className="pi-popover-enter absolute right-1 top-full mt-1 w-36 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-40">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                startRowRename(item);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 flex items-center gap-2 cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 text-zinc-400" />
              <span>重命名</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuSessionId(null);
                onCloneSession(item);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 flex items-center gap-2 cursor-pointer"
            >
              <CopyPlus className="w-3.5 h-3.5 text-zinc-400" />
              <span>克隆分支</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuSessionId(null);
                onArchiveSession(item, !item.archived);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] text-zinc-700 hover:bg-zinc-50 hover:text-zinc-900 flex items-center gap-2 cursor-pointer"
            >
              {item.archived ? (
                <>
                  <ArchiveRestore className="w-3.5 h-3.5 text-zinc-400" />
                  <span>取消归档</span>
                </>
              ) : (
                <>
                  <Archive className="w-3.5 h-3.5 text-zinc-400" />
                  <span>归档会话</span>
                </>
              )}
            </button>

            <div className="my-1 border-t border-zinc-100" />

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenMenuSessionId(null);
                onDeleteSession(item);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] text-red-600 hover:bg-red-50 flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>删除会话</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full bg-[#F8F9FA] border-r border-[#ECECEE] flex flex-col select-none"
    >
      {/* 1. 通顶 40px 拖拽品牌栏 */}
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

      {/* 2. 主操作区：新建对话（+ Git Worktree 隔离并发） + 多工作区下拉切换器 */}
      <div className="px-3 pt-1 pb-2 space-y-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onNewSession}
            className="flex-1 h-8 px-2.5 rounded-lg bg-white border border-zinc-200/80 shadow-2xs hover:bg-zinc-50 text-zinc-800 text-[12.5px] font-medium flex items-center gap-2 transition-all cursor-pointer min-w-0"
          >
            <Plus className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
            <span className="truncate">新建对话</span>
          </button>

          {isGitRepo && onNewWorktreeSession && (
            <button
              type="button"
              onClick={onNewWorktreeSession}
              className="h-8 w-8 rounded-lg bg-white border border-zinc-200/80 shadow-2xs hover:bg-zinc-50 text-zinc-600 hover:text-zinc-900 flex items-center justify-center transition-all cursor-pointer shrink-0"
              title="在独立 Git Worktree 中新建隔离并发任务（D 盘独立分支，不与当前目录冲突）"
            >
              <GitFork className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* 多工作区选择器与下拉浮层 */}
        <div ref={workspaceMenuRef} className="relative">
          <button
            type="button"
            onClick={() => setIsWorkspaceMenuOpen((v) => !v)}
            className={`w-full h-7 px-2 rounded-md text-[12px] flex items-center gap-2 transition-colors cursor-pointer ${
              isWorkspaceMenuOpen
                ? 'bg-[#ECEEF0] text-zinc-900'
                : 'text-zinc-600 hover:bg-[#F1F2F4] hover:text-zinc-900'
            }`}
            title={`当前工作区：${runtime.cwd}\n点击切换或管理多个工作区`}
          >
            <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <span className="truncate flex-1 text-left font-mono text-[11.5px]">
              {formatShortWorkspace(runtime.cwd)}
            </span>
            <ChevronDown
              className={`w-3 h-3 text-zinc-400 shrink-0 transition-transform ${
                isWorkspaceMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isWorkspaceMenuOpen && (
            <div className="pi-popover-enter absolute left-0 right-0 top-full mt-1 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-40">
              <div className="px-2.5 py-1 text-[10.5px] font-medium text-zinc-400">
                工作区 ({workspaces.length})
              </div>

              <div className="max-h-48 overflow-y-auto py-0.5">
                {workspaces.map((dir) => {
                  const isCurrent = dir.toLowerCase() === (runtime.cwd || '').toLowerCase();
                  return (
                    <div
                      key={dir}
                      className={`group flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] transition-colors ${
                        isCurrent ? 'bg-zinc-100/90 text-zinc-900 font-medium' : 'text-zinc-600 hover:bg-zinc-50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setIsWorkspaceMenuOpen(false);
                          if (!isCurrent) onSelectWorkspace(dir);
                        }}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                        title={dir}
                      >
                        <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        <span className="truncate font-mono text-[11.5px]">
                          {formatShortWorkspace(dir)}
                        </span>
                      </button>

                      {isCurrent ? (
                        <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveWorkspace(dir);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-zinc-400 hover:text-red-600 hover:bg-red-50 transition-opacity cursor-pointer shrink-0"
                          title="从工作区列表移除"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>

              {onOpenExternalTool && (
                <div className="mt-1 pt-1 border-t border-zinc-100 px-1.5 pb-0.5 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setIsWorkspaceMenuOpen(false);
                      onOpenExternalTool('vscode');
                    }}
                    className="flex-1 h-7 rounded-md text-[11px] text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    title="在 VS Code 中打开当前工作区"
                  >
                    <Code2 className="w-3 h-3 text-zinc-400" />
                    <span>VS Code</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsWorkspaceMenuOpen(false);
                      onOpenExternalTool('terminal');
                    }}
                    className="flex-1 h-7 rounded-md text-[11px] text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    title="在 Windows Terminal / PowerShell 中打开当前工作区"
                  >
                    <Terminal className="w-3 h-3 text-zinc-400" />
                    <span>终端</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsWorkspaceMenuOpen(false);
                      onOpenExternalTool('explorer');
                    }}
                    className="flex-1 h-7 rounded-md text-[11px] text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    title="在资源管理器中打开当前工作区"
                  >
                    <FolderOpen className="w-3 h-3 text-zinc-400" />
                    <span>目录</span>
                  </button>
                </div>
              )}

              <div className="mt-1 pt-1 border-t border-zinc-100 px-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsWorkspaceMenuOpen(false);
                    onAddWorkspace();
                  }}
                  className="w-full px-2 py-1.5 rounded-lg text-left text-[11.5px] text-zinc-600 hover:text-zinc-900 hover:bg-zinc-50 flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-zinc-400" />
                  <span>添加工作区文件夹…</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3. 会话列表区：活跃会话 + 按需折叠的已归档区 */}
      <div className="flex-1 min-h-0 flex flex-col pt-2">
        <div className="px-3.5 pb-1.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-zinc-400">会话</span>
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                className="p-0.5 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/60 transition-colors cursor-pointer"
                title="搜索历史会话与快捷指令 (Ctrl+K)"
              >
                <Search className="w-3 h-3" />
              </button>
            )}
          </div>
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

        <div ref={sessionListRef} className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
          {activeSessions.length === 0 ? (
            <div className="px-2 py-2.5 text-[12px] text-zinc-400">暂无历史对话</div>
          ) : (
            activeSessions.map(renderSessionRow)
          )}

          {/* 仅当存在已归档会话时，展示极简轻盈的归档折叠区 */}
          {archivedSessions.length > 0 && (
            <div className="pt-3 mt-2 border-t border-[#ECECEE]/80">
              <button
                type="button"
                onClick={() => setShowArchivedGroup((v) => !v)}
                className="w-full px-2 py-1 flex items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-600 transition-colors cursor-pointer"
              >
                {showArchivedGroup ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronRight className="w-3 h-3" />
                )}
                <Archive className="w-3 h-3" />
                <span>已归档 ({archivedSessions.length})</span>
              </button>

              {showArchivedGroup && (
                <div className="mt-0.5 space-y-0.5">
                  {archivedSessions.map(renderSessionRow)}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 4. 侧栏底部：完整「技能」管理入口 + 纯净「设置」入口 */}
      <div className="p-2 border-t border-[#ECECEE] space-y-0.5">
        {onOpenSkillsManager && (
          <button
            type="button"
            data-sidebar-skills-btn="true"
            onClick={onOpenSkillsManager}
            className={`w-full h-8 px-2.5 rounded-lg text-[12.5px] flex items-center justify-between transition-colors cursor-pointer ${
              isSkillsViewActive
                ? 'bg-[#EAECEF] text-[#18181B] font-medium'
                : 'text-zinc-600 hover:bg-zinc-200/45 hover:text-zinc-900'
            }`}
            title="管理本地、跨 Agent 共享库与 Git 技能（Skill 技能库）"
          >
            <span className="inline-flex items-center gap-2">
              <Layers className="w-3.5 h-3.5 text-zinc-500" />
              <span>技能</span>
            </span>
            {skillsCount > 0 && (
              <span className="text-[10.5px] font-mono tabular-nums text-zinc-400">
                {skillsCount}
              </span>
            )}
          </button>
        )}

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
