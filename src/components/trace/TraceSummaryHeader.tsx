/**
 * ============================================================
 * 【模块说明】第 1 层：一句话总账与交互式彩色耗时占比条（src/components/trace/TraceSummaryHeader.tsx）
 * 【核心职责】
 *   1. 顶部单行精选 5 项零噪音核心指标：
 *      - 有效执行总耗时（仅按轮次求和，剔除空闲停顿；推算值带 ~ 与悬停说明）；
 *      - 行动概览（轮次 / 思考 / 动手 / 报错重试微标）；
 *      - 文件战果（点击展开涉及文件胶囊，直连右侧文件预览）；
 *      - 全口径 Token 与缓存省流率（严格遵循 showCost===false 时隐藏美元金额，绝不把 reasoning 二次相加）；
 *      - 当前上下文脑容量水位与瘦身次数。
 *   2. 8px 高圆角交互式彩色耗时占比条：
 *      - 按时间先后切分为 5 类语义色块（过短段保底 min-width: 3px），悬停浮现清晰中文提示；
 *      - 点击色块立即平滑滚动至第 2 层对应步骤并在第 3 层打开详情；
 *      - 下方 5 类汇总图例点击即可一键筛选/取消筛选该类步骤。
 * ============================================================
 */
import React, { useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Clock,
  Coins,
  FileCode2,
  Gauge,
  Layers,
  RefreshCw,
} from 'lucide-react';
import type {
  TraceSummaryLayer,
  TraceTimeBarSegment,
  TraceTimeCategory,
} from '../../types/trace';
import {
  formatCostUsd,
  formatTokenCount,
  formatTraceDuration,
  TIME_CATEGORY_STYLE,
} from './traceUiUtils';

export interface TraceSummaryHeaderProps {
  /** 第 1 层总账与耗时占比数据 */
  summary: TraceSummaryLayer;
  /** 当前右侧检查器选中的节点 ID */
  selectedNodeId?: string | null;
  /** 当前通过下方图例激活的耗时类别筛选（null 表示未筛选） */
  activeTimeCategory: TraceTimeCategory | null;
  /** 切换下方图例耗时类别筛选 */
  onToggleTimeCategory: (category: TraceTimeCategory | null) => void;
  /** 点击彩色耗时条切片：选中并平滑滚动定位到对应步骤 */
  onSelectTimeSegment: (nodeId: string) => void;
  /** 点击涉及文件胶囊时在右侧打开文件预览 */
  onPreviewFile?: (filePath: string) => void;
}

export const TraceSummaryHeader: React.FC<TraceSummaryHeaderProps> = ({
  summary,
  selectedNodeId,
  activeTimeCategory,
  onToggleTimeCategory,
  onSelectTimeSegment,
  onPreviewFile,
}) => {
  const [showFilesTray, setShowFilesTray] = useState(false);
  const [hoveredSeg, setHoveredSeg] = useState<TraceTimeBarSegment | null>(null);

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

  // Token 明细悬停提示（明确标注 reasoning 已包含在 output 内，绝不二次相加）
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
      ? `• 嵌套子工具额外开销：${summary.tokens.breakdown.nestedToolTokens.toLocaleString()}`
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

  const durationTooltip = summary.isDurationEstimated
    ? '有效执行总耗时（仅按轮次实际运行分段累加，自动剔除用户空闲停顿）。带 ~ 表示部分历史步骤由落盘时间戳推算得出。'
    : '有效执行总耗时（按轮次实际运行分段精确累加，自动剔除用户空闲停顿）。';

  const minSegWidth = summary.timeBarSegments.length > 100 ? '2px' : '3px';

  return (
    <section className="@container rounded-xl border border-[#ECECEE] bg-white px-3.5 py-3 space-y-3">
      {/* ==================== 1. 顶部精选 5 项核心指标（容器自适应，兼容 1280×820 与大屏） ==================== */}
      <div className="grid grid-cols-2 @[440px]:grid-cols-3 @[640px]:grid-cols-5 gap-2">
        {/* 指标 1：有效执行总耗时 */}
        <div
          title={durationTooltip}
          className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/65 px-2.5 py-2 min-w-0"
        >
          <div className="flex items-center gap-1 text-[10.5px] text-zinc-500">
            <Clock className="w-3 h-3 text-zinc-400 shrink-0" />
            <span className="truncate">有效执行耗时</span>
          </div>
          <div className="mt-1 flex items-baseline gap-1.5 min-w-0">
            <span className="text-[15px] font-semibold font-mono tabular-nums text-zinc-900 truncate">
              {durationLabel}
            </span>
            {summary.latestTtftMs !== null && (
              <span
                className="text-[10px] font-mono text-zinc-400 truncate"
                title="最近一次精确首字延迟 (TTFT)"
              >
                首字 {formatTraceDuration(summary.latestTtftMs)}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] text-zinc-400 truncate">
            {summary.isDurationEstimated ? '已剔除空闲 · 含推算' : '已剔除用户空闲停顿'}
          </div>
        </div>

        {/* 指标 2：行动概览 */}
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/65 px-2.5 py-2 min-w-0">
          <div className="flex items-center justify-between gap-1 text-[10.5px] text-zinc-500">
            <span className="inline-flex items-center gap-1 truncate">
              <Layers className="w-3 h-3 text-zinc-400 shrink-0" />
              行动概览
            </span>
            {summary.errorCount > 0 && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded-full bg-rose-50 text-rose-700 text-[9.5px] font-medium shrink-0">
                <AlertCircle className="w-2.5 h-2.5" />
                {summary.errorCount}
              </span>
            )}
          </div>
          <div className="mt-1 text-[13.5px] font-semibold text-zinc-900 tabular-nums truncate">
            {summary.turnCount} 轮
            <span className="mx-1 text-zinc-300 font-normal">·</span>
            {summary.toolCallCount} 动手
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-400 truncate">
            <span>思考 {summary.thinkingCount} 次</span>
            {summary.retryCount > 0 && (
              <span className="inline-flex items-center gap-0.5 text-amber-700">
                <RefreshCw className="w-2.5 h-2.5" />
                重试 {summary.retryCount}
              </span>
            )}
          </div>
        </div>

        {/* 指标 3：文件战果（点击可展开涉及文件胶囊直连预览） */}
        <button
          type="button"
          disabled={totalFiles === 0}
          onClick={() => totalFiles > 0 && setShowFilesTray((v) => !v)}
          className={`rounded-lg border px-2.5 py-2 min-w-0 text-left transition-colors ${
            totalFiles > 0
              ? showFilesTray
                ? 'border-zinc-300 bg-zinc-50 cursor-pointer'
                : 'border-[#ECECEE] bg-[#F8F9FA]/65 hover:border-zinc-300 hover:bg-zinc-50 cursor-pointer'
              : 'border-[#ECECEE] bg-[#F8F9FA]/65 cursor-default'
          }`}
          title={totalFiles > 0 ? '点击展开涉及文件清单并快速预览' : '暂未读写本地文件'}
        >
          <div className="flex items-center justify-between gap-1 text-[10.5px] text-zinc-500">
            <span className="inline-flex items-center gap-1 truncate">
              <FileCode2 className="w-3 h-3 text-zinc-400 shrink-0" />
              文件战果
            </span>
            {totalFiles > 0 &&
              (showFilesTray ? (
                <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
              ) : (
                <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
              ))}
          </div>
          <div className="mt-1 text-[13.5px] font-semibold text-zinc-900 tabular-nums truncate">
            改 {summary.modifiedFiles.length}
            <span className="mx-1 text-zinc-300 font-normal">·</span>
            读 {summary.readFiles.length}
          </div>
          <div className="mt-0.5 text-[10px] text-zinc-400 truncate">
            {totalFiles > 0 ? `共 ${totalFiles} 份 · 点此预览` : '尚未读写文件'}
          </div>
        </button>

        {/* 指标 4：全口径 Token 与缓存省流率（showCost===false 时彻底隐藏金额） */}
        <div
          title={tokenTooltip}
          className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/65 px-2.5 py-2 min-w-0"
        >
          <div className="flex items-center justify-between gap-1 text-[10.5px] text-zinc-500">
            <span className="inline-flex items-center gap-1 truncate">
              <Coins className="w-3 h-3 text-zinc-400 shrink-0" />
              全口径 Token
            </span>
            {costText && (
              <span className="font-mono text-[10px] text-zinc-600 shrink-0">{costText}</span>
            )}
          </div>
          <div className="mt-1 flex items-baseline gap-1.5 min-w-0">
            <span className="text-[15px] font-semibold font-mono tabular-nums text-zinc-900 truncate">
              {summary.tokens.totalTokens > 0 ? formatTokenCount(summary.tokens.totalTokens) : '—'}
            </span>
            {summary.latestTps !== null && (
              <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                {summary.latestTps} tok/s
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] truncate">
            {summary.tokens.cacheHitRate !== null ? (
              <span className="text-emerald-700 font-medium">
                缓存省流 {summary.tokens.cacheHitRate}%
              </span>
            ) : (
              <span className="text-zinc-400">暂无缓存命中记录</span>
            )}
          </div>
        </div>

        {/* 指标 5：当前脑容量水位与瘦身次数 */}
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/65 px-2.5 py-2 min-w-0 col-span-2 @[440px]:col-span-1">
          <div className="flex items-center justify-between gap-1 text-[10.5px] text-zinc-500">
            <span className="inline-flex items-center gap-1 truncate">
              <Gauge className="w-3 h-3 text-zinc-400 shrink-0" />
              脑容量水位
            </span>
            {summary.contextUsage.compactionCount > 0 && (
              <span className="px-1.5 py-[0.5px] rounded-full bg-amber-50 text-amber-800 text-[9.5px] font-medium shrink-0">
                瘦身 {summary.contextUsage.compactionCount} 次
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-[14px] font-semibold font-mono tabular-nums text-zinc-900">
              {ctxPct !== null ? `${ctxPct}%` : '—'}
            </span>
            <div className="flex-1 h-1.5 rounded-full bg-zinc-200/80 overflow-hidden">
              <div
                style={{ width: `${ctxPct ?? 0}%` }}
                className={`h-full rounded-full transition-all duration-300 ${
                  (ctxPct ?? 0) >= 85
                    ? 'bg-rose-500'
                    : (ctxPct ?? 0) >= 65
                      ? 'bg-amber-400'
                      : 'bg-zinc-700'
                }`}
              />
            </div>
          </div>
          <div className="mt-0.5 text-[10px] font-mono text-zinc-400 truncate">
            {summary.contextUsage.tokens !== null && summary.contextUsage.contextWindow !== null
              ? `${formatTokenCount(summary.contextUsage.tokens)} / ${formatTokenCount(
                  summary.contextUsage.contextWindow
                )}`
              : '等待首次响应计量'}
          </div>
        </div>
      </div>

      {/* ==================== 1b. 点击「文件战果」展开的涉及文件胶囊托盘 ==================== */}
      {showFilesTray && totalFiles > 0 && (
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/70 p-2.5 space-y-2">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>涉及本地文件（点击任意胶囊在右侧预览）</span>
            <button
              type="button"
              onClick={() => setShowFilesTray(false)}
              className="text-zinc-400 hover:text-zinc-700 cursor-pointer"
            >
              收起
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
            {summary.modifiedFiles.map((f) => (
              <button
                key={`mod-${f.normalizedKey}`}
                type="button"
                data-file-path={f.path}
                onClick={() => onPreviewFile?.(f.path)}
                title={`点击右侧预览\n${f.path}（${f.action === 'write' ? '写入' : '修改'} ${f.count} 次）`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50/80 border border-amber-200/80 text-[11px] font-mono text-zinc-800 hover:border-amber-300 transition-colors cursor-pointer"
              >
                <span className="truncate max-w-[180px]">{f.basename}</span>
                <span className="text-[9.5px] font-sans text-amber-700">
                  {f.action === 'write' ? '写' : '改'}
                </span>
              </button>
            ))}
            {summary.readFiles.map((f) => (
              <button
                key={`read-${f.normalizedKey}`}
                type="button"
                data-file-path={f.path}
                onClick={() => onPreviewFile?.(f.path)}
                title={`点击右侧预览\n${f.path}（读取 ${f.count} 次）`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-[#ECECEE] text-[11px] font-mono text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 transition-colors cursor-pointer"
              >
                <span className="truncate max-w-[180px]">{f.basename}</span>
                <span className="text-[9.5px] font-sans text-zinc-400">读</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ==================== 2. 交互式彩色耗时占比条（8px 圆角） ==================== */}
      {summary.timeBarSegments.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-zinc-500 font-medium">耗时时间分布</span>
            <span className="text-zinc-400 truncate max-w-[70%] text-right">
              {hoveredSeg ? (
                <span className="text-zinc-700 font-medium">
                  {hoveredSeg.label} ·{' '}
                  <span className="font-mono">
                    {formatTraceDuration(hoveredSeg.durationMs, hoveredSeg.isEstimated)}
                  </span>{' '}
                  <span className="text-zinc-400 font-normal">
                    (占 {hoveredSeg.percent.toFixed(1)}%)
                  </span>
                </span>
              ) : (
                <span>点击任意色块直接定位对应步骤与详情</span>
              )}
            </span>
          </div>

          {/* 8px 高圆角横向彩色耗时条 */}
          <div
            className="h-2 w-full rounded-full bg-zinc-100 overflow-hidden flex items-stretch gap-[1px]"
            onMouseLeave={() => setHoveredSeg(null)}
          >
            {summary.timeBarSegments.map((seg) => {
              const styleMeta = TIME_CATEGORY_STYLE[seg.category];
              const barColor =
                seg.category === 'overhead' && seg.status === 'error'
                  ? 'bg-rose-500'
                  : styleMeta.barClass;
              const isSelected = selectedNodeId === seg.nodeId;
              const isDimmed = activeTimeCategory !== null && activeTimeCategory !== seg.category;

              return (
                <button
                  key={seg.id}
                  type="button"
                  onMouseEnter={() => setHoveredSeg(seg)}
                  onFocus={() => setHoveredSeg(seg)}
                  onClick={() => onSelectTimeSegment(seg.nodeId)}
                  style={{
                    flexGrow: Math.max(seg.percent, 0.2),
                    flexBasis: `${seg.percent}%`,
                    minWidth: minSegWidth,
                  }}
                  title={`${seg.label} · ${formatTraceDuration(
                    seg.durationMs,
                    seg.isEstimated
                  )} (${seg.percent.toFixed(1)}%) — 点击定位详情`}
                  aria-label={`${seg.label} ${formatTraceDuration(seg.durationMs, seg.isEstimated)}`}
                  className={`h-full transition-all duration-150 cursor-pointer first:rounded-l-full last:rounded-r-full ${barColor} ${
                    isDimmed ? 'opacity-20 hover:opacity-60' : 'opacity-90 hover:opacity-100'
                  } ${isSelected ? 'ring-1 ring-inset ring-zinc-900 opacity-100' : ''}`}
                />
              );
            })}
          </div>

          {/* 下方 5 类汇总图例（点击一键筛选/取消筛选） */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {summary.timeBarLegend.map((item) => {
                const styleMeta = TIME_CATEGORY_STYLE[item.category];
                const isActive = activeTimeCategory === item.category;
                return (
                  <button
                    key={item.category}
                    type="button"
                    onClick={() => onToggleTimeCategory(isActive ? null : item.category)}
                    title={`点击${isActive ? '取消筛选' : '只看'}「${item.label}」类步骤（共 ${item.count} 步）`}
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] border transition-colors cursor-pointer ${
                      isActive
                        ? `${styleMeta.activePillClass} font-medium`
                        : 'bg-[#F8F9FA] border-transparent text-zinc-600 hover:border-[#ECECEE] hover:bg-white'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${styleMeta.dotClass}`} />
                    <span>{item.label}</span>
                    <span className="font-mono text-[10px] opacity-80">
                      {Math.round(item.percent)}%
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {formatTraceDuration(item.durationMs, summary.isDurationEstimated)}
                    </span>
                  </button>
                );
              })}
            </div>

            {activeTimeCategory && (
              <button
                type="button"
                onClick={() => onToggleTimeCategory(null)}
                className="text-[10.5px] text-zinc-400 hover:text-zinc-800 cursor-pointer shrink-0"
              >
                清除耗时筛选
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
