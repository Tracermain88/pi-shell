/**
 * ============================================================
 * 【模块说明】第 2 层：按轮次故事线 + 压缩归档夹 + 里程碑横幅（src/components/trace/TraceStorylineList.tsx）
 * 【核心职责】
 *   1. 顶部紧凑控制栏：关键词搜索框 + 4 个白话筛选胶囊（全部 / 只看动手 / 只看改文件 / 只看报错）
 *      + 本轮/全会话切换 + 一键全展/全折 + 底层状态微开关（默认关闭）；
 *   2. 压缩归档夹：将压缩点前的早期历史（archivedStoryStream）收拢于默认折叠的归档箱中，
 *      平时保持当前活跃上下文清爽，随时可展开或搜索/点击自动展开回看；
 *   3. 轮次故事卡片（TraceTurnCard）：「你问」头部 + 左侧 1px 引导线串联「AI 想 / AI 做（含 nestedCalls 缩进子树与重复项展开）/ AI 答」；
 *   4. 原位穿插纤薄中轴里程碑横幅（compaction / branch_summary / bash_execution / model_thinking_change / usage / system_patch / custom_message / retry / extension_error）。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Bookmark,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CornerDownRight,
  Database,
  EyeOff,
  FilePenLine,
  GitBranch,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  MessageSquareText,
  Paperclip,
  Puzzle,
  RefreshCw,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type {
  SessionTraceModel,
  TraceJumpAnchor,
  TraceMilestoneBanner,
  TraceStoryElement,
  TraceTimeCategory,
  TraceTimelineItem,
  TraceTurnCard,
} from '../../types/trace';
import {
  formatTokenCount,
  formatTraceClock,
  formatTraceDuration,
  getTraceCategoryBadgeClass,
  TIME_CATEGORY_STYLE,
} from './traceUiUtils';

export type StorylineQuickFilter = 'all' | 'tools' | 'files' | 'errors';

export interface TraceStorylineListProps {
  /** 统一 4 层轨迹模型 */
  model: SessionTraceModel;
  /** 视角范围：本轮 / 全会话（与简版抽屉共享） */
  scope: 'current_turn' | 'full_session';
  /** 切换本轮 / 全会话 */
  onScopeChange: (scope: 'current_turn' | 'full_session') => void;
  /** 当前右侧检查器选中的节点 ID */
  selectedNodeId: string | null;
  /** 点击任意节点在右侧第 3 层检查器展示详情 */
  onSelectNode: (nodeId: string) => void;
  /** 第 1 层耗时图例触发的耗时类目筛选（null 表示不限） */
  activeTimeCategory: TraceTimeCategory | null;
  /** 清除第 1 层耗时类目筛选 */
  onClearTimeCategory: () => void;
  /** 外部请求平滑滚动定位到指定节点（来自耗时条点击、热变更点击或简版抽屉详情直达） */
  scrollToNodeRequest?: { nodeId: string; nonce: number } | null;
  /** 点击轮次头部「定位到对话」切回聊天流并高亮 */
  onJumpToChat?: (anchor: TraceJumpAnchor) => void;
  /** 点击分叉徽章可打开原生分支树抽屉 */
  onOpenTreeDrawer?: () => void;
}

/** 判断某条时间线动作是否属于修改/写入文件 */
function isFileModifyItem(item: TraceTimelineItem): boolean {
  if (item.diffStat) return true;
  if (item.actionBadge === '改代码' || item.actionBadge === '写文件') return true;
  if (item.kind === 'tool' && (item.title.startsWith('修改 ') || item.title.startsWith('写入 '))) {
    return true;
  }
  return false;
}

/** 判断某条时间线项是否命中搜索关键词 */
function itemMatchesQuery(item: TraceTimelineItem, q: string): boolean {
  if (!q) return true;
  const hay = [
    item.title,
    item.subtitle,
    item.originTag,
    item.actionBadge,
    item.filePath,
    item.errorSnippet,
    item.thinkingMeta?.intent,
    item.assistantMeta?.preview,
    item.label,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (hay.includes(q)) return true;
  if (item.nestedCalls?.calls.some((c) => `${c.name} ${c.humanTitle}`.toLowerCase().includes(q))) {
    return true;
  }
  if (item.collapsedChildren?.some((child) => itemMatchesQuery(child, q))) {
    return true;
  }
  return false;
}

/** 判断某条时间线项是否满足当前白话快捷筛选与耗时类目筛选 */
function itemMatchesFilter(
  item: TraceTimelineItem,
  quickFilter: StorylineQuickFilter,
  activeTimeCategory: TraceTimeCategory | null,
  showLowLevelCustom: boolean
): boolean {
  if (item.isLowLevelCustom && !showLowLevelCustom) return false;
  if (activeTimeCategory && item.timeCategory !== activeTimeCategory) return false;

  if (quickFilter === 'tools') {
    return item.kind === 'tool' || item.kind === 'bash_execution';
  }
  if (quickFilter === 'files') {
    return isFileModifyItem(item);
  }
  if (quickFilter === 'errors') {
    return (
      item.status === 'error' ||
      item.kind === 'extension_error' ||
      item.kind === 'retry' ||
      Boolean(item.errorSnippet)
    );
  }
  return true;
}

/** 判断里程碑横幅是否匹配当前筛选与搜索条件 */
function milestoneMatches(
  m: TraceMilestoneBanner,
  quickFilter: StorylineQuickFilter,
  activeTimeCategory: TraceTimeCategory | null,
  showLowLevelCustom: boolean,
  q: string
): boolean {
  if (m.isLowLevelCustom && !showLowLevelCustom) return false;

  if (activeTimeCategory) {
    if (activeTimeCategory === 'overhead') {
      const overheadKinds = new Set(['compaction', 'retry', 'extension_error']);
      if (!overheadKinds.has(m.kind)) return false;
    } else if (activeTimeCategory === 'core_tool') {
      if (m.kind !== 'bash_execution') return false;
    } else {
      return false;
    }
  }

  if (quickFilter === 'tools' && m.kind !== 'bash_execution') return false;
  if (quickFilter === 'files') {
    const hasMod = Boolean(m.compactionMeta?.modifiedFiles?.length);
    if (!hasMod) return false;
  }
  if (quickFilter === 'errors') {
    if (m.kind !== 'extension_error' && m.kind !== 'retry') return false;
  }

  if (q) {
    const hay = [m.title, m.subtitle, m.badge, m.label].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  }
  return true;
}

/** 里程碑横幅克制语义色调 */
function getMilestoneToneClasses(tone: TraceMilestoneBanner['tone'], selected: boolean): string {
  const baseRing = selected ? 'ring-1 ring-blue-400 border-blue-300 shadow-2xs' : '';
  switch (tone) {
    case 'amber':
      return `bg-amber-50/75 border-amber-200/80 text-amber-900 hover:bg-amber-50 ${baseRing}`;
    case 'teal':
      return `bg-teal-50/75 border-teal-200/80 text-teal-900 hover:bg-teal-50 ${baseRing}`;
    case 'blue':
      return `bg-blue-50/70 border-blue-200/80 text-blue-900 hover:bg-blue-50 ${baseRing}`;
    case 'rose':
      return `bg-rose-50/80 border-rose-200/80 text-rose-900 hover:bg-rose-50 ${baseRing}`;
    case 'violet':
      return `bg-violet-50/70 border-violet-200/80 text-violet-900 hover:bg-violet-50 ${baseRing}`;
    case 'zinc':
    default:
      return `bg-[#F8F9FA] border-[#ECECEE] text-zinc-700 hover:bg-zinc-100/80 ${baseRing}`;
  }
}

/** 里程碑横幅图标 */
function renderMilestoneIcon(kind: TraceMilestoneBanner['kind']): React.ReactNode {
  switch (kind) {
    case 'compaction':
      return <Archive className="w-3.5 h-3.5 shrink-0" />;
    case 'branch_summary':
      return <GitBranch className="w-3.5 h-3.5 shrink-0" />;
    case 'bash_execution':
      return <Terminal className="w-3.5 h-3.5 shrink-0" />;
    case 'model_thinking_change':
      return <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />;
    case 'usage':
      return <Zap className="w-3.5 h-3.5 shrink-0" />;
    case 'system_patch':
      return <Sparkles className="w-3.5 h-3.5 shrink-0" />;
    case 'custom_message':
      return <Puzzle className="w-3.5 h-3.5 shrink-0" />;
    case 'retry':
      return <RefreshCw className="w-3.5 h-3.5 shrink-0" />;
    case 'extension_error':
      return <AlertCircle className="w-3.5 h-3.5 shrink-0" />;
    case 'custom_state':
      return <Database className="w-3.5 h-3.5 shrink-0" />;
    case 'session_info':
    default:
      return <FilePenLine className="w-3.5 h-3.5 shrink-0" />;
  }
}

export const TraceStorylineList: React.FC<TraceStorylineListProps> = ({
  model,
  scope,
  onScopeChange,
  selectedNodeId,
  onSelectNode,
  activeTimeCategory,
  onClearTimeCategory,
  scrollToNodeRequest,
  onJumpToChat,
  onOpenTreeDrawer,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const handledScrollNonceRef = useRef<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState<StorylineQuickFilter>('all');
  const [showLowLevelCustom, setShowLowLevelCustom] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [collapsedTurns, setCollapsedTurns] = useState<Record<string, boolean>>({});
  const [expandedRepeatGroups, setExpandedRepeatGroups] = useState<Record<string, boolean>>({});
  const [collapsedNestedIds, setCollapsedNestedIds] = useState<Record<string, boolean>>({});

  // 持有定位所需最新上下文引用，确保 scrollToNodeRequest 变更时仅消费一次且不被自身触发的展开重渲染 cancelAnimationFrame
  const scrollCtxRef = useRef({
    model,
    scope,
    onScopeChange,
    activeTimeCategory,
    onClearTimeCategory,
    searchQuery,
    quickFilter,
  });
  scrollCtxRef.current = {
    model,
    scope,
    onScopeChange,
    activeTimeCategory,
    onClearTimeCategory,
    searchQuery,
    quickFilter,
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  // 当前视角下展示的主流与归档流
  const { activeElements, archivedElements } = useMemo(() => {
    if (scope === 'current_turn') {
      const allTurns = [...model.archivedTurns, ...model.turns];
      const latestTurn = allTurns[allTurns.length - 1];
      return {
        activeElements: latestTurn ? ([{ kind: 'turn', turn: latestTurn }] as TraceStoryElement[]) : [],
        archivedElements: [] as TraceStoryElement[],
      };
    }
    return {
      activeElements: model.storyStream,
      archivedElements: model.archivedStoryStream,
    };
  }, [scope, model.archivedTurns, model.turns, model.storyStream, model.archivedStoryStream]);

  // 过滤故事流：对每个轮次按筛选与关键词过滤其时间线节点
  const filterStream = useMemo(() => {
    const run = (elements: TraceStoryElement[]) => {
      const result: Array<
        | { kind: 'turn'; turn: TraceTurnCard; visibleItems: TraceTimelineItem[] }
        | { kind: 'milestone'; milestone: TraceMilestoneBanner }
      > = [];

      for (const elem of elements) {
        if (elem.kind === 'milestone') {
          if (
            milestoneMatches(
              elem.milestone,
              quickFilter,
              activeTimeCategory,
              showLowLevelCustom,
              normalizedQuery
            )
          ) {
            result.push(elem);
          }
          continue;
        }

        const { turn } = elem;
        const userMatchedQuery =
          !normalizedQuery ||
          turn.userPreview.toLowerCase().includes(normalizedQuery) ||
          turn.userFullText.toLowerCase().includes(normalizedQuery) ||
          (turn.label && turn.label.toLowerCase().includes(normalizedQuery));

        const matchedItems = turn.collapsedItems.filter((item) => {
          if (!itemMatchesFilter(item, quickFilter, activeTimeCategory, showLowLevelCustom)) {
            return false;
          }
          if (!normalizedQuery) return true;
          return userMatchedQuery || itemMatchesQuery(item, normalizedQuery);
        });

        const hasActiveFilter =
          quickFilter !== 'all' || activeTimeCategory !== null || normalizedQuery.length > 0;

        if (!hasActiveFilter) {
          result.push({ kind: 'turn', turn, visibleItems: matchedItems });
        } else if (
          matchedItems.length > 0 ||
          (quickFilter === 'all' && activeTimeCategory === null && userMatchedQuery)
        ) {
          result.push({ kind: 'turn', turn, visibleItems: matchedItems });
        }
      }
      return result;
    };

    return {
      active: run(activeElements),
      archived: run(archivedElements),
    };
  }, [
    activeElements,
    archivedElements,
    quickFilter,
    activeTimeCategory,
    showLowLevelCustom,
    normalizedQuery,
  ]);

  // 统计当前可视轮次 ID 集合，供「全展 / 全折」按钮使用
  const allVisibleTurnIds = useMemo(() => {
    const ids: string[] = [];
    for (const el of filterStream.archived) {
      if (el.kind === 'turn') ids.push(el.turn.id);
    }
    for (const el of filterStream.active) {
      if (el.kind === 'turn') ids.push(el.turn.id);
    }
    return ids;
  }, [filterStream]);

  const areAllCollapsed =
    allVisibleTurnIds.length > 0 && allVisibleTurnIds.every((id) => Boolean(collapsedTurns[id]));

  const handleToggleCollapseAll = () => {
    if (areAllCollapsed) {
      setCollapsedTurns({});
    } else {
      const next: Record<string, boolean> = {};
      for (const id of allVisibleTurnIds) next[id] = true;
      setCollapsedTurns(next);
    }
  };

  // 搜索或筛选命中压缩归档历史时，自动展开归档夹方便查看
  useEffect(() => {
    if (
      (normalizedQuery || quickFilter !== 'all' || activeTimeCategory !== null) &&
      filterStream.archived.length > 0
    ) {
      setArchivedOpen(true);
    }
  }, [normalizedQuery, quickFilter, activeTimeCategory, filterStream.archived.length]);

  // 响应外部平滑滚动定位请求（耗时条点击 / 热变更点击 / 简版抽屉详情直达）
  // 仅依赖 scrollToNodeRequest 并按 nonce 去重：既绝不在切「本轮」/流式刷新时劫持用户，
  // 也不会因自身触发 setArchivedOpen / onScopeChange 重渲染而误 cancel 尚未执行的滚动帧
  useEffect(() => {
    if (!scrollToNodeRequest?.nodeId) return;
    if (handledScrollNonceRef.current === scrollToNodeRequest.nonce) return;
    handledScrollNonceRef.current = scrollToNodeRequest.nonce;

    const {
      model: curModel,
      scope: curScope,
      onScopeChange: changeScope,
      activeTimeCategory: curTimeCat,
      onClearTimeCategory: clearTimeCat,
      searchQuery: curQuery,
      quickFilter: curFilter,
    } = scrollCtxRef.current;

    const targetId = scrollToNodeRequest.nodeId;

    // 0. 若目标节点被当前搜索/筛选/耗时类目/底层开关隐藏，自动放开筛选确保平滑滚动必达
    const targetRecord = curModel.nodeMap[targetId];
    if (
      targetRecord &&
      targetRecord.plainDetail.kind === 'event' &&
      targetRecord.plainDetail.eventType.startsWith('custom:')
    ) {
      setShowLowLevelCustom(true);
    }
    if (curQuery.trim()) {
      setSearchQuery('');
    }
    if (curFilter !== 'all') {
      setQuickFilter('all');
    }
    if (curTimeCat !== null) {
      const matchedSeg = curModel.summary.timeBarSegments.find((s) => s.nodeId === targetId);
      if (!matchedSeg || matchedSeg.category !== curTimeCat) {
        clearTimeCat();
      }
    }

    // 1. 若目标位于压缩归档区，自动切全会话并展开归档夹
    const inArchived = curModel.archivedStoryStream.some((el) => {
      if (el.kind === 'milestone') return el.milestone.id === targetId;
      const t = el.turn;
      if (t.userNodeId === targetId || t.id === targetId) return true;
      return t.collapsedItems.some(
        (it) => it.id === targetId || it.collapsedChildren?.some((c) => c.id === targetId)
      );
    });
    if (inArchived) {
      if (curScope === 'current_turn') changeScope('full_session');
      setArchivedOpen(true);
    } else if (curScope === 'current_turn') {
      // 若目标位于历史活跃轮次（非最后一轮），自动切至全会话确保可见
      const allTurns = [...curModel.archivedTurns, ...curModel.turns];
      const latestTurn = allTurns[allTurns.length - 1];
      const inLatest =
        latestTurn &&
        (latestTurn.userNodeId === targetId ||
          latestTurn.id === targetId ||
          latestTurn.collapsedItems.some(
            (it) => it.id === targetId || it.collapsedChildren?.some((c) => c.id === targetId)
          ));
      if (!inLatest) {
        changeScope('full_session');
      }
    }

    // 2. 若目标所在轮次被折叠或位于同类折叠组内，自动展开
    const allTurns = [...curModel.archivedTurns, ...curModel.turns];
    for (const t of allTurns) {
      let hitTurn = t.userNodeId === targetId || t.id === targetId;
      for (const it of t.collapsedItems) {
        if (it.id === targetId) {
          hitTurn = true;
        } else if (it.collapsedChildren?.some((c) => c.id === targetId)) {
          hitTurn = true;
          setExpandedRepeatGroups((prev) => ({ ...prev, [it.id]: true }));
        }
      }
      if (hitTurn) {
        setCollapsedTurns((prev) => (prev[t.id] ? { ...prev, [t.id]: false } : prev));
        break;
      }
    }

    // 3. 双 rAF 等待上述展开/切视角完成 DOM 提交后平滑滚入视口中央
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const root = containerRef.current;
        if (!root) return;
        const escaped = targetId.replace(/"/g, '\\"');
        const el = root.querySelector(`[data-trace-node-id="${escaped}"]`);
        if (el instanceof HTMLElement) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [scrollToNodeRequest]);

  /** 渲染单条时间线步骤行（AI 想 / AI 做 / AI 答 / 瞬态与补丁事件） */
  const renderTimelineItem = (item: TraceTimelineItem, isChild = false) => {
    const isSelected = selectedNodeId === item.id;
    const dur = formatTraceDuration(item.durationMs, item.isDurationEstimated);
    const hasRepeats = !isChild && item.repeatCount > 1 && Boolean(item.collapsedChildren?.length);
    const isRepeatExpanded = Boolean(expandedRepeatGroups[item.id]);
    const hasNested = Boolean(item.nestedCalls && item.nestedCalls.calls.length > 0);
    const isNestedCollapsed = Boolean(collapsedNestedIds[item.id]);

    const rowBaseClass = `group/row w-full rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
      isSelected
        ? 'bg-blue-50/75 ring-1 ring-inset ring-blue-300/90'
        : 'hover:bg-[#F8F9FA] ring-1 ring-inset ring-transparent'
    }`;

    // 1. 【AI 想】思考节点
    if (item.kind === 'thinking') {
      const intentText = item.thinkingMeta?.redacted
        ? '安全折叠思考块（模型厂商已脱敏隐藏明文）'
        : item.thinkingMeta?.intent || item.title;
      return (
        <div key={item.id} data-trace-node-id={item.id}>
          <button type="button" onClick={() => onSelectNode(item.id)} className={rowBaseClass}>
            <div className="flex items-start gap-2 min-w-0">
              <span className="mt-[2px] w-4 h-4 rounded-full bg-violet-50 text-violet-600 flex items-center justify-center shrink-0">
                {item.isStreaming ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                ) : (
                  <Brain className="w-2.5 h-2.5" />
                )}
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="px-1.5 py-[0.5px] rounded bg-violet-50 text-violet-700 text-[10px] font-medium shrink-0">
                    AI 想
                  </span>
                  <span className="text-[12px] text-zinc-700 truncate flex-1">{intentText}</span>
                  {item.thinkingMeta && item.thinkingMeta.charCount > 0 && (
                    <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                      {item.thinkingMeta.charCount >= 1000
                        ? `${(item.thinkingMeta.charCount / 1000).toFixed(1)}k字`
                        : `${item.thinkingMeta.charCount}字`}
                    </span>
                  )}
                  {dur && (
                    <span className="text-[10.5px] font-mono text-zinc-400 tabular-nums shrink-0">
                      {dur}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </button>
        </div>
      );
    }

    // 2. 【AI 答】助手文本回复节点
    if (item.kind === 'assistant') {
      const meta = item.assistantMeta;
      const isAbnormalStop =
        meta?.stopReason && !['stop', 'toolUse', 'pending'].includes(meta.stopReason);

      return (
        <div key={item.id} data-trace-node-id={item.id}>
          <button type="button" onClick={() => onSelectNode(item.id)} className={rowBaseClass}>
            <div className="flex items-start gap-2 min-w-0">
              <span
                className={`mt-[2px] w-4 h-4 rounded-full flex items-center justify-center shrink-0 ${
                  item.status === 'error'
                    ? 'bg-rose-50 text-rose-600'
                    : 'bg-blue-50 text-blue-600'
                }`}
              >
                {item.isStreaming ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                ) : item.status === 'error' ? (
                  <AlertCircle className="w-2.5 h-2.5" />
                ) : (
                  <MessageSquareText className="w-2.5 h-2.5" />
                )}
              </span>

              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span
                      className={`px-1.5 py-[0.5px] rounded text-[10px] font-medium shrink-0 ${
                        item.status === 'error'
                          ? 'bg-rose-50 text-rose-700'
                          : 'bg-blue-50 text-blue-700'
                      }`}
                    >
                      AI 答
                    </span>
                    {isAbnormalStop && meta?.stopReasonLabel && (
                      <span
                        className={`px-1.5 py-[0.5px] rounded text-[10px] font-medium shrink-0 ${
                          meta.stopReason === 'error'
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {meta.stopReasonLabel}
                      </span>
                    )}
                    {item.label && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-amber-50 text-amber-800 text-[10px]">
                        <Bookmark className="w-2.5 h-2.5" />
                        {item.label}
                      </span>
                    )}
                    {item.contextEdit && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-zinc-100 text-zinc-500 text-[10px]">
                        <Scissors className="w-2.5 h-2.5" />
                        {item.contextEdit.mode === 'omitted' ? '已从上下文剔除' : '上下文已替换'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 text-[10px] font-mono text-zinc-400 shrink-0 tabular-nums">
                    {typeof meta?.tokensPerSecond === 'number' && (
                      <span>{meta.tokensPerSecond} tok/s</span>
                    )}
                    {typeof meta?.ttftMs === 'number' && (
                      <span>首字 {formatTraceDuration(meta.ttftMs)}</span>
                    )}
                    {typeof meta?.totalTokens === 'number' && meta.totalTokens > 0 && (
                      <span>{formatTokenCount(meta.totalTokens)} tok</span>
                    )}
                    {dur && <span>{dur}</span>}
                  </div>
                </div>

                <p className="text-[12px] text-zinc-700 leading-relaxed line-clamp-2 break-words">
                  {meta?.preview || item.title}
                </p>

                {item.errorSnippet && (
                  <div className="px-2 py-1 rounded bg-rose-50/80 border-l-2 border-rose-400 text-[11px] font-mono text-rose-700 truncate">
                    {item.errorSnippet}
                  </div>
                )}
              </div>
            </div>
          </button>
        </div>
      );
    }

    // 3. 【AI 做】工具调用 / 直接命令 / 轮内瞬态事件与热更新
    const isToolKind = item.kind === 'tool' || item.kind === 'bash_execution';

    return (
      <div key={item.id} data-trace-node-id={item.id} className="space-y-1">
        <div
          role="button"
          tabIndex={0}
          onClick={() => onSelectNode(item.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectNode(item.id);
            }
          }}
          className={rowBaseClass}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            {/* 状态图标 */}
            {item.status === 'running' ? (
              <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />
            ) : item.status === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            ) : item.status === 'warning' ? (
              <RefreshCw className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            ) : item.status === 'done' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            ) : item.kind === 'system_patch' ? (
              <Zap className="w-3.5 h-3.5 text-violet-500 shrink-0" />
            ) : item.kind === 'custom_message' ? (
              <Puzzle className="w-3.5 h-3.5 text-teal-600 shrink-0" />
            ) : (
              <span className="w-2 h-2 rounded-full bg-zinc-300 mx-[3px] shrink-0" />
            )}

            {/* 动作微色标 */}
            <span
              className={`px-1.5 py-[0.5px] rounded text-[10px] font-medium shrink-0 ${getTraceCategoryBadgeClass(
                item.category,
                item.status
              )}`}
            >
              {isToolKind ? item.actionBadge : item.originTag}
            </span>

            {/* 若为 MCP / Skill / 规则 / 扩展，附带短来源标 */}
            {isToolKind &&
              (item.category === 'mcp' ||
                item.category === 'skill' ||
                item.category === 'rule' ||
                item.category === 'extension') && (
                <span className="text-[10px] text-zinc-400 font-medium shrink-0 truncate max-w-[110px]">
                  {item.originTag}
                </span>
              )}

            {/* 单行人话动作描述 */}
            <span
              className={`text-[12px] truncate flex-1 ${
                item.status === 'error' ? 'text-rose-700 font-medium' : 'text-zinc-800'
              }`}
              title={item.subtitle ? `${item.title}\n${item.subtitle}` : item.title}
            >
              {item.title}
            </span>

            {/* 红绿 Diff 行统计微字 */}
            {item.diffStat && (item.diffStat.added > 0 || item.diffStat.removed > 0) && (
              <span className="inline-flex items-center gap-1 text-[10.5px] font-mono shrink-0 tabular-nums">
                {item.diffStat.added > 0 && (
                  <span className="text-emerald-600">+{item.diffStat.added}</span>
                )}
                {item.diffStat.removed > 0 && (
                  <span className="text-rose-500">-{item.diffStat.removed}</span>
                )}
              </span>
            )}

            {/* 内联截图微标 */}
            {item.hasInlineImages && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-cyan-50 text-cyan-700 text-[9.5px] shrink-0"
                title="包含内联图片/截图，点击在右侧查看高清预览"
              >
                <ImageIcon className="w-2.5 h-2.5" />
                图
              </span>
            )}

            {/* 仅本地命令 / 隐式注入微标 */}
            {item.excludeFromContext && (
              <span className="px-1.5 py-[0.5px] rounded bg-zinc-100 text-zinc-500 text-[9.5px] shrink-0">
                仅本地
              </span>
            )}
            {item.isHiddenFromTui && (
              <span
                className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-violet-50 text-violet-700 text-[9.5px] shrink-0"
                title="此扩展消息未在主聊天流显示，但已注入给 AI 可见"
              >
                <EyeOff className="w-2.5 h-2.5" />
                隐式注入·AI可见
              </span>
            )}

            {/* 书签与上下文裁剪标注 */}
            {item.label && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-amber-50 text-amber-800 text-[9.5px] shrink-0">
                <Bookmark className="w-2.5 h-2.5" />
                {item.label}
              </span>
            )}
            {item.contextEdit && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-zinc-100 text-zinc-500 text-[9.5px] shrink-0">
                <Scissors className="w-2.5 h-2.5" />
                {item.contextEdit.mode === 'omitted' ? '已剔除' : '已替换'}
              </span>
            )}

            {/* 连续同类折叠展开按钮（全景支持点击逐条查看 N 次明细） */}
            {hasRepeats && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setExpandedRepeatGroups((prev) => ({
                    ...prev,
                    [item.id]: !prev[item.id],
                  }));
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded bg-zinc-200/75 hover:bg-zinc-300/80 text-[10px] font-mono text-zinc-700 shrink-0 cursor-pointer transition-colors"
                title={`点击${isRepeatExpanded ? '收起' : '展开'}这 ${item.repeatCount} 次同类动作明细`}
              >
                <span>×{item.repeatCount}</span>
                <span>{isRepeatExpanded ? '收起' : '明细'}</span>
              </button>
            )}

            {/* 右对齐耗时 */}
            {dur && (
              <span className="text-[10.5px] font-mono text-zinc-400 tabular-nums shrink-0">
                {dur}
              </span>
            )}
          </div>

          {/* 报错精简首行 */}
          {item.errorSnippet && (
            <div className="mt-1 ml-5 px-2 py-0.5 rounded bg-rose-50/80 border-l-2 border-rose-400 text-[10.5px] font-mono text-rose-700 truncate">
              {item.errorSnippet}
            </div>
          )}
        </div>

        {/* 同类重复项展开明细列表 */}
        {hasRepeats && isRepeatExpanded && item.collapsedChildren && (
          <div className="ml-5 pl-2.5 border-l border-dashed border-zinc-200 space-y-0.5">
            {item.collapsedChildren.map((child) => renderTimelineItem(child, true))}
          </div>
        )}

        {/* 工具内部嵌套子调用缩进子树（nestedCalls） */}
        {hasNested && item.nestedCalls && (
          <div className="ml-5 pl-2.5 border-l border-cyan-200/80 space-y-0.5">
            <button
              type="button"
              onClick={() =>
                setCollapsedNestedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
              }
              className="inline-flex items-center gap-1 py-0.5 text-[10.5px] text-cyan-800/80 hover:text-cyan-950 cursor-pointer"
            >
              {isNestedCollapsed ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
              <CornerDownRight className="w-3 h-3 opacity-70" />
              <span>内部连招 {item.nestedCalls.calls.length} 步</span>
              {!item.nestedCalls.complete && (
                <span className="text-zinc-400">（仅展示前段摘要）</span>
              )}
            </button>

            {!isNestedCollapsed && (
              <div className="space-y-0.5 pl-1">
                {item.nestedCalls.calls.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="w-full px-2 py-1 rounded-md hover:bg-cyan-50/50 flex items-center justify-between gap-2 text-left text-[11px] text-zinc-600 cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          sub.status === 'error'
                            ? 'bg-rose-500'
                            : sub.status === 'unfinished'
                              ? 'bg-amber-400'
                              : 'bg-emerald-500'
                        }`}
                      />
                      <span className="truncate">{sub.humanTitle}</span>
                    </span>
                    {typeof sub.durationMs === 'number' && (
                      <span className="text-[10px] font-mono text-zinc-400 shrink-0 tabular-nums">
                        {formatTraceDuration(sub.durationMs)}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  /** 渲染单张轮次故事卡片（你问 → AI 想 → AI 做 → AI 答） */
  const renderTurnCard = (turn: TraceTurnCard, visibleItems: TraceTimelineItem[]) => {
    const isCollapsed = Boolean(collapsedTurns[turn.id]);
    const isUserSelected = Boolean(turn.userNodeId && selectedNodeId === turn.userNodeId);
    const hasSelectedChild =
      isUserSelected ||
      turn.collapsedItems.some(
        (it) =>
          it.id === selectedNodeId ||
          it.collapsedChildren?.some((child) => child.id === selectedNodeId)
      );

    const turnDur = formatTraceDuration(turn.durationMs, turn.isDurationEstimated);
    const imageAttachCount = turn.userAttachments.filter((a) => a.kind === 'image').length;
    const fileAttachCount = turn.userAttachments.filter((a) => a.kind === 'file').length;

    return (
      <article
        key={turn.id}
        data-trace-node-id={turn.userNodeId || turn.id}
        className={`rounded-xl border bg-white transition-colors ${
          hasSelectedChild ? 'border-zinc-300 shadow-[0_1px_4px_rgba(0,0,0,0.03)]' : 'border-[#ECECEE]'
        }`}
      >
        {/* 轮次头部：【你问】 */}
        <div
          className={`px-3 py-2.5 flex items-start justify-between gap-2 rounded-t-xl transition-colors ${
            isUserSelected ? 'bg-blue-50/70' : 'bg-[#F8F9FA]/70 hover:bg-[#F8F9FA]'
          } ${isCollapsed ? 'rounded-b-xl' : 'border-b border-[#ECECEE]/80'}`}
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            {/* 独立折叠开关 */}
            <button
              type="button"
              onClick={() => setCollapsedTurns((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }))}
              className="mt-0.5 p-0.5 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-200/60 transition-colors cursor-pointer shrink-0"
              title={isCollapsed ? '展开本轮故事线' : '收起本轮故事线'}
            >
              {isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {/* 点击提问主体选中用户节点 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => {
                if (turn.userNodeId) {
                  onSelectNode(turn.userNodeId);
                } else if (visibleItems[0]) {
                  onSelectNode(visibleItems[0].id);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (turn.userNodeId) onSelectNode(turn.userNodeId);
                }
              }}
              className="min-w-0 flex-1 cursor-pointer space-y-1"
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                <span className="inline-flex items-center justify-center px-1.5 h-4 rounded-full bg-zinc-900 text-white text-[10px] font-mono font-medium shrink-0">
                  #{turn.turnNo}
                </span>
                <span className="text-[10.5px] font-medium text-zinc-500 shrink-0">你问</span>
                <span className="text-[12.5px] font-medium text-zinc-900 truncate flex-1 min-w-[120px]">
                  {turn.userPreview || '（继续执行）'}
                </span>
              </div>

              {/* 附属微胶囊行：图片/文件附件、分叉点、书签、上下文裁剪 */}
              {(imageAttachCount > 0 ||
                fileAttachCount > 0 ||
                turn.branchFork ||
                turn.label ||
                turn.contextEdit ||
                turn.counts.errors > 0) && (
                <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                  {imageAttachCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-white border border-[#ECECEE] text-zinc-600">
                      <ImageIcon className="w-2.5 h-2.5 text-zinc-400" />
                      {imageAttachCount} 张附图
                    </span>
                  )}
                  {fileAttachCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-white border border-[#ECECEE] text-zinc-600">
                      <Paperclip className="w-2.5 h-2.5 text-zinc-400" />
                      {fileAttachCount} 份附件
                    </span>
                  )}
                  {turn.branchFork && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenTreeDrawer?.();
                      }}
                      title={`该处共有 ${turn.branchFork.branchCount} 条分支（含 ${
                        turn.branchFork.siblingCount
                      } 条旁路）：\n${turn.branchFork.siblings
                        .map((s) => `• ${s.preview}`)
                        .join('\n')}\n点击打开分支树`}
                      className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-teal-50 border border-teal-200/80 text-teal-800 hover:bg-teal-100/70 transition-colors cursor-pointer"
                    >
                      <GitBranch className="w-2.5 h-2.5" />
                      分支 ({turn.branchFork.branchCount})
                    </button>
                  )}
                  {turn.label && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-amber-50 border border-amber-200/70 text-amber-800">
                      <Bookmark className="w-2.5 h-2.5" />
                      {turn.label}
                    </span>
                  )}
                  {turn.contextEdit && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-zinc-100 text-zinc-500">
                      <Scissors className="w-2.5 h-2.5" />
                      {turn.contextEdit.mode === 'omitted' ? '已从后续上下文剔除' : '上下文已替换'}
                    </span>
                  )}
                  {turn.counts.errors > 0 && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-rose-50 text-rose-700 font-medium">
                      <AlertCircle className="w-2.5 h-2.5" />
                      {turn.counts.errors} 异常
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 右侧：模型名、耗时、流式呼吸与快捷定位对话 */}
          <div className="flex items-center gap-1.5 shrink-0 text-[10.5px] text-zinc-400">
            {turn.isStreaming && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600 text-[10px] font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                运行中
              </span>
            )}
            {turn.modelLabel && (
              <span
                className="hidden sm:inline font-mono text-[10px] text-zinc-400 truncate max-w-[120px]"
                title={turn.modelLabel}
              >
                {turn.modelLabel}
              </span>
            )}
            {turnDur && (
              <span className="font-mono text-zinc-500 tabular-nums">{turnDur}</span>
            )}
            {turn.jumpAnchor && onJumpToChat && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToChat(turn.jumpAnchor!);
                }}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/70 transition-colors cursor-pointer"
                title="回到聊天流定位此轮对话"
              >
                <MessageSquare className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* 轮次内部：左侧 1px 引导线串联【AI 想】【AI 做】【AI 答】 */}
        {!isCollapsed && (
          <div className="px-3 py-2">
            {visibleItems.length === 0 ? (
              <div className="ml-2 pl-3 border-l border-[#E4E4E7] py-1 text-[11.5px] text-zinc-400">
                {turn.isStreaming ? '正在等待模型响应…' : '本轮无匹配筛选条件的步骤'}
              </div>
            ) : (
              <div className="ml-2 pl-3 border-l border-[#E4E4E7] space-y-1">
                {visibleItems.map((item) => renderTimelineItem(item))}
              </div>
            )}
          </div>
        )}
      </article>
    );
  };

  /** 渲染纤薄中轴里程碑横幅 */
  const renderMilestone = (m: TraceMilestoneBanner) => {
    const isSelected = selectedNodeId === m.id;
    return (
      <div
        key={m.id}
        data-trace-node-id={m.id}
        className="flex items-center gap-2.5 py-0.5"
      >
        <div className="flex-1 h-px bg-[#ECECEE]" />
        <button
          type="button"
          onClick={() => onSelectNode(m.id)}
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11.5px] transition-all cursor-pointer max-w-[88%] ${getMilestoneToneClasses(
            m.tone,
            isSelected
          )}`}
          title={m.subtitle ? `${m.title}\n${m.subtitle}` : m.title}
        >
          {renderMilestoneIcon(m.kind)}
          {m.badge && (
            <span className="text-[10px] font-semibold opacity-80 shrink-0">{m.badge}</span>
          )}
          <span className="truncate font-medium">{m.title}</span>
          {m.timestamp && (
            <span className="text-[10px] font-mono opacity-60 shrink-0 hidden sm:inline">
              {formatTraceClock(m.timestamp)}
            </span>
          )}
        </button>
        <div className="flex-1 h-px bg-[#ECECEE]" />
      </div>
    );
  };

  const quickFilterPills: Array<{ id: StorylineQuickFilter; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'tools', label: '只看动手' },
    { id: 'files', label: '只看改文件' },
    { id: 'errors', label: '只看报错' },
  ];

  const hasAnyStoryData =
    model.turns.length > 0 || model.archivedTurns.length > 0 || model.milestones.length > 0;
  const totalRenderedCount = filterStream.active.length + filterStream.archived.length;

  const archivedLastTurnNo =
    model.archivedTurns.length > 0
      ? model.archivedTurns[model.archivedTurns.length - 1].turnNo
      : model.archivedCompaction?.archivedTurnCount || 0;

  return (
    <section className="flex-1 min-h-0 flex flex-col gap-2.5">
      {/* ==================== 1. 顶部紧凑控制栏 ==================== */}
      <div className="rounded-xl border border-[#ECECEE] bg-white px-3 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0">
        {/* 搜索框 + 4 枚白话筛选胶囊 */}
        <div className="flex items-center gap-2 flex-wrap flex-1 min-w-[220px]">
          <div className="relative flex-1 min-w-[140px] max-w-[240px]">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索步骤、文件或命令…"
              className="w-full h-7 pl-7 pr-6 rounded-lg bg-[#F8F9FA] border border-[#ECECEE] focus:border-zinc-400 focus:bg-white outline-none text-[11.5px] text-zinc-800 placeholder:text-zinc-400 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                title="清空搜索"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            {quickFilterPills.map((pill) => {
              const active = quickFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setQuickFilter(pill.id)}
                  className={`h-7 px-2.5 rounded-lg text-[11.5px] transition-colors cursor-pointer ${
                    active
                      ? pill.id === 'errors'
                        ? 'bg-rose-50 text-rose-700 font-medium ring-1 ring-inset ring-rose-200'
                        : 'bg-zinc-900 text-white font-medium'
                      : 'bg-[#F8F9FA] text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}

            {activeTimeCategory && (
              <button
                type="button"
                onClick={onClearTimeCategory}
                className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[11px] border cursor-pointer ${TIME_CATEGORY_STYLE[activeTimeCategory].activePillClass}`}
                title="点击取消该耗时类目筛选"
              >
                <span>{TIME_CATEGORY_STYLE[activeTimeCategory].label}</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* 右侧：本轮/全会话 + 全展/全折 + 底层状态微开关 */}
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[#F1F2F4] text-[11px]">
            <button
              type="button"
              onClick={() => onScopeChange('current_turn')}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                scope === 'current_turn'
                  ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              本轮
            </button>
            <button
              type="button"
              onClick={() => onScopeChange('full_session')}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                scope === 'full_session'
                  ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              全会话
            </button>
          </div>

          {allVisibleTurnIds.length > 0 && (
            <button
              type="button"
              onClick={handleToggleCollapseAll}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-lg border border-[#ECECEE] bg-white hover:bg-[#F8F9FA] text-[11px] text-zinc-600 hover:text-zinc-900 transition-colors cursor-pointer"
              title={areAllCollapsed ? '展开所有轮次卡片' : '折叠所有轮次卡片'}
            >
              {areAllCollapsed ? (
                <>
                  <ChevronsUpDown className="w-3 h-3" />
                  <span>全展</span>
                </>
              ) : (
                <>
                  <ChevronsDownUp className="w-3 h-3" />
                  <span>全折</span>
                </>
              )}
            </button>
          )}

          {model.lowLevelCustomCount > 0 && (
            <button
              type="button"
              onClick={() => setShowLowLevelCustom((v) => !v)}
              className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg border text-[11px] transition-colors cursor-pointer ${
                showLowLevelCustom
                  ? 'bg-zinc-900 text-white border-zinc-900'
                  : 'bg-white text-zinc-500 border-[#ECECEE] hover:text-zinc-800 hover:bg-[#F8F9FA]'
              }`}
              title="切换是否显示扩展底层状态持久化条目（custom，不进入 LLM 上下文）"
            >
              <Database className="w-3 h-3" />
              <span>底层状态 ({model.lowLevelCustomCount})</span>
            </button>
          )}
        </div>
      </div>

      {/* ==================== 2. 故事线滚动主体 ==================== */}
      <div ref={containerRef} className="space-y-3 pb-6">
        {!hasAnyStoryData ? (
          /* 空会话温暖引导（第 0 层仍展示已就绪的开局装备） */
          <div className="rounded-xl border border-dashed border-[#ECECEE] bg-[#F8F9FA]/50 px-6 py-12 text-center space-y-2">
            <div className="w-9 h-9 mx-auto rounded-full bg-white border border-[#ECECEE] flex items-center justify-center text-zinc-400">
              <Wrench className="w-4 h-4" />
            </div>
            <p className="text-[13px] font-medium text-zinc-700">本场会话尚未产生执行轨迹</p>
            <p className="text-[12px] text-zinc-400 max-w-[360px] mx-auto leading-relaxed">
              发送第一条消息后，这里将按「你问 → AI 想 → AI 做 → AI 答」实时呈现每一步思考、工具调用、代码 Diff 与耗时分布。
            </p>
          </div>
        ) : totalRenderedCount === 0 ? (
          <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/50 px-6 py-10 text-center space-y-2">
            <p className="text-[12.5px] text-zinc-500">当前搜索或筛选条件下暂无匹配步骤</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setQuickFilter('all');
                onClearTimeCategory();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#ECECEE] text-[11.5px] text-zinc-700 hover:border-zinc-300 cursor-pointer"
            >
              重置筛选条件
            </button>
          </div>
        ) : (
          <>
            {/* 压缩前早期历史归档夹（默认折叠，点击展开无损回看第 1~K 轮） */}
            {scope === 'full_session' &&
              model.archivedStoryStream.length > 0 &&
              filterStream.archived.length > 0 && (
                <div className="rounded-xl border border-amber-200/80 bg-amber-50/35 overflow-hidden">
                  <div className="px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setArchivedOpen((v) => !v)}
                      className="flex items-center gap-2 min-w-0 text-left text-[12px] font-medium text-amber-950 hover:text-amber-900 cursor-pointer flex-1"
                    >
                      {archivedOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      )}
                      <Archive className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span className="truncate">
                        已压缩归档的早期历史（第 1~{archivedLastTurnNo} 轮
                        {model.archivedCompaction?.tokensBefore
                          ? ` · 释放前 ${formatTokenCount(model.archivedCompaction.tokensBefore)} tokens`
                          : ''}
                        ）
                      </span>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {typeof model.archivedCompaction?.savedPercent === 'number' && (
                        <span className="px-1.5 py-0.5 rounded-full bg-amber-100/80 text-amber-800 text-[10px] font-medium">
                          省出 {model.archivedCompaction.savedPercent}%
                        </span>
                      )}
                      {model.archivedCompaction?.nodeId && (
                        <button
                          type="button"
                          onClick={() => onSelectNode(model.archivedCompaction!.nodeId)}
                          className="px-2 py-0.5 rounded-md bg-white border border-amber-200/80 text-[10.5px] text-amber-900 hover:bg-amber-50 cursor-pointer"
                        >
                          查看摘要
                        </button>
                      )}
                    </div>
                  </div>

                  {archivedOpen && (
                    <div className="px-3 pb-3 pt-2 border-t border-amber-200/60 bg-white/75 space-y-2.5">
                      {filterStream.archived.map((el) =>
                        el.kind === 'turn'
                          ? renderTurnCard(el.turn, el.visibleItems)
                          : renderMilestone(el.milestone)
                      )}
                    </div>
                  )}
                </div>
              )}

            {/* 当前活跃故事流（按真实时序混排轮次卡片与里程碑横幅） */}
            {filterStream.active.map((el) =>
              el.kind === 'turn'
                ? renderTurnCard(el.turn, el.visibleItems)
                : renderMilestone(el.milestone)
            )}
          </>
        )}
      </div>
    </section>
  );
};
