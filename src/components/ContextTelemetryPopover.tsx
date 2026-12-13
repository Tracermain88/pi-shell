/**
 * ============================================================
 * 【模块说明】上下文余量、缓存命中率与 Token 速度遥测浮卡（ContextTelemetryPopover）
 * 【设计目标】
 *   以极致克制的微视觉融入对话框底部工具栏：
 *   1. 常态仅占极窄一行微图标：生成速度（tok/s）、缓存命中率（%）、迷你环形上下文进度（%）；
 *      新会话尚未产生消耗时自动隐身，零视觉干扰。
 *   2. 点击环形百分比按钮弹出高级感遥测浮卡：
 *      - 上下文已用比例、已用 / 上限与剩余余量；
 *      - 多色分段极细进度条（系统与基础上下文 / 工具结果 / 对话正文）；
 *      - 生成速率、缓存命中明细（读/写缓存 Token）、累计输入输出与一键 /compact 压缩按钮。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Database, Gauge, Minimize2 } from 'lucide-react';
import type { PiAgentMessage, PiSessionStats, TurnPerformanceMetrics } from '../types/pi';

interface ContextTelemetryPopoverProps {
  /** 弹层弹出方向（居中首屏向下，对话沉底向上） */
  popoverPositionClass: string;
  /** 是否已连接 Pi */
  connected: boolean;
  /** 是否正在执行 /compact */
  isCompacting: boolean;
  /** 来自 Pi get_session_stats 的权威会话统计 */
  sessionStats: PiSessionStats | null;
  /** 实时计算的单轮生成速率与缓存命中率 */
  perfMetrics: TurnPerformanceMetrics;
  /** 当前会话消息列表（用于估算对话正文 vs 工具调用占比） */
  messages: PiAgentMessage[];
  /** 点击一键压缩回调 */
  onCompact: () => void;
}

/** 将大数字格式化为清爽的 K / M 简写（如 18500 -> 18.5K，1000000 -> 1M） */
function formatCompactTokens(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000) {
    const val = n / 1_000_000;
    return `${Number.isInteger(val) ? val : val.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const val = n / 1_000;
    return `${val >= 100 ? Math.round(val) : val.toFixed(1)}K`;
  }
  return String(Math.round(n));
}

/** 粗略估算一段消息文本的 Token 数（中英混合按约 2.5 字符 / token 估算，仅用于拆分布局占比） */
function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 2.5));
}

export const ContextTelemetryPopover: React.FC<ContextTelemetryPopoverProps> = ({
  popoverPositionClass,
  connected,
  isCompacting,
  sessionStats,
  perfMetrics,
  messages,
  onCompact,
}) => {
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);

  // 点击外部自动收起遥测浮卡
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // 计算核心指标：上下文占用、余量、缓存命中率与三段构成估算
  const metrics = useMemo(() => {
    const ctxTokens = sessionStats?.contextUsage?.tokens ?? 0;
    const ctxWindow = sessionStats?.contextUsage?.contextWindow ?? 0;
    const rawPercent = sessionStats?.contextUsage?.percent;
    const percent =
      typeof rawPercent === 'number' && Number.isFinite(rawPercent)
        ? Math.min(Math.max(Math.round(rawPercent), 0), 100)
        : ctxWindow > 0 && ctxTokens > 0
          ? Math.min(100, Math.round((ctxTokens / ctxWindow) * 100))
          : 0;

    const remainingTokens = ctxWindow > 0 ? Math.max(0, ctxWindow - (ctxTokens || 0)) : 0;

    // 优先使用最近一轮缓存命中率，否则从整场会话权威 stats 计算
    let cacheHitRate = perfMetrics.cacheHitRate;
    const cacheRead = sessionStats?.tokens?.cacheRead ?? 0;
    const cacheWrite = sessionStats?.tokens?.cacheWrite ?? 0;
    const totalInput = sessionStats?.tokens?.input ?? 0;
    if (cacheHitRate === null && cacheRead > 0 && totalInput + cacheRead > 0) {
      cacheHitRate = Math.round((cacheRead / (totalInput + cacheRead)) * 100);
    }

    // 估算当前上下文构成：对话消息 / 工具调用与输出 / 系统提示词与框架开销
    let chatEst = 0;
    let toolEst = 0;
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'toolResult' || m.role === 'bashExecution') {
        const txt =
          typeof m.content === 'string'
            ? m.content
            : Array.isArray(m.content)
              ? m.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
              : m.output || '';
        toolEst += estimateTextTokens(txt);
      } else if (m.role === 'user' || m.role === 'assistant') {
        if (typeof m.content === 'string') {
          chatEst += estimateTextTokens(m.content);
        } else if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (b.type === 'text') chatEst += estimateTextTokens(b.text);
            else if (b.type === 'thinking') chatEst += estimateTextTokens(b.thinking);
            else if (b.type === 'toolCall') toolEst += estimateTextTokens(JSON.stringify(b.arguments || {}));
          }
        }
      }
    }

    const activeTotal = ctxTokens > 0 ? ctxTokens : chatEst + toolEst;
    const systemEst = Math.max(0, activeTotal - chatEst - toolEst);

    // 计算进度条内三段宽度百分比（相对于上下文窗口上限）
    const denom = ctxWindow > 0 ? ctxWindow : Math.max(activeTotal, 1);
    const sysPct = Math.min(100, (systemEst / denom) * 100);
    const toolPct = Math.min(100 - sysPct, (toolEst / denom) * 100);
    const chatPct = Math.min(100 - sysPct - toolPct, (chatEst / denom) * 100);

    return {
      ctxTokens,
      ctxWindow,
      percent,
      remainingTokens,
      cacheHitRate,
      cacheRead,
      cacheWrite,
      totalInput,
      totalOutput: sessionStats?.tokens?.output ?? 0,
      totalTokens: sessionStats?.tokens?.total ?? 0,
      cost: sessionStats?.cost ?? 0,
      systemEst,
      toolEst,
      chatEst,
      sysPct,
      toolPct,
      chatPct,
    };
  }, [sessionStats, perfMetrics.cacheHitRate, messages]);

  const hasAnyTelemetry =
    metrics.percent > 0 ||
    metrics.totalTokens > 0 ||
    perfMetrics.tokensPerSecond !== null ||
    isCompacting;

  if (!hasAnyTelemetry) {
    return null;
  }

  // 迷你圆环 SVG 数学参数（直径 14px，半径 5px，周长约 31.4）
  const ringRadius = 5;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - metrics.percent / 100);
  const ringStrokeColor =
    metrics.percent >= 85 ? '#e11d48' : metrics.percent >= 65 ? '#d97706' : '#52525b';

  return (
    <div ref={hostRef} className="relative flex items-center gap-1.5 select-none">
      {/* 1. 生成速度微标（仅在有真实速率数据时显示） */}
      {perfMetrics.tokensPerSecond !== null && (
        <span
          className="hidden sm:inline-flex items-center gap-1 text-[11px] font-mono text-zinc-400 tabular-nums"
          title={
            perfMetrics.elapsedMs
              ? `本轮输出速度 ${perfMetrics.tokensPerSecond} tok/s（耗时 ${(perfMetrics.elapsedMs / 1000).toFixed(1)}s）`
              : `输出速度 ${perfMetrics.tokensPerSecond} tok/s`
          }
        >
          <Gauge className="w-3 h-3 text-zinc-400" />
          <span>{perfMetrics.tokensPerSecond} tok/s</span>
        </span>
      )}

      {/* 2. 缓存命中率微标（仅在真实命中缓存时显示，避免显示无意义的 0%） */}
      {metrics.cacheHitRate !== null && metrics.cacheHitRate > 0 && (
        <span
          className="hidden md:inline-flex items-center gap-1 text-[11px] font-mono text-zinc-400 tabular-nums"
          title={`Prompt 缓存命中率 ${metrics.cacheHitRate}%（缓存读取 ${formatCompactTokens(metrics.cacheRead)}）`}
        >
          <Database className="w-3 h-3 text-zinc-400" />
          <span>命中 {metrics.cacheHitRate}%</span>
        </span>
      )}

      {/* 3. 迷你环形上下文水位按钮（点击展开精致详情浮卡） */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 h-6 px-1.5 rounded-md font-mono text-[11px] tabular-nums transition-colors cursor-pointer ${
          open
            ? 'bg-zinc-200/80 text-zinc-900'
            : metrics.percent >= 85
              ? 'text-rose-600 hover:bg-rose-50'
              : metrics.percent >= 65
                ? 'text-amber-600 hover:bg-amber-50'
                : 'text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900'
        }`}
        title="查看上下文余量、缓存命中率与生成速率"
      >
        <svg className="w-3.5 h-3.5 -rotate-90 shrink-0" viewBox="0 0 14 14">
          <circle
            cx="7"
            cy="7"
            r={ringRadius}
            fill="none"
            stroke="#e4e4e7"
            strokeWidth="2"
          />
          <circle
            cx="7"
            cy="7"
            r={ringRadius}
            fill="none"
            stroke={ringStrokeColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={ringCircumference}
            strokeDashoffset={ringDashOffset}
          />
        </svg>
        <span>{isCompacting ? '压缩中…' : `${metrics.percent}%`}</span>
      </button>

      {/* 4. 点击展开的极简上下文与性能遥测浮卡 */}
      {open && (
        <div
          className={`pi-popover-enter absolute ${popoverPositionClass} right-0 w-[296px] rounded-2xl bg-white border border-zinc-200/90 shadow-[0_12px_36px_rgba(0,0,0,0.09)] p-4 z-40 space-y-3.5`}
        >
          {/* 头部：占用比例 + 已用/上限 */}
          <div className="space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <div className="text-[12.5px] font-medium text-zinc-800">
                上下文已用 <span className="font-mono font-semibold">{metrics.percent}%</span>
              </div>
              <div className="text-[11.5px] font-mono text-zinc-500 tabular-nums">
                ~{formatCompactTokens(metrics.ctxTokens)}
                {metrics.ctxWindow > 0 ? ` / ${formatCompactTokens(metrics.ctxWindow)}` : ''}
              </div>
            </div>

            {metrics.ctxWindow > 0 && (
              <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                剩余可用余量 ~{formatCompactTokens(metrics.remainingTokens)} tokens
              </div>
            )}
          </div>

          {/* 多色分段极细进度条 */}
          <div className="h-1.5 w-full rounded-full bg-zinc-100 overflow-hidden flex">
            {metrics.sysPct > 0 && (
              <div
                style={{ width: `${Math.max(metrics.sysPct, 1)}%` }}
                className="h-full bg-zinc-400"
              />
            )}
            {metrics.toolPct > 0 && (
              <div
                style={{ width: `${Math.max(metrics.toolPct, 1)}%` }}
                className="h-full bg-violet-500"
              />
            )}
            {metrics.chatPct > 0 && (
              <div
                style={{ width: `${Math.max(metrics.chatPct, 1)}%` }}
                className="h-full bg-blue-500"
              />
            )}
          </div>

          {/* 上下文构成明细 */}
          <div className="space-y-1.5 text-[12px]">
            <div className="flex items-center justify-between text-zinc-600">
              <span className="inline-flex items-center gap-2">
                <span className="w-2 h-2 rounded-xs bg-zinc-400" />
                <span>系统与基础开销</span>
              </span>
              <span className="font-mono text-zinc-700 tabular-nums">
                ~{formatCompactTokens(metrics.systemEst)}
              </span>
            </div>

            <div className="flex items-center justify-between text-zinc-600">
              <span className="inline-flex items-center gap-2">
                <span className="w-2 h-2 rounded-xs bg-violet-500" />
                <span>工具与文件读取</span>
              </span>
              <span className="font-mono text-zinc-700 tabular-nums">
                ~{formatCompactTokens(metrics.toolEst)}
              </span>
            </div>

            <div className="flex items-center justify-between text-zinc-600">
              <span className="inline-flex items-center gap-2">
                <span className="w-2 h-2 rounded-xs bg-blue-500" />
                <span>对话与思考内容</span>
              </span>
              <span className="font-mono text-zinc-700 tabular-nums">
                ~{formatCompactTokens(metrics.chatEst)}
              </span>
            </div>
          </div>

          {/* 速度 & 缓存命中 & 累计消耗 */}
          <div className="pt-2.5 border-t border-zinc-100 space-y-1.5 text-[11.5px]">
            <div className="flex items-center justify-between text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-zinc-400" />
                <span>生成速率</span>
              </span>
              <span className="font-mono text-zinc-800 tabular-nums">
                {perfMetrics.tokensPerSecond !== null
                  ? `${perfMetrics.tokensPerSecond} tok/s`
                  : '—'}
              </span>
            </div>

            <div className="flex items-center justify-between text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-zinc-400" />
                <span>缓存命中率</span>
              </span>
              <span className="font-mono text-zinc-800 tabular-nums">
                {metrics.cacheHitRate !== null ? `${metrics.cacheHitRate}%` : '—'}
                {metrics.cacheRead > 0 && (
                  <span className="text-zinc-400 ml-1">
                    (读 {formatCompactTokens(metrics.cacheRead)})
                  </span>
                )}
              </span>
            </div>

            <div className="flex items-center justify-between text-zinc-500">
              <span>累计消耗</span>
              <span className="font-mono text-zinc-700 tabular-nums">
                入 {formatCompactTokens(metrics.totalInput)} · 出{' '}
                {formatCompactTokens(metrics.totalOutput)}
                {metrics.cost > 0 ? ` · $${metrics.cost.toFixed(3)}` : ''}
              </span>
            </div>
          </div>

          {/* 底部一键压缩操作 */}
          <div className="pt-2 border-t border-zinc-100">
            <button
              type="button"
              disabled={!connected || isCompacting}
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
              className="w-full h-8 rounded-lg bg-[#F8F9FA] hover:bg-zinc-100 border border-zinc-200/80 text-[12px] font-medium text-zinc-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-45 cursor-pointer transition-colors"
            >
              <Minimize2 className="w-3.5 h-3.5 text-zinc-500" />
              <span>{isCompacting ? '正在压缩上下文…' : '压缩上下文 (/compact)'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
