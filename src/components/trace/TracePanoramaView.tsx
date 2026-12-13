/**
 * ============================================================
 * 【模块说明】独立「轨迹」主画布工作台（src/components/trace/TracePanoramaView.tsx）
 * 【扁平双栏架构】
 *   参照 DeepSeek Harness (dsh) + Antigravity 2.0 极简克制美学：
 *   - 顶部仅保留 2 条纤薄平铺功能条（总高 ~70px，零卡片堆叠、零 KPI 九宫格）：
 *     1. Strip 1 (40px)：[简版 | 全量] 切换（默认简版）+ 单行精炼内联指标（耗时/轮次/Token缓存/可点文件清单/脑容量）+ [全会话 | 本轮] + 全折 + 刷新；
 *     2. Strip 2 (30px)：全宽 6px 交互式彩色耗时时间轴 + 右侧单行极简图例（悬停浮层零抖动，点击直达对应步骤或按类目筛选）；
 *   - 下方占满 90%+ 视口高度的纯白双栏（零外框套娃）：
 *     - 左列（~56%）：TraceStorylineList（34px 发丝搜索筛选条 + 第 0 行「开局装配」+ 扁平轮次与步骤账本）；
 *     - 中间：原生 ResizeHandle 可自由左右拖拽调宽（双击恢复默认 44%）；
 *     - 右列（~44%）：TraceInspectorPanel（下划线双页签白话详情 / 原始 JSON，支持开局装配总览、红绿 Diff、内联截图与 Token 账单）。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  FileCode2,
  RefreshCw,
} from 'lucide-react';
import type {
  SessionTraceModel,
  TraceJumpAnchor,
  TraceNodeRecord,
  TraceTimeBarSegment,
  TraceTimeCategory,
} from '../../types/trace';
import { ResizeHandle } from '../ResizeHandle';
import {
  LOADOUT_VIRTUAL_NODE_ID,
  TraceStorylineList,
  type TraceDetailMode,
} from './TraceStorylineList';
import { TraceInspectorPanel } from './TraceInspectorPanel';
import {
  formatCostUsd,
  formatTokenCount,
  formatTraceDuration,
  TIME_CATEGORY_STYLE,
} from './traceUiUtils';

const MIN_INSPECTOR_WIDTH = 340;
const MAX_INSPECTOR_WIDTH = 680;
const MIN_LEFT_COLUMN_WIDTH = 380;

/** 耗时图例精简短词（单行零换行） */
const SHORT_TIME_LABEL: Record<TraceTimeCategory, string> = {
  thinking: '思考',
  generation: '生成',
  core_tool: '工具',
  external_tool: '外部',
  overhead: '开销',
};

export interface TracePanoramaViewProps {
  /** 统一 4 层轨迹模型（由 App.tsx 双层 useMemo 计算） */
  model: SessionTraceModel;
  /** 详情模式：简版（默认）/ 全量 */
  detailMode: TraceDetailMode;
  /** 切换简版 / 全量 */
  onDetailModeChange: (mode: TraceDetailMode) => void;
  /** 全会话 / 本轮 */
  scope: 'current_turn' | 'full_session';
  /** 切换全会话 / 本轮 */
  onScopeChange: (scope: 'current_turn' | 'full_session') => void;
  /** 当前选中的节点 ID */
  selectedNodeId: string | null;
  /** 更新选中节点 ID */
  onSelectNode: (nodeId: string | null) => void;
  /** 检查器当前页签 */
  inspectorTab: 'plain' | 'json';
  /** 切换检查器页签 */
  onInspectorTabChange: (tab: 'plain' | 'json') => void;
  /** 来自外部的滚动定位请求 */
  externalScrollRequest?: { nodeId: string; nonce: number } | null;
  /** 刷新会话轨迹与环境快照 */
  onRefresh?: () => void;
  /** 点击「定位到对话」切回聊天并高亮 */
  onJumpToChat?: (anchor: TraceJumpAnchor) => void;
  /** 点击「预览文件」在右侧 FilePreviewDrawer 打开 */
  onPreviewFile?: (filePath: string) => void;
  /** 快捷打开设置中心「扩展与习惯」 */
  onOpenExtensionsSettings?: () => void;
  /** 点击分叉点徽章打开原生分支树抽屉 */
  onOpenTreeDrawer?: () => void;
}

export const TracePanoramaView: React.FC<TracePanoramaViewProps> = ({
  model,
  detailMode,
  onDetailModeChange,
  scope,
  onScopeChange,
  selectedNodeId,
  onSelectNode,
  inspectorTab,
  onInspectorTabChange,
  externalScrollRequest = null,
  onRefresh,
  onJumpToChat,
  onPreviewFile,
  onOpenExtensionsSettings,
  onOpenTreeDrawer,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const filesPopoverRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1020);
  const [customInspectorWidth, setCustomInspectorWidth] = useState<number | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [activeTimeCategory, setActiveTimeCategory] = useState<TraceTimeCategory | null>(null);
  const [hoveredSeg, setHoveredSeg] = useState<TraceTimeBarSegment | null>(null);
  const [filesMenuOpen, setFilesMenuOpen] = useState(false);
  const [collapsedTurns, setCollapsedTurns] = useState<Record<string, boolean>>({});
  const [internalScrollReq, setInternalScrollReq] = useState<{
    nodeId: string;
    nonce: number;
  } | null>(null);

  // 监听主画布宽度，兼容窗口缩放、侧栏折展与右侧 FilePreviewDrawer 同开
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
    };
    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  // 点击外部关闭涉及文件浮层
  useEffect(() => {
    if (!filesMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (
        filesPopoverRef.current &&
        e.target instanceof Node &&
        !filesPopoverRef.current.contains(e.target)
      ) {
        setFilesMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [filesMenuOpen]);

  // 合并外部与内部滚动请求
  const effectiveScrollRequest = useMemo(() => {
    if (!externalScrollRequest) return internalScrollReq;
    if (!internalScrollReq) return externalScrollRequest;
    return externalScrollRequest.nonce >= internalScrollReq.nonce
      ? externalScrollRequest
      : internalScrollReq;
  }, [externalScrollRequest, internalScrollReq]);

  // 右侧检查器宽度（默认自适应 44%，拖拽范围 340~680px 且保证左列不挤压）
  const effectiveInspectorWidth = useMemo(() => {
    const dynamicMax = Math.max(
      280,
      Math.min(MAX_INSPECTOR_WIDTH, containerWidth - MIN_LEFT_COLUMN_WIDTH)
    );
    const dynamicMin = Math.min(MIN_INSPECTOR_WIDTH, dynamicMax);
    const desired =
      customInspectorWidth !== null ? customInspectorWidth : Math.round(containerWidth * 0.44);
    return Math.min(dynamicMax, Math.max(dynamicMin, desired));
  }, [containerWidth, customInspectorWidth]);

  const handleResizeInspector = useCallback(
    (dx: number) => {
      const dynamicMax = Math.max(
        280,
        Math.min(MAX_INSPECTOR_WIDTH, containerWidth - MIN_LEFT_COLUMN_WIDTH)
      );
      const dynamicMin = Math.min(MIN_INSPECTOR_WIDTH, dynamicMax);
      setCustomInspectorWidth((prev) => {
        const current = prev !== null ? prev : Math.round(containerWidth * 0.44);
        return Math.min(dynamicMax, Math.max(dynamicMin, Math.round(current - dx)));
      });
    },
    [containerWidth]
  );

  // 当前检查器展示的权威节点（兼容空会话点击第 0 行「开局装配」）
  const { activeNode, effectiveSelectedId, isLoadoutSelected } = useMemo(() => {
    if (selectedNodeId === LOADOUT_VIRTUAL_NODE_ID) {
      const initId = model.loadout.initialSystemNodeId;
      if (initId && model.nodeMap[initId]) {
        return {
          activeNode: model.nodeMap[initId] as TraceNodeRecord | null,
          effectiveSelectedId: initId,
          isLoadoutSelected: true,
        };
      }
      return {
        activeNode: null as TraceNodeRecord | null,
        effectiveSelectedId: LOADOUT_VIRTUAL_NODE_ID,
        isLoadoutSelected: true,
      };
    }

    if (selectedNodeId && model.nodeMap[selectedNodeId]) {
      const rec = model.nodeMap[selectedNodeId];
      return {
        activeNode: rec,
        effectiveSelectedId: rec.id,
        isLoadoutSelected: rec.id === model.loadout.initialSystemNodeId,
      };
    }

    if (model.defaultSelectedNodeId && model.nodeMap[model.defaultSelectedNodeId]) {
      const rec = model.nodeMap[model.defaultSelectedNodeId];
      return {
        activeNode: rec,
        effectiveSelectedId: rec.id,
        isLoadoutSelected: rec.id === model.loadout.initialSystemNodeId,
      };
    }

    // 空会话默认自动选中「开局装配」，让右侧检查器立即展示就绪环境而非冷清白板
    return {
      activeNode: null as TraceNodeRecord | null,
      effectiveSelectedId: LOADOUT_VIRTUAL_NODE_ID,
      isLoadoutSelected: true,
    };
  }, [selectedNodeId, model.nodeMap, model.defaultSelectedNodeId, model.loadout.initialSystemNodeId]);

  /** 点击耗时条切片或热变更节点：选中并平滑滚入左列视口 */
  const handleSelectAndScroll = useCallback(
    (nodeId: string) => {
      onSelectNode(nodeId);
      setInternalScrollReq({ nodeId, nonce: Date.now() });
    },
    [onSelectNode]
  );

  // 切换会话时重置局部折叠与耗时图例筛选态，防止跨会话串味
  useEffect(() => {
    setCollapsedTurns({});
    setActiveTimeCategory(null);
  }, [model.sessionId]);

  /** 点击耗时图例筛选（若在简版下点击「思考」则自动切至全量以免出现空白列表） */
  const handleToggleTimeCategory = useCallback(
    (cat: TraceTimeCategory) => {
      const next = activeTimeCategory === cat ? null : cat;
      setActiveTimeCategory(next);
      if (next === 'thinking' && detailMode === 'simple') {
        onDetailModeChange('full');
      }
    },
    [activeTimeCategory, detailMode, onDetailModeChange]
  );

  // 全折 / 全展控制
  const allTurnIds = useMemo(() => {
    const turns = scope === 'current_turn'
      ? [...model.archivedTurns, ...model.turns].slice(-1)
      : [...model.archivedTurns, ...model.turns];
    return turns.map((t) => t.id);
  }, [scope, model.archivedTurns, model.turns]);

  const areAllCollapsed =
    allTurnIds.length > 0 && allTurnIds.every((id) => Boolean(collapsedTurns[id]));

  const handleToggleCollapseAll = () => {
    if (areAllCollapsed) {
      setCollapsedTurns({});
    } else {
      const next: Record<string, boolean> = {};
      for (const id of allTurnIds) next[id] = true;
      setCollapsedTurns(next);
    }
  };

  const handleToggleTurnCollapse = useCallback((turnId: string) => {
    setCollapsedTurns((prev) => ({ ...prev, [turnId]: !prev[turnId] }));
  }, []);

  const handleEnsureTurnExpanded = useCallback((turnId: string) => {
    setCollapsedTurns((prev) => (prev[turnId] ? { ...prev, [turnId]: false } : prev));
  }, []);

  // 顶部内联摘要数据格式化
  const { summary } = model;
  const totalFiles = summary.modifiedFiles.length + summary.readFiles.length;
  const durationLabel =
    summary.activeDurationMs > 0
      ? formatTraceDuration(summary.activeDurationMs, summary.isDurationEstimated)
      : '—';
  const costText = summary.tokens.showCost ? formatCostUsd(summary.tokens.costUsd) : '';
  const ctxPct =
    typeof summary.contextUsage.percent === 'number'
      ? Math.min(100, Math.max(0, Math.round(summary.contextUsage.percent)))
      : null;

  const durationTooltip = [
    summary.isDurationEstimated
      ? '有效执行总耗时（仅按轮次实际运行累加，已剔除空闲停顿；带 ~ 表示含时间戳推算）'
      : '有效执行总耗时（已剔除用户空闲停顿）',
    summary.latestTtftMs !== null
      ? `最近首字延迟 (TTFT)：${formatTraceDuration(summary.latestTtftMs)}`
      : '',
    summary.latestTps !== null ? `最近吐字速率：${summary.latestTps} tok/s` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const tokenTooltip = [
    `全口径总计：${summary.tokens.totalTokens.toLocaleString()} tokens`,
    `• 常规输入：${summary.tokens.input.toLocaleString()}`,
    `• 缓存命中读：${summary.tokens.cacheRead.toLocaleString()}`,
    `• 缓存写入：${summary.tokens.cacheWrite.toLocaleString()}`,
    `• 模型输出：${summary.tokens.output.toLocaleString()}${
      summary.tokens.reasoning > 0
        ? `（其中思考推理 ${summary.tokens.reasoning.toLocaleString()}，已包含在输出中）`
        : ''
    }`,
    summary.tokens.breakdown.nestedToolTokens > 0
      ? `• 嵌套子工具开销：${summary.tokens.breakdown.nestedToolTokens.toLocaleString()}`
      : '',
    summary.tokens.breakdown.summaryTokens > 0
      ? `• 压缩/分支摘要开销：${summary.tokens.breakdown.summaryTokens.toLocaleString()}`
      : '',
    summary.tokens.breakdown.standaloneUsageTokens > 0
      ? `• 独立计费（如缓存预热）：${summary.tokens.breakdown.standaloneUsageTokens.toLocaleString()}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const ctxTooltip = [
    summary.contextUsage.tokens !== null && summary.contextUsage.contextWindow !== null
      ? `当前上下文占用：${summary.contextUsage.tokens.toLocaleString()} / ${summary.contextUsage.contextWindow.toLocaleString()} tokens`
      : '等待首次响应计量上下文占用',
    summary.contextUsage.compactionCount > 0
      ? `本场已上下文瘦身 ${summary.contextUsage.compactionCount} 次`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const activeLegendCategories = summary.timeBarLegend.filter((b) => b.durationMs > 0);
  const minSegWidth = summary.timeBarSegments.length > 100 ? '2px' : '3px';

  return (
    <div
      ref={containerRef}
      className="relative flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-white border-t border-[#ECECEE]"
    >
      {/* 拖拽检查器分栏时的微尺寸提示 */}
      {isDraggingSplit && (
        <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-50 px-2.5 py-1 rounded-full bg-zinc-900/85 text-white text-[11px] font-mono shadow-sm">
          详情检查器 {effectiveInspectorWidth} px
        </div>
      )}

      {/* ==================== Strip 1：40px 扁平主工具条（简版/全量 + 单行总账 + 视角控制） ==================== */}
      <div className="h-[40px] px-4 bg-white border-b border-[#ECECEE] flex items-center justify-between gap-3 shrink-0 select-none">
        {/* 左侧：简版/全量切换 + 单行克制汇总数字（零卡片堆叠） */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            role="group"
            aria-label="轨迹详略模式"
            className="inline-flex items-center p-[2px] rounded-md bg-[#F4F4F5] shrink-0"
          >
            <button
              type="button"
              data-trace-detail="simple"
              onClick={() => onDetailModeChange('simple')}
              className={`h-[22px] px-2.5 rounded-[4px] text-[11.5px] transition-all cursor-pointer ${
                detailMode === 'simple'
                  ? 'bg-white text-zinc-900 font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
              title="简版：聚焦每轮核心动手、改文件、答复与异常，3 秒看清主线"
            >
              简版
            </button>
            <button
              type="button"
              data-trace-detail="full"
              onClick={() => onDetailModeChange('full')}
              className={`h-[22px] px-2.5 rounded-[4px] text-[11.5px] transition-all cursor-pointer ${
                detailMode === 'full'
                  ? 'bg-white text-zinc-900 font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
              title="全量：无损展开 Pi 全部 11 类原生条目、思考过程、内部连招与里程碑"
            >
              全量
            </button>
          </div>

          <span className="h-3.5 w-px bg-[#E4E4E7] shrink-0" aria-hidden="true" />

          {/* 单行纯文本轻指标条 */}
          <div className="flex items-center gap-2 text-[11.5px] text-zinc-500 min-w-0">
            <span
              title={durationTooltip}
              className="font-mono font-medium text-zinc-800 tabular-nums shrink-0"
            >
              {durationLabel}
            </span>

            <span className="text-zinc-300 shrink-0">·</span>

            <span className="tabular-nums shrink-0">
              {summary.turnCount} 轮 / {summary.toolCallCount} 动手
              {summary.errorCount > 0 && (
                <span className="ml-1.5 text-rose-600 font-medium">
                  {summary.errorCount} 异常
                </span>
              )}
            </span>

            {summary.tokens.totalTokens > 0 && (
              <>
                <span className="text-zinc-300 shrink-0 hidden md:inline">·</span>
                <span
                  title={tokenTooltip}
                  className="hidden md:inline-flex items-center gap-1.5 shrink-0 tabular-nums"
                >
                  <span className="font-mono text-zinc-700">
                    {formatTokenCount(summary.tokens.totalTokens)} tok
                  </span>
                  {summary.tokens.cacheHitRate !== null && (
                    <span className="text-emerald-600">缓存 {summary.tokens.cacheHitRate}%</span>
                  )}
                  {costText && <span className="font-mono text-zinc-400">{costText}</span>}
                </span>
              </>
            )}

            {/* 涉及文件点击浮层触发器（绝不撑高布局） */}
            {totalFiles > 0 && (
              <>
                <span className="text-zinc-300 shrink-0">·</span>
                <div ref={filesPopoverRef} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setFilesMenuOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11.5px] transition-colors cursor-pointer ${
                      filesMenuOpen
                        ? 'bg-[#F1F2F4] text-zinc-900 font-medium'
                        : 'text-zinc-600 hover:bg-[#F4F4F5] hover:text-zinc-900'
                    }`}
                    title="点击查看并预览本场读写的所有本地文件"
                  >
                    <FileCode2 className="w-3 h-3 text-zinc-400" />
                    <span className="tabular-nums">
                      改 {summary.modifiedFiles.length} / 读 {summary.readFiles.length}
                    </span>
                    <ChevronDown className="w-3 h-3 text-zinc-400" />
                  </button>

                  {filesMenuOpen && (
                    <div className="absolute left-0 top-full mt-1.5 z-50 w-[300px] rounded-xl bg-white border border-[#E4E4E7] shadow-[0_14px_34px_-10px_rgba(0,0,0,0.14)] p-2 space-y-1.5">
                      <div className="px-1.5 py-0.5 flex items-center justify-between text-[11px] text-zinc-400">
                        <span>本场涉及文件 ({totalFiles})</span>
                        <span>点击预览</span>
                      </div>
                      <div className="max-h-56 overflow-y-auto divide-y divide-[#F4F4F6]">
                        {summary.modifiedFiles.map((f) => (
                          <button
                            key={`mod-${f.normalizedKey}`}
                            type="button"
                            data-file-path={f.path}
                            onClick={() => {
                              setFilesMenuOpen(false);
                              onPreviewFile?.(f.path);
                            }}
                            title={f.path}
                            className="w-full px-2 py-1.5 hover:bg-[#F8F9FA] flex items-center justify-between gap-2 text-left rounded cursor-pointer"
                          >
                            <span className="font-mono text-[11.5px] text-zinc-800 truncate">
                              {f.basename}
                            </span>
                            <span className="text-[10.5px] text-amber-700 shrink-0">
                              {f.action === 'write' ? '写入' : '修改'} ×{f.count}
                            </span>
                          </button>
                        ))}
                        {summary.readFiles.map((f) => (
                          <button
                            key={`read-${f.normalizedKey}`}
                            type="button"
                            data-file-path={f.path}
                            onClick={() => {
                              setFilesMenuOpen(false);
                              onPreviewFile?.(f.path);
                            }}
                            title={f.path}
                            className="w-full px-2 py-1.5 hover:bg-[#F8F9FA] flex items-center justify-between gap-2 text-left rounded cursor-pointer"
                          >
                            <span className="font-mono text-[11.5px] text-zinc-600 truncate">
                              {f.basename}
                            </span>
                            <span className="text-[10.5px] text-zinc-400 shrink-0">
                              读取 ×{f.count}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* 脑容量微条 */}
            {ctxPct !== null && (
              <>
                <span className="text-zinc-300 shrink-0 hidden lg:inline">·</span>
                <span
                  title={ctxTooltip}
                  className="hidden lg:inline-flex items-center gap-1.5 shrink-0"
                >
                  <span className="text-zinc-400">脑容量</span>
                  <span className="w-6 h-1.5 rounded-full bg-zinc-200 overflow-hidden inline-block">
                    <span
                      style={{ width: `${ctxPct}%` }}
                      className={`block h-full rounded-full ${
                        ctxPct >= 85
                          ? 'bg-rose-500'
                          : ctxPct >= 65
                            ? 'bg-amber-400'
                            : 'bg-zinc-600'
                      }`}
                    />
                  </span>
                  <span className="font-mono text-zinc-700 tabular-nums">{ctxPct}%</span>
                </span>
              </>
            )}

            {model.isLiveStreaming && (
              <span className="inline-flex items-center gap-1 text-blue-600 font-medium shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                实时中
              </span>
            )}
          </div>
        </div>

        {/* 右侧：全会话/本轮 + 全折/全展 + 刷新 */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="inline-flex items-center p-[2px] rounded-md bg-[#F4F4F5]">
            <button
              type="button"
              onClick={() => onScopeChange('full_session')}
              className={`h-[22px] px-2 rounded-[4px] text-[11px] transition-all cursor-pointer ${
                scope === 'full_session'
                  ? 'bg-white text-zinc-900 font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              全会话
            </button>
            <button
              type="button"
              onClick={() => onScopeChange('current_turn')}
              className={`h-[22px] px-2 rounded-[4px] text-[11px] transition-all cursor-pointer ${
                scope === 'current_turn'
                  ? 'bg-white text-zinc-900 font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              本轮
            </button>
          </div>

          {allTurnIds.length > 0 && (
            <button
              type="button"
              onClick={handleToggleCollapseAll}
              className="inline-flex items-center gap-1 h-[26px] px-2 rounded-md text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-[#F4F4F5] transition-colors cursor-pointer"
              title={areAllCollapsed ? '展开所有轮次' : '折叠所有轮次'}
            >
              {areAllCollapsed ? (
                <>
                  <ChevronsUpDown className="w-3.5 h-3.5" />
                  <span>全展</span>
                </>
              ) : (
                <>
                  <ChevronsDownUp className="w-3.5 h-3.5" />
                  <span>全折</span>
                </>
              )}
            </button>
          )}

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center justify-center w-[26px] h-[26px] rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-[#F4F4F5] transition-colors cursor-pointer"
              title="重新拉取原生轨迹与环境快照"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* ==================== Strip 2：30px 全宽纤薄交互式耗时轴（有耗时段时才渲染） ==================== */}
      {summary.timeBarSegments.length > 0 && (
        <div className="relative h-[30px] px-4 bg-[#FAFAFB] border-b border-[#ECECEE] flex items-center gap-3 shrink-0 select-none">
          <div className="flex-1 min-w-0 relative flex items-center">
            <div
              className="w-full h-[6px] rounded-full bg-zinc-200/75 overflow-hidden flex items-stretch gap-[1px]"
              onMouseLeave={() => setHoveredSeg(null)}
            >
              {summary.timeBarSegments.map((seg) => {
                const style = TIME_CATEGORY_STYLE[seg.category];
                const isSelected = effectiveSelectedId === seg.nodeId;
                const isDimmed = activeTimeCategory !== null && activeTimeCategory !== seg.category;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onMouseEnter={() => setHoveredSeg(seg)}
                    onFocus={() => setHoveredSeg(seg)}
                    onBlur={() => setHoveredSeg(null)}
                    onClick={() => handleSelectAndScroll(seg.nodeId)}
                    style={{
                      flexGrow: Math.max(seg.percent, 0.25),
                      flexBasis: '0%',
                      minWidth: minSegWidth,
                    }}
                    className={`h-full transition-opacity cursor-pointer ${style.barClass} ${
                      isDimmed ? 'opacity-25' : 'opacity-85 hover:opacity-100'
                    } ${isSelected ? 'ring-1 ring-inset ring-zinc-900/70 opacity-100' : ''}`}
                    aria-label={`${style.label}：${seg.label} (${formatTraceDuration(
                      seg.durationMs,
                      seg.isEstimated
                    )})`}
                  />
                );
              })}
            </div>

            {/* 悬停浮层提示（绝对定位不占文档流高度，零抖动） */}
            {hoveredSeg && (
              <div className="pointer-events-none absolute left-0 top-full mt-1.5 z-40 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900/92 text-white text-[11px] shadow-md max-w-[460px]">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${TIME_CATEGORY_STYLE[hoveredSeg.category].dotClass}`}
                />
                <span className="font-medium shrink-0">
                  {TIME_CATEGORY_STYLE[hoveredSeg.category].label}
                </span>
                <span className="opacity-50">·</span>
                <span className="truncate">{hoveredSeg.label}</span>
                <span className="font-mono opacity-85 shrink-0">
                  {formatTraceDuration(hoveredSeg.durationMs, hoveredSeg.isEstimated)}
                </span>
              </div>
            )}
          </div>

          {/* 右侧单行极简图例（点击按类目筛选） */}
          <div className="flex items-center gap-2 shrink-0 text-[11px]">
            {activeLegendCategories.map((item) => {
              const style = TIME_CATEGORY_STYLE[item.category];
              const isActive = activeTimeCategory === item.category;
              return (
                <button
                  key={item.category}
                  type="button"
                  onClick={() => handleToggleTimeCategory(item.category)}
                  title={`点击${isActive ? '取消' : '仅看'}「${style.label}」步骤（共 ${formatTraceDuration(
                    item.durationMs,
                    summary.isDurationEstimated
                  )}）`}
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-zinc-900 text-white font-medium'
                      : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isActive ? 'bg-white' : style.dotClass
                    }`}
                  />
                  <span>{SHORT_TIME_LABEL[item.category]}</span>
                  <span className="font-mono text-[10.5px] tabular-nums opacity-80">
                    {item.percent}%
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================== 下方主区：90%+ 视口高度扁平双栏 ==================== */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左列：扁平故事线账本 */}
        <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-white">
          <TraceStorylineList
            model={model}
            detailMode={detailMode}
            onDetailModeChange={onDetailModeChange}
            scope={scope}
            onScopeChange={onScopeChange}
            selectedNodeId={effectiveSelectedId}
            onSelectNode={(id) => onSelectNode(id)}
            activeTimeCategory={activeTimeCategory}
            onClearTimeCategory={() => setActiveTimeCategory(null)}
            collapsedTurns={collapsedTurns}
            onToggleTurnCollapse={handleToggleTurnCollapse}
            onEnsureTurnExpanded={handleEnsureTurnExpanded}
            scrollToNodeRequest={effectiveScrollRequest}
            onJumpToChat={onJumpToChat}
            onOpenTreeDrawer={onOpenTreeDrawer}
          />
        </div>

        {/* 中间可拖拽分栏把手 */}
        <ResizeHandle
          className="-ml-[4px] -mr-[4px]"
          title="左右拖动调整详情面板宽度（双击恢复默认 44%）"
          onDelta={handleResizeInspector}
          onDragStateChange={setIsDraggingSplit}
          onReset={() => setCustomInspectorWidth(null)}
        />

        {/* 右列：扁平双页签详情检查器（集成开局装配与系统提示词视图） */}
        <div
          style={{ width: `${effectiveInspectorWidth}px` }}
          className="shrink-0 h-full border-l border-[#ECECEE] bg-white overflow-hidden"
        >
          <TraceInspectorPanel
            node={activeNode}
            loadout={model.loadout}
            isLoadoutSelected={isLoadoutSelected}
            activeTab={inspectorTab}
            onTabChange={onInspectorTabChange}
            onSelectNode={handleSelectAndScroll}
            onJumpToChat={onJumpToChat}
            onPreviewFile={onPreviewFile}
            onOpenExtensionsSettings={onOpenExtensionsSettings}
          />
        </div>
      </div>
    </div>
  );
};
