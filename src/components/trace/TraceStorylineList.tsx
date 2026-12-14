/**
 * ============================================================
 * 【模块说明】扁平化轨迹故事线账本（src/components/trace/TraceStorylineList.tsx）
 * 【布局美学】
 *   参照 DeepSeek Harness (dsh) + Linear + Antigravity 2.0 极简平铺设计：
 *   - 彻底去除嵌套圆角卡片与彩色药丸堆叠，采用纯白画布 + 1px 细分割线 + 左侧 2px 深色选中指示条；
 *   - 顶部仅保留 34px 极简搜索/筛选发丝条；
 *   - 第 0 行「开局装配」单行收口，点击即可在右侧检查器完整查看规矩、工具、技能与系统提示词；
 *   - 支持「简版」（默认：聚焦每轮核心动手、改文件、答复与压缩/报错，3 秒看懂）与「全量」（100% 展开 Pi 全部 11 类原生条目、思考、子调用树与全部里程碑）。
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
  CornerDownRight,
  Cpu,
  Database,
  EyeOff,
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
  shortPathBase,
  TIME_CATEGORY_STYLE,
} from './traceUiUtils';

export type StorylineQuickFilter = 'all' | 'tools' | 'files' | 'errors';
export type TraceDetailMode = 'simple' | 'full';

/** 空会话尚无系统消息条目时用于选中「开局装配」的合成节点 ID */
export const LOADOUT_VIRTUAL_NODE_ID = '__loadout__';

export interface TraceStorylineListProps {
  /** 统一 4 层轨迹模型 */
  model: SessionTraceModel;
  /** 详情模式：简版（默认）/ 全量 */
  detailMode: TraceDetailMode;
  /** 当定位目标在简版下被隐藏时，自动切到全量确保必达 */
  onDetailModeChange: (mode: TraceDetailMode) => void;
  /** 视角范围：全会话 / 本轮 */
  scope: 'current_turn' | 'full_session';
  /** 切换全会话 / 本轮 */
  onScopeChange: (scope: 'current_turn' | 'full_session') => void;
  /** 当前右侧检查器选中的节点 ID */
  selectedNodeId: string | null;
  /** 点击任意行在右侧检查器展示详情 */
  onSelectNode: (nodeId: string) => void;
  /** 顶部耗时条图例触发的耗时类目筛选（null 表示不限） */
  activeTimeCategory: TraceTimeCategory | null;
  /** 清除耗时类目筛选 */
  onClearTimeCategory: () => void;
  /** 由顶栏控制的轮次折叠映射表 */
  collapsedTurns: Record<string, boolean>;
  /** 切换单个轮次的折叠状态 */
  onToggleTurnCollapse: (turnId: string) => void;
  /** 确保某轮次处于展开状态（供跳转定位时使用） */
  onEnsureTurnExpanded: (turnId: string) => void;
  /** 外部请求平滑滚动定位到指定节点 */
  scrollToNodeRequest?: { nodeId: string; nonce: number } | null;
  /** 点击轮次头部快捷按钮跳回对话 */
  onJumpToChat?: (anchor: TraceJumpAnchor) => void;
  /** 点击分叉徽章打开原生分支树抽屉 */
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

/** 简版模式下是否展示该轮内节点（聚焦动手、答复与异常，隐藏中间思考与补丁噪音） */
function isVisibleInDetailMode(item: TraceTimelineItem, detailMode: TraceDetailMode): boolean {
  if (detailMode === 'full') return true;
  if (item.status === 'error') return true;
  return (
    item.kind === 'tool' ||
    item.kind === 'bash_execution' ||
    item.kind === 'assistant' ||
    item.kind === 'retry' ||
    item.kind === 'extension_error'
  );
}

/** 简版模式下是否展示该里程碑（仅保留上下文瘦身、分支摘要、报错与重试） */
function isMilestoneVisibleInDetailMode(
  m: TraceMilestoneBanner,
  detailMode: TraceDetailMode
): boolean {
  if (detailMode === 'full') return true;
  return (
    m.kind === 'compaction' ||
    m.kind === 'branch_summary' ||
    m.kind === 'extension_error' ||
    m.kind === 'retry'
  );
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

/** 判断某条时间线项是否满足当前筛选、耗时类目与模式条件 */
function itemMatchesFilter(
  item: TraceTimelineItem,
  detailMode: TraceDetailMode,
  quickFilter: StorylineQuickFilter,
  activeTimeCategory: TraceTimeCategory | null,
  showLowLevelCustom: boolean
): boolean {
  if (item.isLowLevelCustom && !showLowLevelCustom) return false;
  if (!isVisibleInDetailMode(item, detailMode)) return false;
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

/** 判断里程碑是否匹配当前模式、筛选与搜索条件 */
function milestoneMatches(
  m: TraceMilestoneBanner,
  detailMode: TraceDetailMode,
  quickFilter: StorylineQuickFilter,
  activeTimeCategory: TraceTimeCategory | null,
  showLowLevelCustom: boolean,
  q: string
): boolean {
  if (m.isLowLevelCustom && !showLowLevelCustom) return false;
  if (!isMilestoneVisibleInDetailMode(m, detailMode)) return false;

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

/** 里程碑行极简色点（克制无彩虹块） */
function getMilestoneDotClass(tone: TraceMilestoneBanner['tone']): string {
  switch (tone) {
    case 'amber':
      return 'bg-amber-400';
    case 'teal':
      return 'bg-teal-500';
    case 'blue':
      return 'bg-blue-400';
    case 'rose':
      return 'bg-rose-500';
    case 'violet':
      return 'bg-violet-400';
    case 'zinc':
    default:
      return 'bg-zinc-400';
  }
}

export const TraceStorylineList: React.FC<TraceStorylineListProps> = ({
  model,
  detailMode,
  onDetailModeChange,
  scope,
  onScopeChange,
  selectedNodeId,
  onSelectNode,
  activeTimeCategory,
  onClearTimeCategory,
  collapsedTurns,
  onToggleTurnCollapse,
  onEnsureTurnExpanded,
  scrollToNodeRequest,
  onJumpToChat,
  onOpenTreeDrawer,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const handledScrollNonceRef = useRef<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState<StorylineQuickFilter>('all');
  const [showLowLevelCustom, setShowLowLevelCustom] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [expandedRepeatGroups, setExpandedRepeatGroups] = useState<Record<string, boolean>>({});
  const [collapsedNestedIds, setCollapsedNestedIds] = useState<Record<string, boolean>>({});

  // 持有定位所需最新上下文引用，严格按 nonce 去重，防止切视角或流式刷新时误劫持滚动/清空搜索
  const scrollCtxRef = useRef({
    model,
    detailMode,
    onDetailModeChange,
    scope,
    onScopeChange,
    activeTimeCategory,
    onClearTimeCategory,
    searchQuery,
    quickFilter,
    onEnsureTurnExpanded,
  });
  scrollCtxRef.current = {
    model,
    detailMode,
    onDetailModeChange,
    scope,
    onScopeChange,
    activeTimeCategory,
    onClearTimeCategory,
    searchQuery,
    quickFilter,
    onEnsureTurnExpanded,
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();

  // 当前视角下展示的主流与归档流
  const { activeElements, archivedElements } = useMemo(() => {
    if (scope === 'current_turn') {
      const allTurns = [...model.archivedTurns, ...model.turns];
      const latestTurn = allTurns[allTurns.length - 1];
      return {
        activeElements: latestTurn
          ? ([{ kind: 'turn', turn: latestTurn }] as TraceStoryElement[])
          : [],
        archivedElements: [] as TraceStoryElement[],
      };
    }
    return {
      activeElements: model.storyStream,
      archivedElements: model.archivedStoryStream,
    };
  }, [scope, model.archivedTurns, model.turns, model.storyStream, model.archivedStoryStream]);

  // 过滤故事流：按 简版/全量、快捷筛选、耗时类目与搜索关键词过滤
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
              detailMode,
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
          if (
            !itemMatchesFilter(
              item,
              detailMode,
              quickFilter,
              activeTimeCategory,
              showLowLevelCustom
            )
          ) {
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
    detailMode,
    quickFilter,
    activeTimeCategory,
    showLowLevelCustom,
    normalizedQuery,
  ]);

  // 搜索或筛选命中压缩归档历史时，自动展开归档区
  useEffect(() => {
    if (
      (normalizedQuery || quickFilter !== 'all' || activeTimeCategory !== null) &&
      filterStream.archived.length > 0
    ) {
      setArchivedOpen(true);
    }
  }, [normalizedQuery, quickFilter, activeTimeCategory, filterStream.archived.length]);

  // 响应外部平滑滚动定位请求（耗时条点击 / 热变更点击等）
  useEffect(() => {
    if (!scrollToNodeRequest?.nodeId) return;
    if (handledScrollNonceRef.current === scrollToNodeRequest.nonce) return;
    handledScrollNonceRef.current = scrollToNodeRequest.nonce;

    const {
      model: curModel,
      detailMode: curDetailMode,
      onDetailModeChange: changeDetailMode,
      scope: curScope,
      onScopeChange: changeScope,
      activeTimeCategory: curTimeCat,
      onClearTimeCategory: clearTimeCat,
      searchQuery: curQuery,
      quickFilter: curFilter,
      onEnsureTurnExpanded: ensureTurnExpanded,
    } = scrollCtxRef.current;

    const targetId = scrollToNodeRequest.nodeId;
    const targetRecord = curModel.nodeMap[targetId];

    // 0. 若目标节点仅在全量模式可见（例如思考块、系统热更新、缓存预热、底层 custom），自动切至全量确保可见
    if (targetRecord && curDetailMode === 'simple') {
      const k = targetRecord.plainDetail.kind;
      const isHiddenEvent =
        k === 'thinking' ||
        (k === 'system' && !targetRecord.plainDetail.isInitial) ||
        (k === 'event' &&
          !['retry', 'extension_error'].includes(targetRecord.plainDetail.eventType));
      if (isHiddenEvent) {
        changeDetailMode('full');
      }
    }

    if (
      targetRecord &&
      targetRecord.plainDetail.kind === 'event' &&
      targetRecord.plainDetail.eventType.startsWith('custom:')
    ) {
      setShowLowLevelCustom(true);
      if (curDetailMode === 'simple') changeDetailMode('full');
    }

    if (curQuery.trim()) setSearchQuery('');
    if (curFilter !== 'all') setQuickFilter('all');
    if (curTimeCat !== null) {
      const matchedSeg = curModel.summary.timeBarSegments.find((s) => s.nodeId === targetId);
      if (!matchedSeg || matchedSeg.category !== curTimeCat) {
        clearTimeCat();
      }
    }

    // 1. 若目标位于压缩归档区，自动切全会话并展开归档区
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
      const allTurns = [...curModel.archivedTurns, ...curModel.turns];
      const latestTurn = allTurns[allTurns.length - 1];
      const inLatest =
        latestTurn &&
        (latestTurn.userNodeId === targetId ||
          latestTurn.id === targetId ||
          latestTurn.collapsedItems.some(
            (it) => it.id === targetId || it.collapsedChildren?.some((c) => c.id === targetId)
          ));
      if (!inLatest && targetId !== curModel.loadout.initialSystemNodeId && targetId !== LOADOUT_VIRTUAL_NODE_ID) {
        changeScope('full_session');
      }
    }

    // 2. 若目标所在轮次被折叠或位于同类重复折叠组内，自动展开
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
        ensureTurnExpanded(t.id);
        break;
      }
    }

    // 3. 双 rAF 等待 DOM 提交后平滑滚入视口中央
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const root = scrollContainerRef.current;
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

  // 第 0 行「开局装配」数据
  const loadout = model.loadout;
  const loadoutTargetId = loadout.initialSystemNodeId || LOADOUT_VIRTUAL_NODE_ID;
  const isLoadoutRowSelected =
    selectedNodeId === loadoutTargetId || selectedNodeId === LOADOUT_VIRTUAL_NODE_ID;
  const hotPatches = loadout.patches.filter((p) => !p.isInitial);
  const litSkillCount = loadout.skills.filter((s) => s.hitCount > 0).length;
  const modelDisplay = loadout.identity.modelId || loadout.identity.modelName || '未选模型';
  const thinkingDisplay = loadout.identity.thinkingLevel || 'off';
  const workspaceShort = shortPathBase(loadout.identity.cwd);
  const loadoutSummaryMeta = [
    loadout.ruleFiles.length > 0 ? `规矩 ${loadout.ruleFiles.length}` : '',
    loadout.activeTools.length > 0 ? `工具 ${loadout.activeTools.length}` : '',
    loadout.skills.length > 0 ? `技能 ${litSkillCount}/${loadout.skills.length}` : '未挂载技能',
    loadout.mcpServers.length > 0 ? `MCP ${loadout.mcpServers.length}` : '未挂载外部 MCP',
    workspaceShort || '',
  ]
    .filter(Boolean)
    .join(' · ');

  /** 扁平行选中态通用样式：柔和浅灰底 + 左侧 2px 深墨色竖条（Linear/Antigravity 克制高亮） */
  const flatRowClasses = (isSelected: boolean, extraPadding = 'pl-8 pr-4 py-[7px]') =>
    `relative w-full text-left transition-colors cursor-pointer ${extraPadding} ${
      isSelected
        ? 'bg-[#F4F4F5] before:absolute before:left-0 before:top-0 before:bottom-0 before:w-[2px] before:bg-zinc-900'
        : 'bg-white hover:bg-[#FAFAFA]'
    }`;

  /** 渲染单条扁平动作行（思考 / 工具 / 答复 / 轮内热补丁与异常） */
  const renderTimelineRow = (item: TraceTimelineItem, isChild = false) => {
    const isSelected = selectedNodeId === item.id;
    const dur = formatTraceDuration(item.durationMs, item.isDurationEstimated);
    const hasRepeats = !isChild && item.repeatCount > 1 && Boolean(item.collapsedChildren?.length);
    const isRepeatExpanded = Boolean(expandedRepeatGroups[item.id]);
    const hasNested = Boolean(item.nestedCalls && item.nestedCalls.calls.length > 0);
    const isNestedCollapsed = Boolean(collapsedNestedIds[item.id]);
    const padClass = isChild ? 'pl-12 pr-4 py-[6px]' : 'pl-8 pr-4 py-[7px]';

    // 1. 思考行（仅全量模式展示）
    if (item.kind === 'thinking') {
      const intentText = item.thinkingMeta?.redacted
        ? '安全折叠思考块（厂商已脱敏）'
        : item.thinkingMeta?.intent || item.title;
      return (
        <div
          key={item.id}
          data-trace-node-id={item.id}
          className="border-b border-[#F4F4F6] last:border-b-0"
        >
          <button
            type="button"
            onClick={() => onSelectNode(item.id)}
            className={flatRowClasses(isSelected, padClass)}
          >
            <div className="flex items-center gap-2 min-w-0">
              {item.isStreaming ? (
                <Loader2 className="w-3.5 h-3.5 text-violet-500 animate-spin shrink-0" />
              ) : (
                <Brain className="w-3.5 h-3.5 text-violet-500/90 shrink-0" />
              )}
              <span className="w-[46px] text-[11px] font-medium text-violet-600/90 shrink-0">
                思考
              </span>
              <span className="text-[12.5px] text-zinc-600 truncate flex-1">{intentText}</span>
              {item.thinkingMeta && item.thinkingMeta.charCount > 0 && (
                <span className="text-[10.5px] font-mono text-zinc-400 shrink-0 tabular-nums">
                  {item.thinkingMeta.charCount >= 1000
                    ? `${(item.thinkingMeta.charCount / 1000).toFixed(1)}k字`
                    : `${item.thinkingMeta.charCount}字`}
                </span>
              )}
              {dur && (
                <span className="text-[11px] font-mono text-zinc-400 shrink-0 tabular-nums w-[46px] text-right">
                  {dur}
                </span>
              )}
            </div>
          </button>
        </div>
      );
    }

    // 2. 答复行
    if (item.kind === 'assistant') {
      const meta = item.assistantMeta;
      const isAbnormalStop =
        meta?.stopReason && !['stop', 'toolUse', 'pending'].includes(meta.stopReason);
      return (
        <div
          key={item.id}
          data-trace-node-id={item.id}
          className="border-b border-[#F4F4F6] last:border-b-0"
        >
          <button
            type="button"
            onClick={() => onSelectNode(item.id)}
            className={flatRowClasses(isSelected, padClass)}
          >
            <div className="flex items-start gap-2 min-w-0">
              <span className="mt-[2px] shrink-0">
                {item.isStreaming ? (
                  <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin" />
                ) : item.status === 'error' ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                ) : (
                  <MessageSquareText className="w-3.5 h-3.5 text-blue-500/90" />
                )}
              </span>

              <span
                className={`mt-[1px] w-[46px] text-[11px] font-medium shrink-0 ${
                  item.status === 'error' ? 'text-rose-600' : 'text-blue-600/90'
                }`}
              >
                答复
              </span>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`text-[12.5px] truncate flex-1 ${
                      item.status === 'error' ? 'text-rose-700 font-medium' : 'text-zinc-800'
                    }`}
                  >
                    {meta?.preview || item.title}
                  </span>
                  {isAbnormalStop && meta?.stopReasonLabel && (
                    <span className="text-[10.5px] text-amber-700 shrink-0">
                      {meta.stopReasonLabel}
                    </span>
                  )}
                  {item.label && (
                    <span className="inline-flex items-center gap-0.5 text-[10.5px] text-amber-700 shrink-0">
                      <Bookmark className="w-2.5 h-2.5" />
                      {item.label}
                    </span>
                  )}
                  {item.contextEdit && (
                    <span className="inline-flex items-center gap-0.5 text-[10.5px] text-zinc-400 shrink-0">
                      <Scissors className="w-2.5 h-2.5" />
                      {item.contextEdit.mode === 'omitted' ? '已剔除' : '已替换'}
                    </span>
                  )}
                  {detailMode === 'full' && typeof meta?.totalTokens === 'number' && meta.totalTokens > 0 && (
                    <span className="hidden sm:inline text-[10.5px] font-mono text-zinc-400 shrink-0 tabular-nums">
                      {formatTokenCount(meta.totalTokens)}
                    </span>
                  )}
                  {dur && (
                    <span className="text-[11px] font-mono text-zinc-400 shrink-0 tabular-nums w-[46px] text-right">
                      {dur}
                    </span>
                  )}
                </div>

                {item.errorSnippet && (
                  <div className="mt-1 text-[11px] font-mono text-rose-600 truncate">
                    {item.errorSnippet}
                  </div>
                )}
              </div>
            </div>
          </button>
        </div>
      );
    }

    // 3. 工具调用 / 直接命令 / 轮内热变更与异常
    const isToolKind = item.kind === 'tool' || item.kind === 'bash_execution';
    const roleLabel = isToolKind ? item.actionBadge : item.originTag;

    return (
      <div
        key={item.id}
        data-trace-node-id={item.id}
        className="border-b border-[#F4F4F6] last:border-b-0"
      >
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
          className={flatRowClasses(isSelected, padClass)}
        >
          <div className="flex items-center gap-2 min-w-0">
            {/* 克制语义状态图标 */}
            {item.status === 'running' ? (
              <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />
            ) : item.status === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
            ) : item.status === 'warning' ? (
              <RefreshCw className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            ) : item.status === 'done' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500/90 shrink-0" />
            ) : item.kind === 'system_patch' ? (
              <Zap className="w-3.5 h-3.5 text-violet-500 shrink-0" />
            ) : item.kind === 'custom_message' ? (
              <Puzzle className="w-3.5 h-3.5 text-teal-600 shrink-0" />
            ) : (
              <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 mx-[4px] shrink-0" />
            )}

            {/* 固定列宽克制动作标（无彩虹药丸底色，对齐如工程账本） */}
            <span
              className={`w-[46px] text-[11px] font-medium truncate shrink-0 ${
                item.status === 'error'
                  ? 'text-rose-600'
                  : item.category === 'mcp'
                    ? 'text-cyan-700'
                    : item.category === 'skill'
                      ? 'text-violet-600'
                      : item.category === 'rule'
                        ? 'text-amber-700'
                        : 'text-zinc-500'
              }`}
              title={roleLabel}
            >
              {roleLabel}
            </span>

            {/* 单行大白话动作标题 */}
            <span
              className={`text-[12.5px] truncate flex-1 ${
                item.status === 'error' ? 'text-rose-700 font-medium' : 'text-zinc-800'
              }`}
              title={item.subtitle ? `${item.title}\n${item.subtitle}` : item.title}
            >
              {item.title}
            </span>

            {/* 仅在简版下对嵌套子调用展示轻巧步数提示；全量下直接展示下方缩进子树 */}
            {detailMode === 'simple' && hasNested && item.nestedCalls && (
              <span className="text-[10.5px] text-cyan-700/80 shrink-0">
                含 {item.nestedCalls.calls.length} 步
              </span>
            )}

            {/* 红绿 Diff 行数统计 */}
            {item.diffStat && (item.diffStat.added > 0 || item.diffStat.removed > 0) && (
              <span className="inline-flex items-center gap-1 text-[11px] font-mono shrink-0 tabular-nums">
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
                className="inline-flex items-center gap-0.5 text-[10.5px] text-cyan-700 shrink-0"
                title="包含内联图片/截图，点击在右侧查看"
              >
                <ImageIcon className="w-3 h-3" />
              </span>
            )}

            {/* 隐式注入/仅本地微标（仅全量展示，简版保持极致干净） */}
            {detailMode === 'full' && item.excludeFromContext && (
              <span className="text-[10px] text-zinc-400 shrink-0">仅本地</span>
            )}
            {detailMode === 'full' && item.isHiddenFromTui && (
              <span
                className="inline-flex items-center gap-0.5 text-[10px] text-violet-600 shrink-0"
                title="此扩展消息未在主聊天流显示，但已注入给 AI 可见"
              >
                <EyeOff className="w-2.5 h-2.5" />
                隐式
              </span>
            )}

            {/* 书签/裁剪微标 */}
            {item.label && (
              <span className="inline-flex items-center gap-0.5 text-[10.5px] text-amber-700 shrink-0">
                <Bookmark className="w-2.5 h-2.5" />
                {item.label}
              </span>
            )}
            {item.contextEdit && (
              <span className="inline-flex items-center gap-0.5 text-[10.5px] text-zinc-400 shrink-0">
                <Scissors className="w-2.5 h-2.5" />
              </span>
            )}

            {/* 同类重复折叠按钮 */}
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
                className="px-1.5 py-[1px] rounded bg-[#F1F2F4] hover:bg-zinc-200 text-[10.5px] font-mono text-zinc-600 shrink-0 cursor-pointer transition-colors"
                title={`点击${isRepeatExpanded ? '收起' : '展开'}这 ${item.repeatCount} 次同类动作`}
              >
                ×{item.repeatCount}
              </button>
            )}

            {/* 右对齐等宽耗时 */}
            {dur && (
              <span className="text-[11px] font-mono text-zinc-400 shrink-0 tabular-nums w-[46px] text-right">
                {dur}
              </span>
            )}
          </div>

          {item.errorSnippet && (
            <div className="mt-1 ml-[62px] text-[11px] font-mono text-rose-600 truncate">
              {item.errorSnippet}
            </div>
          )}
        </div>

        {/* 展开的重复同类明细 */}
        {hasRepeats && isRepeatExpanded && item.collapsedChildren && (
          <div className="bg-[#FAFAFB] border-t border-[#F4F4F6]">
            {item.collapsedChildren.map((child) => renderTimelineRow(child, true))}
          </div>
        )}

        {/* 全量模式下展开的工具内部嵌套子调用树（nestedCalls） */}
        {detailMode === 'full' && hasNested && item.nestedCalls && (
          <div className="pl-12 pr-4 py-1 bg-[#FAFAFB]/70 border-t border-[#F4F4F6] space-y-0.5">
            <button
              type="button"
              onClick={() =>
                setCollapsedNestedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
              }
              className="inline-flex items-center gap-1 py-0.5 text-[11px] text-zinc-500 hover:text-zinc-800 cursor-pointer"
            >
              {isNestedCollapsed ? (
                <ChevronRight className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
              <CornerDownRight className="w-3 h-3 text-cyan-600/80" />
              <span>内部连招 {item.nestedCalls.calls.length} 步</span>
            </button>

            {!isNestedCollapsed && (
              <div className="pl-4 border-l border-[#E4E4E7] space-y-0.5">
                {item.nestedCalls.calls.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => onSelectNode(item.id)}
                    className="w-full py-1 px-2 rounded hover:bg-[#F1F2F4]/80 flex items-center justify-between gap-2 text-left text-[11.5px] text-zinc-600 cursor-pointer transition-colors"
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
                      <span className="text-[10.5px] font-mono text-zinc-400 shrink-0 tabular-nums">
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

  /** 渲染扁平轮次分段（零圆角卡片套娃：干净的分段头 + 平铺步骤行） */
  const renderTurnSection = (turn: TraceTurnCard, visibleItems: TraceTimelineItem[]) => {
    const isCollapsed = Boolean(collapsedTurns[turn.id]);
    const isUserSelected = Boolean(turn.userNodeId && selectedNodeId === turn.userNodeId);
    const turnDur = formatTraceDuration(turn.durationMs, turn.isDurationEstimated);
    const imageAttachCount = turn.userAttachments.filter((a) => a.kind === 'image').length;
    const fileAttachCount = turn.userAttachments.filter((a) => a.kind === 'file').length;

    return (
      <section
        key={turn.id}
        data-trace-node-id={turn.userNodeId || turn.id}
        className="border-b border-[#ECECEE]"
      >
        {/* 轮次分段头：干净浅灰底 + 左侧 2px 选中指示 */}
        <div
          className={`group/turn relative px-3.5 py-2 flex items-center justify-between gap-2 transition-colors ${
            isUserSelected
              ? 'bg-[#EFEFF2] before:absolute before:left-0 before:top-0 before:bottom-0 before:w-[2px] before:bg-zinc-900'
              : 'bg-[#FAFAFB] hover:bg-[#F4F4F6]'
          } ${isCollapsed ? '' : 'border-b border-[#F1F2F4]'}`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => onToggleTurnCollapse(turn.id)}
              className="p-0.5 rounded text-zinc-400 hover:text-zinc-800 transition-colors cursor-pointer shrink-0"
              title={isCollapsed ? '展开本轮' : '收起本轮'}
            >
              {isCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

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
              className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer"
            >
              <span className="font-mono text-[11px] font-semibold text-zinc-400 shrink-0">
                #{turn.turnNo}
              </span>
              <span
                className="text-[12.5px] font-medium text-zinc-900 truncate flex-1"
                title={turn.userPreview}
              >
                {turn.userPreview || '（继续执行）'}
              </span>
            </div>
          </div>

          {/* 轮次右侧克制附属信息（无重框药丸） */}
          <div className="flex items-center gap-2 shrink-0 text-[11px] text-zinc-400">
            {imageAttachCount > 0 && (
              <span className="inline-flex items-center gap-0.5 text-zinc-500" title="附带图片">
                <ImageIcon className="w-3 h-3 text-zinc-400" />
                {imageAttachCount}
              </span>
            )}
            {fileAttachCount > 0 && (
              <span className="inline-flex items-center gap-0.5 text-zinc-500" title="关联附件">
                <Paperclip className="w-3 h-3 text-zinc-400" />
                {fileAttachCount}
              </span>
            )}
            {turn.branchFork && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenTreeDrawer?.();
                }}
                title={`该处共有 ${turn.branchFork.branchCount} 条分支，点击打开分支树`}
                className="inline-flex items-center gap-0.5 text-teal-700 hover:text-teal-900 cursor-pointer"
              >
                <GitBranch className="w-3 h-3" />
                <span>分支 {turn.branchFork.branchCount}</span>
              </button>
            )}
            {turn.label && (
              <span className="inline-flex items-center gap-0.5 text-amber-700">
                <Bookmark className="w-3 h-3" />
                <span className="max-w-[72px] truncate">{turn.label}</span>
              </span>
            )}
            {detailMode === 'simple' && turn.counts.thinking > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDetailModeChange('full');
                }}
                className="hidden sm:inline text-[10.5px] text-zinc-400 hover:text-violet-600 transition-colors cursor-pointer"
                title="点击切至「全量」展开本轮思考推理步骤"
              >
                {turn.counts.thinking} 思考
              </button>
            )}
            {turn.counts.errors > 0 && (
              <span className="text-rose-600 font-medium">{turn.counts.errors} 异常</span>
            )}
            {turn.isStreaming && (
              <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                运行中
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
                className="p-1 rounded text-zinc-400 opacity-70 group-hover/turn:opacity-100 hover:text-zinc-900 hover:bg-zinc-200/70 transition-all cursor-pointer"
                title="回到对话流定位此轮"
              >
                <MessageSquare className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* 轮次平铺步骤列表 */}
        {!isCollapsed && (
          <div className="bg-white">
            {visibleItems.length === 0 ? (
              <div className="pl-8 pr-4 py-2 text-[11.5px] text-zinc-400">
                {turn.isStreaming
                  ? '正在等待模型响应…'
                  : detailMode === 'simple' && turn.collapsedItems.length > 0
                    ? '本轮仅含中间思考步骤，切至「全量」可查看明细'
                    : '本轮无匹配筛选条件的步骤'}
              </div>
            ) : (
              visibleItems.map((item) => renderTimelineRow(item))
            )}
          </div>
        )}
      </section>
    );
  };

  /** 渲染克制 30px 扁平里程碑行（彻底告别悬浮彩虹大胶囊，并自动去除与 badge 重复的前缀词） */
  const renderMilestoneRow = (m: TraceMilestoneBanner) => {
    const isSelected = selectedNodeId === m.id;
    let displayTitle = m.title;
    if (m.badge) {
      const escapedBadge = m.badge.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const stripped = displayTitle
        .replace(new RegExp(`^${escapedBadge}[：:\\s·-]+`), '')
        .replace(/^分支切换摘要[：:\\s]+/, '');
      if (stripped.trim()) displayTitle = stripped.trim();
    }
    return (
      <div
        key={m.id}
        data-trace-node-id={m.id}
        className="border-b border-[#F1F2F4]"
      >
        <button
          type="button"
          onClick={() => onSelectNode(m.id)}
          className={`relative w-full px-4 py-1.5 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
            isSelected
              ? 'bg-[#F4F4F5] before:absolute before:left-0 before:top-0 before:bottom-0 before:w-[2px] before:bg-zinc-900'
              : 'bg-[#FAFAFB]/60 hover:bg-[#F4F4F6]'
          }`}
          title={m.subtitle ? `${m.title}\n${m.subtitle}` : m.title}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${getMilestoneDotClass(m.tone)}`} />
            {m.badge && (
              <span className="text-[11px] font-medium text-zinc-500 shrink-0">{m.badge}</span>
            )}
            <span className="text-[11.5px] text-zinc-700 truncate">{displayTitle}</span>
          </div>
          {m.timestamp && (
            <span className="text-[10.5px] font-mono text-zinc-400 shrink-0 tabular-nums">
              {formatTraceClock(m.timestamp)}
            </span>
          )}
        </button>
      </div>
    );
  };

  const quickFilterTabs: Array<{ id: StorylineQuickFilter; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'tools', label: '动手' },
    { id: 'files', label: '改文件' },
    { id: 'errors', label: '报错' },
  ];

  const hasAnyStoryData =
    model.turns.length > 0 || model.archivedTurns.length > 0 || model.milestones.length > 0;
  const totalRenderedCount = filterStream.active.length + filterStream.archived.length;

  const archivedLastTurnNo =
    model.archivedTurns.length > 0
      ? model.archivedTurns[model.archivedTurns.length - 1].turnNo
      : model.archivedCompaction?.archivedTurnCount || 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-white overflow-hidden">
      {/* ==================== 极简 34px 搜索与筛选发丝栏 ==================== */}
      <div className="h-[34px] px-3 border-b border-[#ECECEE] bg-white flex items-center justify-between gap-2 shrink-0">
        {/* 无框极简搜索输入框 */}
        <div className="flex items-center gap-1.5 flex-1 min-w-[120px]">
          <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索步骤、文件或命令…"
            className="w-full h-6 bg-transparent outline-none text-[12px] text-zinc-800 placeholder:text-zinc-400"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer shrink-0"
              title="清空搜索"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* 右侧克制微筛选标签 */}
        <div className="flex items-center gap-1 shrink-0">
          {quickFilterTabs.map((tab) => {
            const active = quickFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setQuickFilter(tab.id)}
                className={`h-[22px] px-2 rounded text-[11px] transition-colors cursor-pointer ${
                  active
                    ? tab.id === 'errors'
                      ? 'bg-rose-50 text-rose-700 font-medium'
                      : 'bg-[#F1F2F4] text-zinc-900 font-medium'
                    : 'text-zinc-500 hover:text-zinc-800 hover:bg-[#F8F9FA]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}

          {activeTimeCategory && (
            <button
              type="button"
              onClick={onClearTimeCategory}
              className={`inline-flex items-center gap-1 h-[22px] px-2 rounded text-[10.5px] border cursor-pointer ${TIME_CATEGORY_STYLE[activeTimeCategory].activePillClass}`}
              title="点击取消该耗时类目筛选"
            >
              <span>{TIME_CATEGORY_STYLE[activeTimeCategory].label}</span>
              <X className="w-2.5 h-2.5" />
            </button>
          )}

          {detailMode === 'full' && model.lowLevelCustomCount > 0 && (
            <button
              type="button"
              onClick={() => setShowLowLevelCustom((v) => !v)}
              className={`inline-flex items-center gap-1 h-[22px] px-2 rounded text-[10.5px] transition-colors cursor-pointer ${
                showLowLevelCustom
                  ? 'bg-[#F1F2F4] text-zinc-900 font-medium'
                  : 'text-zinc-400 hover:text-zinc-700 hover:bg-[#F8F9FA]'
              }`}
              title="显示/隐藏扩展底层状态条目（custom，不进入 LLM 上下文）"
            >
              <Database className="w-3 h-3" />
              <span>底层 {model.lowLevelCustomCount}</span>
            </button>
          )}
        </div>
      </div>

      {/* ==================== 扁平故事线独立滚动区 ==================== */}
      <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-y-auto bg-white">
        {/* 第 0 行：开局装配（固定 1 行收口，点此在右侧检查器完整查看规矩/工具/技能/系统提示词） */}
        <div
          data-trace-node-id={loadoutTargetId}
          className="border-b border-[#ECECEE]"
        >
          <button
            type="button"
            onClick={() => onSelectNode(loadoutTargetId)}
            className={`relative w-full px-4 py-2 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
              isLoadoutRowSelected
                ? 'bg-[#F4F4F5] before:absolute before:left-0 before:top-0 before:bottom-0 before:w-[2px] before:bg-zinc-900'
                : 'bg-white hover:bg-[#FAFAFA]'
            }`}
            title="点击在右侧检查器查看本场开局装配（模型、规矩 AGENTS.md、工具箱、技能点亮状态与系统提示词）"
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Cpu className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span className="text-[12px] font-medium text-zinc-800 shrink-0">开局装配</span>
              <span className="font-mono text-[11px] text-zinc-500 truncate max-w-[170px]">
                {modelDisplay}
              </span>
              <span className="text-[11px] text-zinc-400 shrink-0 hidden sm:inline">
                ({thinkingDisplay})
              </span>
              <span className="text-zinc-300 shrink-0 hidden md:inline">·</span>
              <span className="text-[11px] text-zinc-400 truncate hidden md:inline">
                {loadoutSummaryMeta}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0 text-[11px]">
              {hotPatches.length > 0 && (
                <span className="inline-flex items-center gap-1 text-violet-600 font-medium">
                  <Zap className="w-3 h-3" />
                  热变更 {hotPatches.length}
                </span>
              )}
              <ChevronRight className="w-3.5 h-3.5 text-zinc-300" />
            </div>
          </button>
        </div>

        {/* 主体故事流 */}
        {!hasAnyStoryData ? (
          <div className="px-6 py-16 text-center space-y-2">
            <div className="w-8 h-8 mx-auto rounded-full bg-[#F8F9FA] border border-[#ECECEE] flex items-center justify-center text-zinc-400">
              <Wrench className="w-3.5 h-3.5" />
            </div>
            <p className="text-[13px] font-medium text-zinc-700">尚未产生执行轨迹</p>
            <p className="text-[12px] text-zinc-400 max-w-[320px] mx-auto leading-relaxed">
              在「对话」中发送第一条消息后，这里会按轮次实时记录每一步动手、思考、代码修改与耗时占比。
            </p>
          </div>
        ) : totalRenderedCount === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-[12.5px] text-zinc-500">当前筛选条件下暂无匹配步骤</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setQuickFilter('all');
                onClearTimeCategory();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#ECECEE] text-[11.5px] text-zinc-700 hover:bg-[#F8F9FA] cursor-pointer"
            >
              重置筛选
            </button>
          </div>
        ) : (
          <>
            {/* 压缩前早期历史：低调单行折叠条（无刺眼黄框） */}
            {scope === 'full_session' &&
              model.archivedStoryStream.length > 0 &&
              filterStream.archived.length > 0 && (
                <div className="border-b border-[#ECECEE]">
                  <div className="px-3.5 py-2 bg-[#FAFAFA] flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setArchivedOpen((v) => !v)}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left text-[12px] text-zinc-600 hover:text-zinc-900 cursor-pointer"
                    >
                      {archivedOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      )}
                      <Archive className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <span className="truncate font-medium text-zinc-700">
                        压缩前早期历史 · 第 1~{archivedLastTurnNo} 轮
                      </span>
                      {model.archivedCompaction?.tokensBefore && (
                        <span className="text-[11px] text-zinc-400 shrink-0 hidden sm:inline">
                          释放前 {formatTokenCount(model.archivedCompaction.tokensBefore)}
                        </span>
                      )}
                      {typeof model.archivedCompaction?.savedPercent === 'number' && (
                        <span className="text-[11px] text-emerald-700 shrink-0">
                          省 {model.archivedCompaction.savedPercent}%
                        </span>
                      )}
                    </button>

                    {model.archivedCompaction?.nodeId && (
                      <button
                        type="button"
                        onClick={() => onSelectNode(model.archivedCompaction!.nodeId)}
                        className="text-[11px] text-zinc-500 hover:text-zinc-900 shrink-0 cursor-pointer"
                      >
                        查看摘要
                      </button>
                    )}
                  </div>

                  {archivedOpen && (
                    <div className="border-t border-[#F1F2F4] border-l-2 border-l-zinc-200 ml-2">
                      {filterStream.archived.map((el) =>
                        el.kind === 'turn'
                          ? renderTurnSection(el.turn, el.visibleItems)
                          : renderMilestoneRow(el.milestone)
                      )}
                    </div>
                  )}
                </div>
              )}

            {/* 当前活跃故事流 */}
            {filterStream.active.map((el) =>
              el.kind === 'turn'
                ? renderTurnSection(el.turn, el.visibleItems)
                : renderMilestoneRow(el.milestone)
            )}
          </>
        )}
      </div>
    </div>
  );
};
