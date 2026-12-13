/**
 * ============================================================
 * 【模块说明】工作区 Git 改动总览与单文件 Diff 复核抽屉（src/components/GitChangesDrawer.tsx）
 * 【设计美学】
 *   延续 Antigravity 2.0 / Linear 极简扁平语言：
 *   - 40px 扁平顶栏（分支标 + 改动文件数 + 总增删行数 + 刷新/关闭）；
 *   - 上半区：紧凑扁平文件清单（2px 左侧深色选中条 + 增删行统计 + 预览文件 + 内联二次确认安全撤销）；
 *   - 下半区：带双列行号的清晰红绿行级 Diff 视图（支持大文件截断保护与二进制提示）；
 *   - 底栏：极简本地提交条（仅执行本地 `git commit`，绝不擅自 push 到远程）。
 * ============================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Eye,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Loader2,
  RefreshCw,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  GitChangedFile,
  GitFileChangeKind,
  GitFileDiffResult,
  GitWorkspaceStatus,
  GitWorktreeInfo,
} from '../types/pi';

export interface GitChangesDrawerProps {
  isOpen: boolean;
  width?: number;
  cwd: string;
  /** 由外部（如 App.tsx）传入的当前工作区 Git 状态 */
  status: GitWorkspaceStatus | null;
  isLoadingStatus?: boolean;
  onRefresh: () => void;
  onClose: () => void;
  onPreviewFile: (filePath: string) => void;
  onNotify?: (message: string, type?: 'info' | 'warning' | 'error') => void;
  /** 若当前工作区为 Pi 管理的隔离 Git Worktree，提供一键本地合并与清理 */
  worktreeInfo?: GitWorktreeInfo | null;
  onMergeWorktree?: () => void;
  onRemoveWorktree?: () => void;
  onOpenExternalTool?: (tool: 'vscode' | 'terminal' | 'explorer') => void;
}

function getStatusBadge(kind: GitFileChangeKind): { letter: string; cls: string; label: string } {
  switch (kind) {
    case 'modified':
      return { letter: 'M', cls: 'text-amber-700 bg-amber-50', label: '已修改' };
    case 'added':
      return { letter: 'A', cls: 'text-emerald-700 bg-emerald-50', label: '已新增' };
    case 'untracked':
      return { letter: 'U', cls: 'text-emerald-700 bg-emerald-50', label: '新建文件' };
    case 'deleted':
      return { letter: 'D', cls: 'text-rose-700 bg-rose-50', label: '已删除' };
    case 'renamed':
      return { letter: 'R', cls: 'text-blue-700 bg-blue-50', label: '已重命名' };
  }
}

export const GitChangesDrawer: React.FC<GitChangesDrawerProps> = ({
  isOpen,
  width = 540,
  cwd,
  status,
  isLoadingStatus = false,
  onRefresh,
  onClose,
  onPreviewFile,
  onNotify,
  worktreeInfo = null,
  onMergeWorktree,
  onRemoveWorktree,
  onOpenExternalTool,
}) => {
  const [selectedRelPath, setSelectedRelPath] = useState<string | null>(null);
  const [diffResult, setDiffResult] = useState<GitFileDiffResult | null>(null);
  const [isLoadingDiff, setIsLoadingDiff] = useState(false);
  const [confirmDiscardPath, setConfirmDiscardPath] = useState<string | null>(null);
  const [confirmRemoveWorktree, setConfirmRemoveWorktree] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [isCommitting, setIsCommitting] = useState(false);
  const diffReqSeqRef = useRef(0);

  const files = status?.files || [];
  const selectedFile: GitChangedFile | null =
    files.find((f) => f.relPath === selectedRelPath) || files[0] || null;

  // 选中文件变化或刷新时拉取最新行级 Diff（递增序号彻底防异步乱序覆盖）
  const loadDiff = useCallback(
    async (file: GitChangedFile | null) => {
      const reqSeq = ++diffReqSeqRef.current;
      if (!file || !window.piShell?.getGitFileDiff) {
        setDiffResult(null);
        return;
      }
      setIsLoadingDiff(true);
      try {
        const res = await window.piShell.getGitFileDiff(
          file.relPath,
          file.status,
          cwd,
          file.oldPath
        );
        if (reqSeq !== diffReqSeqRef.current) return;
        setDiffResult(res);
      } catch (err) {
        if (reqSeq !== diffReqSeqRef.current) return;
        setDiffResult({
          ok: false,
          relPath: file.relPath,
          absPath: file.absPath,
          status: file.status,
          added: 0,
          removed: 0,
          lines: [],
          error: err instanceof Error ? err.message : '读取 Diff 失败',
        });
      } finally {
        if (reqSeq === diffReqSeqRef.current) {
          setIsLoadingDiff(false);
        }
      }
    },
    [cwd]
  );

  useEffect(() => {
    if (!isOpen) return;
    if (selectedFile) {
      setSelectedRelPath(selectedFile.relPath);
      void loadDiff(selectedFile);
    } else {
      setSelectedRelPath(null);
      setDiffResult(null);
    }
  }, [isOpen, selectedFile?.relPath, status, loadDiff]);

  const handleConfirmDiscard = async (file: GitChangedFile) => {
    if (!window.piShell?.discardGitFile) return;
    setIsDiscarding(true);
    try {
      const res = await window.piShell.discardGitFile(
        file.relPath,
        file.status,
        cwd,
        file.oldPath
      );
      if (res.success) {
        setConfirmDiscardPath(null);
        onNotify?.(
          file.status === 'untracked' || file.status === 'added'
            ? `已将新建文件 ${file.basename} 移入回收站`
            : `已还原 ${file.basename} 的本地修改`,
          'info'
        );
        onRefresh();
      } else {
        onNotify?.(res.error || '撤销失败', 'error');
      }
    } finally {
      setIsDiscarding(false);
    }
  };

  const handleLocalCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    const msg = commitMessage.trim();
    if (!msg || !window.piShell?.commitGitChanges) return;
    setIsCommitting(true);
    try {
      const res = await window.piShell.commitGitChanges(msg, cwd);
      if (res.success) {
        setCommitMessage('');
        onNotify?.(
          res.commitHash ? `已本地提交（${res.commitHash}）` : '已本地提交全部改动',
          'info'
        );
        onRefresh();
      } else {
        onNotify?.(res.error || '本地提交失败', 'error');
      }
    } finally {
      setIsCommitting(false);
    }
  };

  if (!isOpen) return null;

  const clampedWidth =
    typeof window !== 'undefined' && window.innerWidth > 900
      ? Math.min(width, Math.max(360, window.innerWidth - 520))
      : width;

  return (
    <aside
      style={{ width: `${clampedWidth}px` }}
      className="flex shrink-0 h-full border-l border-[#ECECEE] bg-white flex-col overflow-hidden"
    >
      {/* ==================== 1. 40px 扁平顶栏 ==================== */}
      <div className="h-10 px-3.5 border-b border-[#ECECEE] bg-white flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <FileDiff className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          <span className="text-[12.5px] font-medium text-zinc-900 shrink-0">工作区改动</span>
          {status?.isGitRepo && status.branch && (
            <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded bg-[#F4F4F5] text-[10.5px] font-mono text-zinc-600 truncate max-w-[110px]">
              <GitBranch className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
              <span className="truncate">{status.branch}</span>
            </span>
          )}
          {status?.isGitRepo && files.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums shrink-0">
              <span className="text-emerald-600">+{status.totalAdded}</span>
              <span className="text-rose-500">-{status.totalRemoved}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onOpenExternalTool && (
            <button
              type="button"
              onClick={() => onOpenExternalTool('vscode')}
              className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
              title="在 VS Code 中打开当前工作区"
            >
              <Code2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
            title="刷新工作区改动状态"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatus ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 transition-colors cursor-pointer"
            title="收起改动面板"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 1b. 若处于 Pi 管理的隔离 Worktree 中，展示极简 32px 本地合并与清理条 */}
      {worktreeInfo?.isManagedWorktree && (
        <div className="h-8 px-3.5 border-b border-[#ECECEE] bg-[#FAFAFB] flex items-center justify-between gap-2 shrink-0 text-[11px]">
          <span className="text-zinc-600 truncate">
            隔离 Worktree · <span className="font-mono text-zinc-800">{worktreeInfo.branch}</span>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {onMergeWorktree && (
              <button
                type="button"
                onClick={onMergeWorktree}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-white font-medium cursor-pointer transition-colors"
                title={`将此 Worktree 的本地提交合并回主分支 ${worktreeInfo.mainBranch}（仅本地操作，绝不推送）`}
              >
                <GitMerge className="w-3 h-3" />
                <span>合并回主分支</span>
              </button>
            )}
            {onRemoveWorktree &&
              (confirmRemoveWorktree ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmRemoveWorktree(false);
                      onRemoveWorktree();
                    }}
                    className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-medium cursor-pointer"
                  >
                    确认清理
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemoveWorktree(false)}
                    className="px-1.5 py-0.5 rounded bg-zinc-200/80 hover:bg-zinc-200 text-zinc-700 cursor-pointer"
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmRemoveWorktree(true)}
                  className="p-1 rounded text-zinc-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                  title="清理并删除此隔离 Worktree 目录"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              ))}
          </div>
        </div>
      )}

      {/* ==================== 2. 主体内容区 ==================== */}
      {!status?.isGitRepo ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
          <div className="w-9 h-9 rounded-full bg-[#FAFAFB] border border-[#ECECEE] flex items-center justify-center text-zinc-400 mb-2.5">
            <FileDiff className="w-4 h-4" />
          </div>
          <p className="text-[13px] font-medium text-zinc-700">当前目录不是 Git 仓库</p>
          <p className="mt-1 text-[12px] text-zinc-400 max-w-[260px] leading-relaxed">
            切换到已初始化 Git 的项目工作区后，可在此可视化查看全部修改文件、红绿 Diff 并一键本地提交。
          </p>
        </div>
      ) : files.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none">
          <div className="w-9 h-9 rounded-full bg-emerald-50/80 border border-emerald-200/70 flex items-center justify-center text-emerald-600 mb-2.5">
            <Check className="w-4 h-4" />
          </div>
          <p className="text-[13px] font-medium text-zinc-800">工作区干净，暂无未提交改动</p>
          <p className="mt-1 text-[12px] text-zinc-400">
            当 AI 或你修改了代码文件后，改动清单会实时汇总在这里。
          </p>
        </div>
      ) : (
        <>
          {/* 2a. 上半区：扁平改动文件清单 */}
          <div className="max-h-[34%] overflow-y-auto border-b border-[#ECECEE] bg-white shrink-0">
            <div className="divide-y divide-[#F4F4F6]">
              {files.map((file) => {
                const isSelected = selectedFile?.relPath === file.relPath;
                const badge = getStatusBadge(file.status);
                const isConfirming = confirmDiscardPath === file.relPath;
                return (
                  <div
                    key={file.relPath}
                    className={`group/row relative px-3.5 py-1.5 flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? 'bg-[#F4F4F5] before:absolute before:left-0 before:top-0 before:bottom-0 before:w-[2px] before:bg-zinc-900'
                        : 'bg-white hover:bg-[#FAFAFA]'
                    }`}
                  >
                    <button
                      type="button"
                      data-file-path={file.absPath}
                      onClick={() => {
                        setConfirmDiscardPath(null);
                        setSelectedRelPath(file.relPath);
                      }}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      title={`${badge.label}：${file.relPath}`}
                    >
                      <span
                        className={`w-4 h-4 rounded text-[10px] font-mono font-semibold flex items-center justify-center shrink-0 ${badge.cls}`}
                      >
                        {badge.letter}
                      </span>
                      <span className="text-[12px] font-medium text-zinc-800 truncate">
                        {file.basename}
                      </span>
                      {file.dirLabel && (
                        <span className="text-[11px] font-mono text-zinc-400 truncate">
                          {file.dirLabel}
                        </span>
                      )}
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isConfirming ? (
                        <div className="flex items-center gap-1 text-[11px]">
                          <button
                            type="button"
                            disabled={isDiscarding}
                            onClick={() => void handleConfirmDiscard(file)}
                            className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-medium cursor-pointer disabled:opacity-50"
                          >
                            确认撤销
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDiscardPath(null)}
                            className="px-1.5 py-0.5 rounded bg-zinc-200/80 hover:bg-zinc-200 text-zinc-700 cursor-pointer"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <>
                          {!file.isBinary ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-mono tabular-nums">
                              {file.added > 0 && (
                                <span className="text-emerald-600">+{file.added}</span>
                              )}
                              {file.removed > 0 && (
                                <span className="text-rose-500">-{file.removed}</span>
                              )}
                            </span>
                          ) : (
                            <span className="text-[10.5px] text-zinc-400">二进制</span>
                          )}

                          {file.status !== 'deleted' && (
                            <button
                              type="button"
                              onClick={() => onPreviewFile(file.absPath)}
                              className="p-1 rounded text-zinc-400 opacity-0 group-hover/row:opacity-100 hover:text-zinc-900 hover:bg-zinc-200/60 transition-all cursor-pointer"
                              title="预览完整文件"
                            >
                              <Eye className="w-3 h-3" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setConfirmDiscardPath(file.relPath)}
                            className="p-1 rounded text-zinc-400 opacity-0 group-hover/row:opacity-100 hover:text-rose-600 hover:bg-rose-50 transition-all cursor-pointer"
                            title={
                              file.status === 'untracked'
                                ? '撤销新建（移入回收站）'
                                : '撤销此文件的本地修改'
                            }
                          >
                            <Undo2 className="w-3 h-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 2b. 下半区：单文件红绿行级 Diff 视图 */}
          <div className="flex-1 min-h-0 flex flex-col bg-white overflow-hidden">
            {selectedFile && (
              <div className="h-8 px-3.5 border-b border-[#F1F2F4] bg-[#FAFAFB] flex items-center justify-between gap-2 shrink-0">
                <span
                  data-file-path={selectedFile.absPath}
                  className="text-[11px] font-mono text-zinc-600 truncate"
                  title={selectedFile.absPath}
                >
                  {selectedFile.relPath}
                </span>
                {selectedFile.status !== 'deleted' && (
                  <button
                    type="button"
                    onClick={() => onPreviewFile(selectedFile.absPath)}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 shrink-0 cursor-pointer"
                  >
                    <Eye className="w-3 h-3" />
                    <span>查看全文</span>
                  </button>
                )}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-auto bg-white">
              {isLoadingDiff ? (
                <div className="py-10 flex items-center justify-center gap-2 text-[12px] text-zinc-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在计算红绿 Diff…</span>
                </div>
              ) : !diffResult ? (
                <div className="py-10 text-center text-[12px] text-zinc-400">
                  点击上方文件查看修改明细
                </div>
              ) : !diffResult.ok ? (
                <div className="p-4 text-[12px] text-rose-600">{diffResult.error || '无法读取 Diff'}</div>
              ) : diffResult.isBinary ? (
                <div className="py-10 text-center text-[12px] text-zinc-500">
                  二进制文件改动，不支持文本行级 Diff
                </div>
              ) : diffResult.lines.length === 0 ? (
                <div className="py-10 text-center text-[12px] text-zinc-400">
                  无文本行差异（可能为空文件或仅权限变化）
                </div>
              ) : (
                <div className="font-mono text-[11.5px] leading-[20px] py-1 min-w-max">
                  {diffResult.lines.map((line, idx) => {
                    if (line.type === 'hunk') {
                      return (
                        <div
                          key={idx}
                          className="px-3 py-0.5 bg-[#F4F5F7] text-zinc-500 text-[10.5px] border-y border-[#ECECEE] select-none"
                        >
                          {line.text}
                        </div>
                      );
                    }
                    const rowCls =
                      line.type === 'add'
                        ? 'bg-emerald-50/80 text-emerald-950'
                        : line.type === 'del'
                          ? 'bg-rose-50/80 text-rose-950'
                          : 'text-zinc-600';
                    const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
                    const prefixCls =
                      line.type === 'add'
                        ? 'text-emerald-600'
                        : line.type === 'del'
                          ? 'text-rose-500'
                          : 'text-zinc-300';
                    return (
                      <div key={idx} className={`flex items-start px-2 whitespace-pre ${rowCls}`}>
                        <span className="w-8 pr-2 text-right text-[10px] text-zinc-400/80 select-none shrink-0 tabular-nums">
                          {line.oldLine ?? ''}
                        </span>
                        <span className="w-8 pr-2 text-right text-[10px] text-zinc-400/80 select-none shrink-0 tabular-nums">
                          {line.newLine ?? ''}
                        </span>
                        <span className={`w-4 text-center select-none shrink-0 ${prefixCls}`}>
                          {prefix}
                        </span>
                        <span className="pr-4 select-text">{line.text}</span>
                      </div>
                    );
                  })}
                  {diffResult.truncated && (
                    <div className="px-3 py-2 text-[11px] font-sans text-amber-700 bg-amber-50/60 border-t border-amber-200/70">
                      文件差异较长，已截断展示前部内容；可点击右上角「查看全文」预览。
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 2c. 底部极简本地提交条（仅本地 commit，绝不自动 push） */}
          <form
            onSubmit={(e) => void handleLocalCommit(e)}
            className="px-3 py-2 border-t border-[#ECECEE] bg-[#FAFAFB] flex items-center gap-2 shrink-0"
          >
            <input
              type="text"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder={`输入提交说明，本地提交这 ${files.length} 个改动…`}
              className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-white border border-[#E4E4E7] focus:border-zinc-400 outline-none text-[12px] text-zinc-800 placeholder:text-zinc-400"
            />
            <button
              type="submit"
              disabled={!commitMessage.trim() || isCommitting}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium disabled:opacity-40 cursor-pointer transition-colors shrink-0"
              title="仅提交到本地 Git 仓库，不会推送到远程"
            >
              {isCommitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <GitCommitHorizontal className="w-3.5 h-3.5" />
              )}
              <span>本地提交</span>
            </button>
          </form>
        </>
      )}
    </aside>
  );
};
