/**
 * ============================================================
 * 【模块说明】分层轨迹 UI 共享格式化与克制语义配色工具（src/components/trace/traceUiUtils.ts）
 * 【设计语言】
 *   严格延续 Antigravity 2.0 极简克制美学：纯白画布 #FFFFFF、浅灰底衬 #F8F9FA、
 *   1px 细分割线 #ECECEE 与低饱和高辨识度微色标，确保所有 4 层组件视觉语言高度统一。
 * ============================================================
 */
import type { TraceNodeCategory, TraceTimeCategory } from '../../types/trace';

/** 格式化毫秒耗时为简洁可读文案（推算值自动带 ~ 前缀） */
export function formatTraceDuration(
  ms?: number | null,
  isEstimated = false,
  showZero = false
): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return showZero ? '0ms' : '';
  if (ms <= 0) return showZero ? '0ms' : '';
  const prefix = isEstimated ? '~' : '';
  if (ms < 1000) return `${prefix}${Math.round(ms)}ms`;
  if (ms < 60_000) return `${prefix}${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return secs > 0 ? `${prefix}${mins}m ${secs}s` : `${prefix}${mins}m`;
}

/** 格式化 Token 数量（自动缩放 k / M） */
export function formatTokenCount(count?: number | null): string {
  if (typeof count !== 'number' || !Number.isFinite(count)) return '—';
  if (count < 1000) return `${Math.round(count)}`;
  if (count < 1_000_000) {
    const k = count / 1000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return `${(count / 1_000_000).toFixed(2)}M`;
}

/** 格式化美元费用（严格仅在 > 0 时返回，防止 $0.000 噪音） */
export function formatCostUsd(usd?: number | null): string {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return '';
  if (usd < 0.001) return `$${usd.toFixed(4)}`;
  if (usd < 0.1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** 格式化字节大小（B / KB / MB） */
export function formatByteSize(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 格式化毫秒时间戳为紧凑时钟时间（HH:mm:ss） */
export function formatTraceClock(ts?: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 提取路径末尾文件名或目录名 */
export function shortPathBase(raw?: string): string {
  if (!raw) return '';
  const cleaned = raw.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = cleaned.split('/').filter(Boolean);
  return parts[parts.length - 1] || raw;
}

/** 彩色耗时占比条 5 类语义色板（严格对齐架构设计规范） */
export const TIME_CATEGORY_STYLE: Record<
  TraceTimeCategory,
  {
    label: string;
    barClass: string;
    dotClass: string;
    activePillClass: string;
    textClass: string;
  }
> = {
  thinking: {
    label: 'AI 思考',
    barClass: 'bg-violet-400',
    dotClass: 'bg-violet-400',
    activePillClass: 'bg-violet-50 text-violet-800 border-violet-200/90',
    textClass: 'text-violet-700',
  },
  generation: {
    label: 'AI 生成与响应',
    barClass: 'bg-blue-400',
    dotClass: 'bg-blue-400',
    activePillClass: 'bg-blue-50 text-blue-800 border-blue-200/90',
    textClass: 'text-blue-700',
  },
  core_tool: {
    label: '内置读写与命令',
    barClass: 'bg-emerald-500',
    dotClass: 'bg-emerald-500',
    activePillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200/90',
    textClass: 'text-emerald-700',
  },
  external_tool: {
    label: 'MCP / 浏览器 / 扩展',
    barClass: 'bg-cyan-500',
    dotClass: 'bg-cyan-500',
    activePillClass: 'bg-cyan-50 text-cyan-800 border-cyan-200/90',
    textClass: 'text-cyan-700',
  },
  overhead: {
    label: '重试 / 压缩 / 异常',
    barClass: 'bg-amber-400',
    dotClass: 'bg-amber-400',
    activePillClass: 'bg-amber-50 text-amber-800 border-amber-200/90',
    textClass: 'text-amber-700',
  },
};

/** 节点来源微色标配色（克制低饱和，无重边框） */
export function getTraceCategoryBadgeClass(
  category: TraceNodeCategory,
  status?: 'running' | 'done' | 'error' | 'info' | 'warning'
): string {
  if (status === 'error') return 'bg-rose-50 text-rose-700';
  if (status === 'warning') return 'bg-amber-50 text-amber-800';
  switch (category) {
    case 'mcp':
      return 'bg-cyan-50 text-cyan-800';
    case 'skill':
      return 'bg-violet-50 text-violet-700';
    case 'rule':
      return 'bg-amber-50 text-amber-800';
    case 'extension':
      return 'bg-teal-50 text-teal-700';
    case 'system':
      return 'bg-zinc-100 text-zinc-600';
    case 'pi_core':
    default:
      return 'bg-zinc-100 text-zinc-700';
  }
}

/** 将文本安全复制到系统剪贴板 */
export async function copyPlainText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
