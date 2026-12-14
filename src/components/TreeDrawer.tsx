/**
 * ============================================================
 * 【模块说明】Pi 原生树状会话分支抽屉（TreeDrawer）
 * 【核心特色】
 *   Pi 区别于普通线性聊天软件的一大灵魂，就是它的会话本身是一棵树（id / parentId）。
 *   本组件直接渲染原生 `get_tree` 返回的真实树结构：
 *   - 高亮当前所在分支的叶子节点（leafId）
 *   - 直观展示用户提问、助手回复、模型切换、压缩边界（compaction）与分支摘要
 *   - 支持点击任意历史用户消息节点，直接调用原生 `fork` 从那一刻分叉！
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import { Bookmark, GitBranch, X, RefreshCw, CornerDownRight, Sparkles } from 'lucide-react';
import type { PiTreeNode } from '../types/pi';

interface TreeDrawerProps {
  isOpen: boolean;
  /** 抽屉宽度（像素，支持拖拽调宽） */
  width?: number;
  tree: PiTreeNode[];
  leafId: string | null;
  onClose: () => void;
  onRefresh: () => void;
  onForkEntry: (entryId: string) => void;
}

/** 提取树节点的中文可读摘要 */
function summarizeNode(node: PiTreeNode): { badge: string; text: string; canFork: boolean } {
  const { entry } = node;
  if (entry.type === 'message' && entry.message) {
    const role = entry.message.role;
    if (role === 'user') {
      const content = entry.message.content;
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .map((b) => (b.type === 'text' ? b.text : '[图片]'))
                .join(' ')
            : '';
      return { badge: '用户', text: text.slice(0, 48) || '(空消息)', canFork: true };
    }
    if (role === 'assistant') {
      const content = entry.message.content;
      const text = Array.isArray(content)
        ? content
            .map((b) =>
              b.type === 'text' ? b.text : b.type === 'toolCall' ? `[工具:${b.name}]` : ''
            )
            .join(' ')
        : '';
      return { badge: 'Pi', text: text.slice(0, 48) || '(思考/工具)', canFork: false };
    }
    if (role === 'toolResult') {
      return { badge: '结果', text: entry.message.toolName || 'toolResult', canFork: false };
    }
    return { badge: role, text: entry.id, canFork: false };
  }

  if (entry.type === 'compaction') {
    return { badge: '压缩', text: entry.summary?.slice(0, 40) || '上下文已压缩', canFork: false };
  }
  if (entry.type === 'branch_summary') {
    return { badge: '分支摘要', text: entry.summary?.slice(0, 40) || '切换分支', canFork: false };
  }
  if (entry.type === 'model_change') {
    return { badge: '换模型', text: `${entry.provider || ''}/${entry.modelId || ''}`, canFork: false };
  }
  if (entry.type === 'session_info') {
    return { badge: '重命名', text: entry.name || '', canFork: false };
  }
  return { badge: entry.type, text: entry.id, canFork: false };
}

/** 统计整棵分支树中的书签总数，并提取所有含书签分支路径上的节点 ID 集合 */
function collectBookmarkPathInfo(roots: PiTreeNode[]): {
  bookmarkCount: number;
  bookmarkedPathIds: Set<string>;
} {
  let bookmarkCount = 0;
  const bookmarkedPathIds = new Set<string>();

  const visit = (node: PiTreeNode): boolean => {
    const hasOwnBookmark = typeof node.label === 'string' && node.label.trim().length > 0;
    if (hasOwnBookmark) {
      bookmarkCount += 1;
    }
    let descendantHasBookmark = false;
    for (const child of node.children) {
      if (visit(child)) {
        descendantHasBookmark = true;
      }
    }
    if (hasOwnBookmark || descendantHasBookmark) {
      bookmarkedPathIds.add(node.entry.id);
      return true;
    }
    return false;
  };

  for (const root of roots) {
    visit(root);
  }
  return { bookmarkCount, bookmarkedPathIds };
}

/** 递归渲染树节点（隐藏纯内部系统消息，保留核心脉络） */
const TreeBranchItem: React.FC<{
  node: PiTreeNode;
  depth: number;
  leafId: string | null;
  bookmarkFilterActive: boolean;
  bookmarkedPathIds: Set<string>;
  onForkEntry: (entryId: string) => void;
}> = ({ node, depth, leafId, bookmarkFilterActive, bookmarkedPathIds, onForkEntry }) => {
  if (bookmarkFilterActive && !bookmarkedPathIds.has(node.entry.id)) {
    return null;
  }

  const isLeaf = node.entry.id === leafId;
  const bookmarkLabel = typeof node.label === 'string' ? node.label.trim() : '';
  const isSystem = node.entry.type === 'message' && node.entry.message?.role === 'system';
  const isUsage = node.entry.type === 'usage';

  // 跳过无书签的内部系统元信息和纯 usage 记录，但继续递归渲染它们的子节点
  if (!bookmarkLabel && (isSystem || isUsage)) {
    return (
      <>
        {node.children.map((child) => (
          <TreeBranchItem
            key={child.entry.id}
            node={child}
            depth={depth}
            leafId={leafId}
            bookmarkFilterActive={bookmarkFilterActive}
            bookmarkedPathIds={bookmarkedPathIds}
            onForkEntry={onForkEntry}
          />
        ))}
      </>
    );
  }

  const info = summarizeNode(node);
  const indent = Math.min(depth, 5) * 14;
  const visibleChildren = bookmarkFilterActive
    ? node.children.filter((c) => bookmarkedPathIds.has(c.entry.id))
    : node.children;

  const rowHighlightClass =
    bookmarkFilterActive && bookmarkLabel
      ? 'bg-amber-50/80 ring-1 ring-amber-200/80 font-medium text-[#1F2328]'
      : isLeaf
        ? 'bg-[#EAEAE6] font-medium text-[#1F2328]'
        : bookmarkFilterActive
          ? 'text-[#6B6F76] opacity-80 hover:opacity-100 hover:bg-[#F3F3F0]'
          : 'hover:bg-[#F3F3F0] text-[#52565B]';

  return (
    <div>
      <div
        style={{ paddingLeft: `${indent + 8}px` }}
        className={`group pr-2 py-1.5 rounded-lg flex items-start justify-between gap-2 text-xs transition-colors ${rowHighlightClass}`}
      >
        <div className="flex items-start gap-1.5 min-w-0 flex-wrap sm:flex-nowrap">
          {depth > 0 && <CornerDownRight className="w-3 h-3 text-[#B8B7B3] mt-0.5 shrink-0" />}
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
              info.badge === '用户'
                ? 'bg-[#1F2328] text-white'
                : info.badge === '压缩'
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-white border border-[#E5E5E3] text-[#57606A]'
            }`}
          >
            {info.badge}
          </span>
          <span className="truncate leading-5" title={info.text}>
            {info.text}
          </span>
          {bookmarkLabel && (
            <span
              data-tree-bookmark="true"
              title={`书签：${bookmarkLabel}`}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-50 border border-amber-200/90 text-amber-800 text-[10px] font-medium shrink-0 max-w-[132px]"
            >
              <Bookmark className="w-2.5 h-2.5 text-amber-600 fill-amber-400/35 shrink-0" />
              <span className="truncate">{bookmarkLabel}</span>
            </span>
          )}
          {isLeaf && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] shrink-0">
              <Sparkles className="w-2.5 h-2.5" />
              当前
            </span>
          )}
        </div>

        {/* 用户节点支持一键原生 Fork */}
        {info.canFork && (
          <button
            type="button"
            onClick={() => onForkEntry(node.entry.id)}
            className="opacity-0 group-hover:opacity-100 px-1.5 py-0.5 rounded bg-white border border-[#D0D7DE] text-[10px] text-[#1F2328] hover:bg-[#1F2328] hover:text-white transition-all cursor-pointer shrink-0"
            title="从这条消息创建新的原生会话分叉（fork）"
          >
            分叉
          </button>
        )}
      </div>

      {visibleChildren.map((child) => (
        <TreeBranchItem
          key={child.entry.id}
          node={child}
          depth={visibleChildren.length > 1 ? depth + 1 : depth}
          leafId={leafId}
          bookmarkFilterActive={bookmarkFilterActive}
          bookmarkedPathIds={bookmarkedPathIds}
          onForkEntry={onForkEntry}
        />
      ))}
    </div>
  );
};

export const TreeDrawer: React.FC<TreeDrawerProps> = ({
  isOpen,
  width = 340,
  tree,
  leafId,
  onClose,
  onRefresh,
  onForkEntry,
}) => {
  const [bookmarkOnly, setBookmarkOnly] = useState(false);
  const { bookmarkCount, bookmarkedPathIds } = useMemo(
    () => collectBookmarkPathInfo(tree),
    [tree]
  );
  const effectiveBookmarkOnly = bookmarkOnly && bookmarkCount > 0;

  if (!isOpen) return null;

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full border-l border-[#E5E5E3] bg-[#FBFbfa] flex flex-col"
    >
      <div className="px-4 py-3 border-b border-[#E5E5E3] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <GitBranch className="w-4 h-4 text-[#1F2328] shrink-0" />
          <h3 className="text-xs font-semibold text-[#1F2328] truncate">原生会话分支树 (get_tree)</h3>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {bookmarkCount > 0 && (
            <button
              type="button"
              data-tree-bookmark-filter="true"
              aria-pressed={effectiveBookmarkOnly}
              onClick={() => setBookmarkOnly((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium border transition-colors cursor-pointer ${
                effectiveBookmarkOnly
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-white border-[#E5E5E3] text-[#57606A] hover:bg-[#EAEAE6] hover:text-[#1F2328]'
              }`}
              title={
                effectiveBookmarkOnly
                  ? '当前仅显示含书签的分支路径，点击恢复全量分支树'
                  : `仅展开并高亮含书签的分支路径（共 ${bookmarkCount} 个书签）`
              }
            >
              <Bookmark className="w-2.5 h-2.5 shrink-0" />
              <span>仅书签</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="p-1 rounded text-[#6B6F76] hover:bg-[#EAEAE6] cursor-pointer"
            title="刷新分支树"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-[#6B6F76] hover:bg-[#EAEAE6] cursor-pointer"
            title="收起面板"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
        {tree.length === 0 ? (
          <div className="py-12 text-center text-xs text-[#9B9A97]">
            当前会话还没有树节点记录
          </div>
        ) : (
          tree.map((root) => (
            <TreeBranchItem
              key={root.entry.id}
              node={root}
              depth={0}
              leafId={leafId}
              bookmarkFilterActive={effectiveBookmarkOnly}
              bookmarkedPathIds={bookmarkedPathIds}
              onForkEntry={onForkEntry}
            />
          ))
        )}
      </div>

      <div className="px-3.5 py-2.5 border-t border-[#E5E5E3] text-[10px] text-[#787774] leading-relaxed">
        提示：鼠标悬停在任意「用户」节点上点击「分叉」，即可调用 Pi 原生 <code>fork</code> 从历史节点另辟思路，不破坏原记录。
      </div>
    </aside>
  );
};
