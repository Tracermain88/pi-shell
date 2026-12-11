/**
 * ============================================================
 * 【模块说明】左侧原生工作区与会话树导航栏（SessionSidebar）
 * 【核心原则】
 *   所有历史会话直接读取自 Pi 原生目录 PI_CODING_AGENT_DIR/sessions/*.jsonl，
 *   绝不自建私有数据库，保证与命令行 `pi` 100% 互通。
 * 【主要能力】
 *   1. 显示并一键切换本地项目工作目录（弹出系统原生文件夹选择框）
 *   2. 新建会话（new_session）、克隆当前分支（clone）、重命名当前会话（set_session_name）
 *   3. 在「当前目录」与「全部目录」原生会话之间自由切换（switch_session）
 *   4. 底部展示 Pi 原生数据目录，并提供一键打开终端跑 `pi auth login` 登录模型的入口
 * ============================================================
 */
import React, { useState } from 'react';
import {
  FolderOpen,
  Plus,
  RefreshCw,
  MessageSquare,
  CopyPlus,
  Edit3,
  Check,
  X,
  KeyRound,
  TerminalSquare,
} from 'lucide-react';
import type { BridgeRuntimeInfo, NativeSessionSummary } from '../types/pi';

interface SessionSidebarProps {
  runtime: BridgeRuntimeInfo;
  sessions: NativeSessionSummary[];
  activeSessionId?: string;
  activeSessionName?: string;
  showAllWorkspaces: boolean;
  onToggleShowAll: (all: boolean) => void;
  onPickWorkspace: () => void;
  onNewSession: () => void;
  onSelectSession: (session: NativeSessionSummary) => void;
  onRefreshSessions: () => void;
  onCloneSession: () => void;
  onRenameSession: (name: string) => void;
  onOpenAuthTerminal: () => void;
}

/** 把绝对路径缩略为最后两级，方便侧边栏清爽展示 */
function shortenPath(fullPath: string): string {
  if (!fullPath) return '未选择目录';
  const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join('/')}`;
}

/** 格式化相对时间（如 刚刚 / 12分钟前 / 12-11） */
function formatShortTime(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${d.getDate()}`;
}

export const SessionSidebar: React.FC<SessionSidebarProps> = ({
  runtime,
  sessions,
  activeSessionId,
  activeSessionName,
  showAllWorkspaces,
  onToggleShowAll,
  onPickWorkspace,
  onNewSession,
  onSelectSession,
  onRefreshSessions,
  onCloneSession,
  onRenameSession,
  onOpenAuthTerminal,
}) => {
  // 是否处于重命名当前会话的小输入框态
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');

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

  return (
    <aside className="w-64 shrink-0 h-full bg-[#F7F7F5] border-r border-[#E5E5E3] flex flex-col justify-between select-none">
      {/* 顶部区域：品牌 + 工作区切换 + 新建会话 */}
      <div className="p-3.5 space-y-3 border-b border-[#E5E5E3]">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-[#1F2328] text-white flex items-center justify-center font-mono text-xs font-bold">
              π
            </div>
            <div>
              <h1 className="text-[14px] font-semibold text-[#1F2328] leading-tight">Pi Shell</h1>
              <p className="text-[10px] text-[#787774]">纯原生 RPC 桌面壳子</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onRefreshSessions}
            className="p-1.5 rounded-md text-[#6B6F76] hover:bg-[#EAEAE6] hover:text-[#1F2328] cursor-pointer"
            title="重新扫描磁盘原生会话"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 当前工作区目录选择器 */}
        <button
          type="button"
          onClick={onPickWorkspace}
          className="w-full px-2.5 py-2 rounded-lg bg-white border border-[#E5E5E3] hover:border-[#C5C5C0] flex items-center gap-2 text-left transition-colors cursor-pointer"
          title={`当前工作区：${runtime.cwd}\n点击切换项目文件夹`}
        >
          <FolderOpen className="w-3.5 h-3.5 text-[#57606A] shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-[10px] text-[#9B9A97]">当前工作区目录</div>
            <div className="text-xs font-medium text-[#1F2328] truncate">
              {shortenPath(runtime.cwd)}
            </div>
          </div>
        </button>

        {/* 核心会话操作按钮 */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onNewSession}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1F2328] text-white text-xs font-medium hover:bg-[#32383F] transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            新建会话
          </button>

          <button
            type="button"
            onClick={onCloneSession}
            className="p-1.5 rounded-lg bg-white border border-[#E5E5E3] text-[#57606A] hover:bg-[#EFEFED] hover:text-[#1F2328] cursor-pointer"
            title="克隆当前会话分支（原生 clone）"
          >
            <CopyPlus className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={startRename}
            className="p-1.5 rounded-lg bg-white border border-[#E5E5E3] text-[#57606A] hover:bg-[#EFEFED] hover:text-[#1F2328] cursor-pointer"
            title="重命名当前会话（原生 /name）"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 重命名内联输入框 */}
        {isRenaming && (
          <div className="flex items-center gap-1 bg-white border border-[#1F2328] rounded-lg px-2 py-1">
            <input
              type="text"
              value={renameDraft}
              autoFocus
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setIsRenaming(false);
              }}
              placeholder="输入会话名称..."
              className="flex-1 min-w-0 text-xs text-[#1F2328] focus:outline-none"
            />
            <button
              type="button"
              onClick={commitRename}
              className="p-0.5 text-emerald-700 hover:bg-emerald-50 rounded cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setIsRenaming(false)}
              className="p-0.5 text-[#787774] hover:bg-[#F7F7F5] rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* 中间区域：原生磁盘 .jsonl 会话列表 */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="px-3.5 pt-2.5 pb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-medium text-[#9B9A97]">
            原生会话 ({sessions.length})
          </span>
          <div className="flex items-center rounded-md bg-[#EAEAE6] p-0.5 text-[10px]">
            <button
              type="button"
              onClick={() => onToggleShowAll(false)}
              className={`px-1.5 py-0.5 rounded cursor-pointer ${
                !showAllWorkspaces ? 'bg-white text-[#1F2328] font-medium' : 'text-[#6B6F76]'
              }`}
            >
              本目录
            </button>
            <button
              type="button"
              onClick={() => onToggleShowAll(true)}
              className={`px-1.5 py-0.5 rounded cursor-pointer ${
                showAllWorkspaces ? 'bg-white text-[#1F2328] font-medium' : 'text-[#6B6F76]'
              }`}
            >
              全部
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
          {sessions.length === 0 ? (
            <div className="px-3 py-8 text-center space-y-1.5">
              <TerminalSquare className="w-5 h-5 mx-auto text-[#B8B7B3]" />
              <p className="text-xs text-[#787774]">暂无磁盘会话记录</p>
              <p className="text-[10px] text-[#9B9A97] leading-relaxed">
                发出第一条消息后，Pi 会自动在 D 盘原生目录写入 `.jsonl` 会话树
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
                  className={`w-full px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#EAEAE6] text-[#1F2328]'
                      : 'text-[#52565B] hover:bg-[#EFEFED] hover:text-[#1F2328]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <MessageSquare className="w-3 h-3 text-[#9B9A97] shrink-0" />
                    <span className="text-xs font-medium truncate flex-1">{item.title}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-[#9B9A97]">
                    <span className="truncate max-w-[130px]">{shortenPath(item.cwd)}</span>
                    <span className="shrink-0">{formatShortTime(item.updatedAt)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 底部区域：原生登录向导 + D 盘数据目录明示 */}
      <div className="p-3 border-t border-[#E5E5E3] space-y-2 bg-[#F7F7F5]">
        <button
          type="button"
          onClick={onOpenAuthTerminal}
          className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E5E3] hover:bg-[#EFEFED] text-xs font-medium text-[#1F2328] transition-colors cursor-pointer"
          title="弹出终端运行 Pi 官方原生登录向导 pi auth login（不私存任何 API 密钥）"
        >
          <KeyRound className="w-3.5 h-3.5 text-[#57606A]" />
          原生账号登录 (pi auth)
        </button>

        <div className="px-1 text-[10px] text-[#9B9A97] truncate" title={runtime.agentDir}>
          数据目录：{runtime.agentDir}
        </div>
      </div>
    </aside>
  );
};
