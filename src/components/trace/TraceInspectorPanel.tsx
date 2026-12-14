/**
 * ============================================================
 * 【模块说明】第 3 层：右侧双页签详情检查器（src/components/trace/TraceInspectorPanel.tsx）
 * 【核心职责】
 *   1. 顶部固定栏：节点微色标 + 标题 + [白话详情] / [原始数据 (JSON)] 双 Tab
 *      + 快捷动作（💬 定位到对话 / 👁 预览文件 / 📋 复制）；
 *   2. Tab 1「白话详情」：按 plainDetail.kind 7 类精准定制高审美视图：
 *      - system：分段提示词折叠卡 + 中途热更新分段红绿 Diff + 工具增删与参数表；
 *      - user：完整提问 + 多模态图片高清缩略图（点击放大）+ 工作区附件文件卡；
 *      - thinking：紫罗兰核心意图卡 + 页内搜索高亮的可滚动完整思考正文；
 *      - tool：4 格微指标 + edit 增强红绿行级 Diff（含 >1200 行阈值与长未变行折叠）
 *              + bash 终端卡 + read/write 预览 + mcp 结构化键值表与内联截图 + nestedCalls 瀑布表；
 *      - assistant：物理响应模型核验 + 停止原因解读 + 单次透明账单（reasoning 绝不与 output 二次相加）；
 *      - summary：瘦身前后进度对比条 + 摘要全文 + readFiles/modifiedFiles 可点击胶囊；
 *      - event：三行大白话解读卡（触发原因 → 对 AI 记忆影响 → 耗时/Token 开销）与前后对比；
 *   3. Tab 2「原始数据 (JSON)」：使用 sanitizeLargeJsonForPreview 渲染 100% 原生结构，
 *      支持关键词搜索高亮与计数、一键复制完整原始 JSON，以及按需展开已折叠的 Base64 / 大文本字段。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { diffLines, type Change } from 'diff';
import {
  AlertCircle,
  Archive,
  ArrowRight,
  Bookmark,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  Eye,
  FileCode2,
  FileDiff,
  FileText,
  GitBranch,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  MessageSquare,
  Maximize2,
  Scissors,
  Search,
  Settings,
  Sparkles,
  Terminal,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { PiToolDeclaration, PiUsage } from '../../types/pi';
import type {
  TraceAssistantPlainDetail,
  TraceEditPair,
  TraceEventPlainDetail,
  TraceImageDescriptor,
  TraceJumpAnchor,
  TraceLoadoutLayer,
  TraceNodeRecord,
  TraceSummaryPlainDetail,
  TraceSystemPlainDetail,
  TraceThinkingPlainDetail,
  TraceToolPlainDetail,
  TraceUserPlainDetail,
} from '../../types/trace';
import { sanitizeLargeJsonForPreview } from '../../utils/sessionTraceBuilder';
import {
  copyPlainText,
  formatByteSize,
  formatCostUsd,
  formatTokenCount,
  formatTraceClock,
  formatTraceDuration,
  getTraceCategoryBadgeClass,
  shortPathBase,
} from './traceUiUtils';

export interface TraceInspectorPanelProps {
  /** 当前选中的节点记录（无选中时渲染温和空态引导） */
  node: TraceNodeRecord | null;
  /** 第 0 层开局装配信息（点击左侧第 0 行「开局装配」时直接在右侧优雅展开） */
  loadout?: TraceLoadoutLayer;
  /** 是否正选中「开局装配」节点（兼容尚无持久化 system 条目的空会话） */
  isLoadoutSelected?: boolean;
  /** 当前激活页签：白话详情 / 原始 JSON（跨视图共享状态） */
  activeTab: 'plain' | 'json';
  /** 切换页签回调 */
  onTabChange: (tab: 'plain' | 'json') => void;
  /** 选中另一个关联节点（如上下文裁剪编辑节点、热变更补丁） */
  onSelectNode?: (nodeId: string) => void;
  /** 点击「定位到对话」切回聊天并定位高亮 */
  onJumpToChat?: (anchor: TraceJumpAnchor) => void;
  /** 点击「预览文件」在右侧 FilePreviewDrawer 打开 */
  onPreviewFile?: (filePath: string) => void;
  /** 打开设置中心的「扩展与习惯」页签 */
  onOpenExtensionsSettings?: () => void;
}

const MAX_SYSTEM_DIFF_LINES = 1200;
const CONTEXT_FOLD_THRESHOLD = 6;

/** 在一段文本中高亮搜索关键词 */
function renderHighlightedText(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lowerText.indexOf(lowerQ, cursor);
  let key = 0;

  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      nodes.push(<React.Fragment key={key++}>{text.slice(cursor, matchIndex)}</React.Fragment>);
    }
    nodes.push(
      <mark key={key++} className="bg-amber-200/80 text-zinc-950 rounded-[2px] px-[1px]">
        {text.slice(matchIndex, matchIndex + q.length)}
      </mark>
    );
    cursor = matchIndex + q.length;
    matchIndex = lowerText.indexOf(lowerQ, cursor);
    if (key > 400) break; // 防止海量匹配导致 DOM 过载
  }
  if (cursor < text.length) {
    nodes.push(<React.Fragment key={key++}>{text.slice(cursor)}</React.Fragment>);
  }
  return nodes;
}

/** 统计关键词在文本中的出现次数 */
function countOccurrences(text: string, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q || !text) return 0;
  const hay = text.toLowerCase();
  let count = 0;
  let idx = 0;
  while ((idx = hay.indexOf(q, idx)) !== -1) {
    count += 1;
    idx += q.length;
    if (count >= 999) break;
  }
  return count;
}

/** 通用红绿行级 Diff 渲染器（自动折叠超长未变更上下文行） */
const EnhancedLineDiffView: React.FC<{
  oldText: string;
  newText: string;
  isLargeDiff?: boolean;
  addedLines?: number;
  removedLines?: number;
  totalLines?: number;
}> = ({ oldText, newText, isLargeDiff = false, addedLines, removedLines, totalLines }) => {
  const [forceRenderLarge, setForceRenderLarge] = useState(false);
  const [expandedHunks, setExpandedHunks] = useState<Record<number, boolean>>({});

  const parts = useMemo<Change[] | null>(() => {
    if (isLargeDiff && !forceRenderLarge) return null;
    return diffLines(oldText, newText);
  }, [oldText, newText, isLargeDiff, forceRenderLarge]);

  if (isLargeDiff && !forceRenderLarge) {
    return (
      <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2 text-[11.5px]">
          <span className="text-amber-900 font-medium">
            大文本修改保护（共约 {totalLines ?? '?'} 行，已跳过全量逐行计算防卡顿）
          </span>
          <span className="font-mono text-[11px] shrink-0">
            {typeof addedLines === 'number' && (
              <span className="text-emerald-700 mr-1.5">+{addedLines}</span>
            )}
            {typeof removedLines === 'number' && (
              <span className="text-rose-600">-{removedLines}</span>
            )}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1.5 text-[11px] font-mono">
          {oldText && (
            <pre className="p-2 rounded bg-rose-50/70 border border-rose-200/60 text-rose-900 overflow-x-auto max-h-24 whitespace-pre-wrap break-all">
              {oldText.slice(0, 420)}
              {oldText.length > 420 ? '\n…（原文已截断）' : ''}
            </pre>
          )}
          {newText && (
            <pre className="p-2 rounded bg-emerald-50/70 border border-emerald-200/60 text-emerald-900 overflow-x-auto max-h-24 whitespace-pre-wrap break-all">
              {newText.slice(0, 420)}
              {newText.length > 420 ? '\n…（新文已截断）' : ''}
            </pre>
          )}
        </div>
        <button
          type="button"
          onClick={() => setForceRenderLarge(true)}
          className="px-2.5 py-1 rounded-md bg-white border border-amber-200 text-[11px] text-amber-900 hover:bg-amber-50 cursor-pointer"
        >
          仍要展开完整红绿 Diff
        </button>
      </div>
    );
  }

  if (!parts) return null;

  return (
    <div className="rounded-lg border border-[#ECECEE] bg-white overflow-x-auto font-mono text-[11.5px] leading-5 py-1">
      {parts.map((part, idx) => {
        const rawLines = part.value.replace(/\n$/, '').split('\n');
        const isUnchanged = !part.added && !part.removed;

        // 连续未变更上下文超过阈值时，自动保留首尾各 2 行，中间折叠
        if (isUnchanged && rawLines.length > CONTEXT_FOLD_THRESHOLD && !expandedHunks[idx]) {
          const head = rawLines.slice(0, 2);
          const tail = rawLines.slice(-2);
          const hiddenCount = rawLines.length - 4;
          return (
            <div key={idx}>
              {head.map((line, i) => (
                <div key={`h-${i}`} className="px-3 whitespace-pre text-zinc-500 border-l-2 border-transparent">
                  <span className="inline-block w-4 select-none opacity-45"> </span>
                  {line}
                </div>
              ))}
              <button
                type="button"
                onClick={() => setExpandedHunks((prev) => ({ ...prev, [idx]: true }))}
                className="w-full px-3 py-0.5 text-left text-[10.5px] font-sans text-zinc-400 hover:text-zinc-700 bg-[#F8F9FA] hover:bg-zinc-100/80 border-y border-[#ECECEE]/70 cursor-pointer"
              >
                ··· 展开隐藏的 {hiddenCount} 行未变更上下文 ···
              </button>
              {tail.map((line, i) => (
                <div key={`t-${i}`} className="px-3 whitespace-pre text-zinc-500 border-l-2 border-transparent">
                  <span className="inline-block w-4 select-none opacity-45"> </span>
                  {line}
                </div>
              ))}
            </div>
          );
        }

        const rowClass = part.added
          ? 'bg-emerald-50/80 text-emerald-950 border-l-2 border-emerald-500'
          : part.removed
            ? 'bg-rose-50/80 text-rose-950 border-l-2 border-rose-400'
            : 'text-zinc-500 border-l-2 border-transparent';
        const prefix = part.added ? '+' : part.removed ? '-' : ' ';

        return (
          <div key={idx}>
            {rawLines.map((line, lIdx) => (
              <div key={lIdx} className={`px-3 whitespace-pre ${rowClass}`}>
                <span className="inline-block w-4 select-none opacity-55">{prefix}</span>
                {line}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
};

/** 单次 Usage 账单紧凑卡片（严格遵守红线：reasoning 已含在 output 内，绝不二次相加） */
const UsageBillCard: React.FC<{
  title?: string;
  usage: PiUsage;
  cacheHitRate?: number | null;
  reasoningPercentOfOutput?: number | null;
  tokensPerSecond?: number | null;
  ttftMs?: number | null;
  durationMs?: number;
  isDurationEstimated?: boolean;
}> = ({
  title = '单次调用 Token 账单',
  usage,
  cacheHitRate,
  reasoningPercentOfOutput,
  tokensPerSecond,
  ttftMs,
  durationMs,
  isDurationEstimated,
}) => {
  const computedCacheRate =
    typeof cacheHitRate === 'number'
      ? cacheHitRate
      : usage.cacheRead > 0 && usage.input + usage.cacheRead > 0
        ? Math.round((usage.cacheRead / (usage.input + usage.cacheRead)) * 100)
        : null;

  const computedReasoningPct =
    typeof reasoningPercentOfOutput === 'number'
      ? reasoningPercentOfOutput
      : typeof usage.reasoning === 'number' && usage.reasoning > 0 && usage.output > 0
        ? Math.min(100, Math.round((usage.reasoning / usage.output) * 100))
        : null;

  const costLabel = usage.cost?.total > 0 ? formatCostUsd(usage.cost.total) : '';

  return (
    <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/70 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] font-semibold text-zinc-800">{title}</span>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          {computedCacheRate !== null && (
            <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-sans text-[10px] font-medium">
              缓存省流 {computedCacheRate}%
            </span>
          )}
          {costLabel && <span className="text-zinc-700 font-medium">{costLabel}</span>}
        </div>
      </div>

      <div className="grid grid-cols-2 @[460px]:grid-cols-4 gap-2 text-[11px]">
        <div className="rounded-lg bg-white border border-[#ECECEE] px-2.5 py-1.5">
          <div className="text-[10px] text-zinc-400">常规输入</div>
          <div className="font-mono font-semibold text-zinc-900 tabular-nums">
            {formatTokenCount(usage.input)}
          </div>
        </div>
        <div className="rounded-lg bg-white border border-[#ECECEE] px-2.5 py-1.5">
          <div className="text-[10px] text-zinc-400">缓存命中读</div>
          <div className="font-mono font-semibold text-emerald-700 tabular-nums">
            {formatTokenCount(usage.cacheRead)}
          </div>
        </div>
        <div className="rounded-lg bg-white border border-[#ECECEE] px-2.5 py-1.5">
          <div className="text-[10px] text-zinc-400">缓存写入</div>
          <div className="font-mono font-semibold text-zinc-800 tabular-nums">
            {formatTokenCount(usage.cacheWrite)}
          </div>
        </div>
        <div className="rounded-lg bg-white border border-[#ECECEE] px-2.5 py-1.5">
          <div className="text-[10px] text-zinc-400">模型输出</div>
          <div className="font-mono font-semibold text-zinc-900 tabular-nums">
            {formatTokenCount(usage.output)}
          </div>
        </div>
      </div>

      {/* 思考推理占比提示（严守红线：明确说明已包含在输出中） */}
      {typeof usage.reasoning === 'number' && usage.reasoning > 0 && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-violet-50/60 border border-violet-200/60 text-[11px] text-violet-900">
          <span>
            其中思考推理{' '}
            <strong className="font-mono">{formatTokenCount(usage.reasoning)}</strong>
            {computedReasoningPct !== null ? `（占输出 ${computedReasoningPct}%）` : ''}
          </span>
          <span className="text-[10px] text-violet-600/90 shrink-0">已含在输出内，不重复计费</span>
        </div>
      )}

      {/* 速度 / 首字延迟 / 总计行 */}
      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-zinc-500 pt-0.5">
        <div className="flex items-center gap-2.5 flex-wrap font-mono text-[10.5px]">
          {typeof tokensPerSecond === 'number' && <span>速率 {tokensPerSecond} tok/s</span>}
          {typeof ttftMs === 'number' && <span>首字 {formatTraceDuration(ttftMs)}</span>}
          {typeof durationMs === 'number' && durationMs > 0 && (
            <span>耗时 {formatTraceDuration(durationMs, isDurationEstimated)}</span>
          )}
        </div>
        <span className="font-mono text-[10.5px] text-zinc-600">
          合计 {usage.totalTokens.toLocaleString()} tok
        </span>
      </div>
    </div>
  );
};

/** 多模态图片缩略图组（点击可在灯箱中高清查看） */
const ImageGallerySection: React.FC<{
  title: string;
  images: TraceImageDescriptor[];
  onZoom: (img: TraceImageDescriptor) => void;
}> = ({ title, images, onZoom }) => {
  if (images.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-700">
        <ImageIcon className="w-3.5 h-3.5 text-cyan-600" />
        <span>
          {title}（{images.length} 张）
        </span>
      </div>
      <div className="grid grid-cols-1 @[420px]:grid-cols-2 gap-2">
        {images.map((img, i) => (
          <button
            key={i}
            type="button"
            onClick={() => onZoom(img)}
            className="group relative rounded-xl border border-[#ECECEE] bg-[#F8F9FA] overflow-hidden text-left hover:border-zinc-300 transition-colors cursor-pointer"
            title="点击放大查看高清原图"
          >
            <img
              src={`data:${img.mimeType};base64,${img.data}`}
              alt={`图片 ${i + 1}`}
              className="w-full max-h-48 object-contain bg-white"
            />
            <div className="px-2.5 py-1.5 border-t border-[#ECECEE] flex items-center justify-between text-[10.5px] text-zinc-500">
              <span className="font-mono truncate">{img.mimeType}</span>
              <span className="inline-flex items-center gap-1 shrink-0 font-mono">
                {formatByteSize(img.approxBytes)}
                <Maximize2 className="w-3 h-3 text-zinc-400 group-hover:text-zinc-800" />
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};

/** 工具声明折叠卡片（提取 parameters.properties 为易读参数表） */
const ToolDeclarationCard: React.FC<{ tool: PiToolDeclaration }> = ({ tool }) => {
  const [open, setOpen] = useState(false);

  const paramRows = useMemo(() => {
    const schema = tool.parameters as
      | { properties?: Record<string, Record<string, unknown>>; required?: string[] }
      | undefined;
    if (!schema?.properties || typeof schema.properties !== 'object') return [];
    const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
    return Object.entries(schema.properties).map(([key, prop]) => ({
      key,
      type: typeof prop?.type === 'string' ? prop.type : 'any',
      required: reqSet.has(key),
      description: typeof prop?.description === 'string' ? prop.description : '',
    }));
  }, [tool.parameters]);

  return (
    <div className="rounded-lg border border-[#ECECEE] bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[#F8F9FA] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {open ? (
            <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
          ) : (
            <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
          )}
          <span className="font-mono text-[11.5px] font-medium text-zinc-800 truncate">
            {tool.name}
          </span>
        </div>
        <span className="text-[10px] text-zinc-400 shrink-0">
          {paramRows.length > 0 ? `${paramRows.length} 参数` : '无参数'}
        </span>
      </button>

      {open && (
        <div className="px-3 py-2 border-t border-[#ECECEE] bg-[#F8F9FA]/50 space-y-2 text-[11.5px]">
          {tool.description && (
            <p className="text-zinc-600 leading-relaxed whitespace-pre-wrap">{tool.description}</p>
          )}
          {paramRows.length > 0 && (
            <div className="rounded-lg border border-[#ECECEE] bg-white overflow-hidden">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="bg-[#F8F9FA] border-b border-[#ECECEE] text-zinc-500">
                    <th className="px-2 py-1 font-medium">参数名</th>
                    <th className="px-2 py-1 font-medium">类型</th>
                    <th className="px-2 py-1 font-medium">说明</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECECEE]">
                  {paramRows.map((p) => (
                    <tr key={p.key}>
                      <td className="px-2 py-1 font-mono text-zinc-800 align-top whitespace-nowrap">
                        {p.key}
                        {p.required && <span className="text-rose-500 ml-0.5">*</span>}
                      </td>
                      <td className="px-2 py-1 font-mono text-zinc-500 align-top whitespace-nowrap">
                        {p.type}
                      </td>
                      <td className="px-2 py-1 text-zinc-600 align-top break-words">
                        {p.description || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================
// 7 类节点的专属白话详情子视图
// ============================================================

/** 扁平清爽的开局装配总览区（身份 / 规矩 / 工具与 MCP / 技能点亮 / 中途热变更） */
const LoadoutOverviewBlock: React.FC<{
  loadout: TraceLoadoutLayer;
  onSelectNode?: (nodeId: string) => void;
  onPreviewFile?: (filePath: string) => void;
  onOpenExtensionsSettings?: () => void;
}> = ({ loadout, onSelectNode, onPreviewFile, onOpenExtensionsSettings }) => {
  const hotPatches = loadout.patches.filter((p) => !p.isInitial);
  const litSkillCount = loadout.skills.filter((s) => s.hitCount > 0).length;
  const modelDisplay = loadout.identity.modelId || loadout.identity.modelName || '未选模型';
  const thinkingDisplay = loadout.identity.thinkingLevel || 'off';

  const sortedSkills = [...loadout.skills].sort((a, b) => {
    if (a.hitCount > 0 && b.hitCount === 0) return -1;
    if (a.hitCount === 0 && b.hitCount > 0) return 1;
    return b.hitCount - a.hitCount || a.name.localeCompare(b.name);
  });

  const sortedMcps = [...loadout.mcpServers].sort((a, b) => {
    if (a.hitCount !== b.hitCount) return b.hitCount - a.hitCount;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <div className="divide-y divide-[#F1F2F4] border-b border-[#ECECEE] pb-1">
      {/* 1. 身份与工作区 */}
      <div className="pb-3 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
            <Cpu className="w-3.5 h-3.5 text-zinc-400" />
            身份与工作区
          </span>
          {onOpenExtensionsSettings && (
            <button
              type="button"
              onClick={onOpenExtensionsSettings}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-800 cursor-pointer"
            >
              <Settings className="w-3 h-3" />
              <span>管理配置</span>
            </button>
          )}
        </div>
        <div className="space-y-1 text-[12px]">
          <div className="flex items-center justify-between gap-3">
            <span className="text-zinc-400 shrink-0">模型</span>
            <span className="font-mono text-[11.5px] text-zinc-800 truncate">{modelDisplay}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-zinc-400 shrink-0">思考强度</span>
            <span className="text-zinc-700">
              {thinkingDisplay}
              {loadout.identity.provider ? (
                <span className="text-zinc-400 ml-1">({loadout.identity.provider})</span>
              ) : null}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-zinc-400 shrink-0">工作目录</span>
            <span
              className="font-mono text-[11px] text-zinc-600 truncate"
              title={loadout.identity.cwd || '未指定'}
            >
              {loadout.identity.cwd || '未指定'}
            </span>
          </div>
        </div>
      </div>

      {/* 2. 遵守的规矩 */}
      <div className="py-3 space-y-1.5">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800">
            <FileText className="w-3.5 h-3.5 text-zinc-400" />
            遵守的规矩 (AGENTS.md)
          </span>
          <span className="text-[11px] text-zinc-400">
            {loadout.ruleFiles.length > 0 ? `${loadout.ruleFiles.length} 份` : '未加载'}
          </span>
        </div>
        {loadout.ruleFiles.length === 0 ? (
          <p className="text-[11.5px] text-zinc-400">本会话未加载全局或项目规矩文件。</p>
        ) : (
          <div className="space-y-1">
            {loadout.ruleFiles.map((rule) => (
              <div
                key={rule.filePath}
                className="flex items-center justify-between gap-2 text-[11.5px]"
              >
                <button
                  type="button"
                  data-file-path={rule.filePath}
                  onClick={() => onPreviewFile?.(rule.filePath)}
                  title={`点击预览规则文件\n${rule.filePath}`}
                  className="inline-flex items-center gap-1.5 min-w-0 text-left text-zinc-700 hover:text-zinc-950 cursor-pointer"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      rule.hitCount > 0
                        ? 'bg-emerald-500'
                        : rule.inSystemPrompt
                          ? 'bg-amber-400'
                          : 'bg-zinc-300'
                    }`}
                  />
                  <span className="font-mono text-[11px] truncate">{rule.label}</span>
                </button>
                <span className="text-[10.5px] text-zinc-400 shrink-0">
                  {rule.scope === 'global' ? '全局' : '项目'}
                  {rule.inSystemPrompt ? ' · 开局已装' : ''}
                  {rule.hitCount > 0 ? ` · ×${rule.hitCount}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. 随身工具箱与 MCP */}
      <div className="py-3 space-y-1.5">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800">
            <Wrench className="w-3.5 h-3.5 text-zinc-400" />
            工具箱与 MCP
          </span>
          <span className="text-[11px] text-zinc-400">
            {loadout.activeTools.length > 0 ? (
              <>
                内置 {loadout.toolGroups.builtin.length}
                {sortedMcps.length > 0 ? ` · MCP ${sortedMcps.length}` : ''}
                {loadout.toolGroups.extension.length > 0
                  ? ` · 扩展 ${loadout.toolGroups.extension.length}`
                  : ''}
              </>
            ) : sortedMcps.length > 0 ? (
              `MCP ${sortedMcps.length}`
            ) : (
              '未挂载外部 MCP'
            )}
          </span>
        </div>
        {sortedMcps.length === 0 ? (
          <p className="text-[11.5px] text-zinc-400">
            {loadout.activeTools.length > 0
              ? `已装备 ${loadout.toolGroups.builtin.length} 个内置工具${
                  loadout.toolGroups.extension.length > 0
                    ? `、${loadout.toolGroups.extension.length} 个扩展工具`
                    : ''
                }，未挂载外部 MCP。`
              : '未挂载外部 MCP（发送首条消息后将记录完整工具清单）。'}
          </p>
        ) : (
          <div className="space-y-1">
            {sortedMcps.map((mcp) => (
              <div
                key={mcp.name}
                className="flex items-center justify-between gap-2 text-[11.5px]"
                title={mcp.description || mcp.exposureLabel}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      !mcp.enabled
                        ? 'bg-zinc-300'
                        : mcp.hitCount > 0
                          ? 'bg-emerald-500'
                          : 'bg-cyan-500'
                    }`}
                  />
                  <Globe className="w-3 h-3 text-zinc-400 shrink-0" />
                  <span
                    className={`truncate ${
                      mcp.enabled ? 'text-zinc-800 font-medium' : 'text-zinc-400 line-through'
                    }`}
                  >
                    {mcp.name}
                  </span>
                </span>
                <span className="text-[10.5px] text-zinc-400 shrink-0">
                  {!mcp.enabled
                    ? '已停用'
                    : mcp.exposure === 'deferred'
                      ? '按需检索'
                      : mcp.exposure === 'direct'
                        ? '直连可用'
                        : mcp.exposure === 'codemode'
                          ? '脚本调用'
                          : '隐藏'}
                  {mcp.hitCount > 0 ? ` · ×${mcp.hitCount}` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. 技能包（点亮 vs 待命） */}
      <div className="py-3 space-y-1.5">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800">
            <BookOpen className="w-3.5 h-3.5 text-zinc-400" />
            技能包 (Skills)
          </span>
          <span className="text-[11px] text-zinc-400">
            {loadout.skills.length > 0
              ? `已点亮 ${litSkillCount} / 共 ${loadout.skills.length}`
              : '未挂载技能'}
          </span>
        </div>
        {sortedSkills.length === 0 ? (
          <p className="text-[11.5px] text-zinc-400">
            未挂载技能（可在右侧「能力」栏按需开启）。
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {sortedSkills.map((sk) => {
              const isLit = sk.hitCount > 0;
              return (
                <button
                  key={sk.filePath || sk.name}
                  type="button"
                  data-file-path={sk.filePath || undefined}
                  onClick={() => sk.filePath && onPreviewFile?.(sk.filePath)}
                  title={`${sk.name}${sk.description ? `\n${sk.description}` : ''}\n点击预览 SKILL.md`}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                    isLit
                      ? 'bg-emerald-50/70 border-emerald-200/80 text-emerald-800 font-medium'
                      : 'bg-[#FAFAFB] border-[#ECECEE] text-zinc-500 hover:text-zinc-800 hover:border-zinc-300'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      isLit ? 'bg-emerald-500' : 'bg-zinc-300'
                    }`}
                  />
                  <span className="truncate max-w-[160px]">{sk.name}</span>
                  {isLit && <span className="font-mono text-[10px]">×{sk.hitCount}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. 中途热变更直达 */}
      {hotPatches.length > 0 && (
        <div className="py-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800">
              <Zap className="w-3.5 h-3.5 text-violet-500" />
              本场中途热变更 ({hotPatches.length})
            </span>
            <span className="text-[10.5px] text-zinc-400">点击查看分段 Diff</span>
          </div>
          <div className="space-y-1">
            {hotPatches.map((patch, idx) => (
              <button
                key={patch.id}
                type="button"
                onClick={() => onSelectNode?.(patch.id)}
                className="w-full px-2.5 py-1.5 rounded-md bg-[#FAFAFB] hover:bg-[#F4F4F5] flex items-center justify-between gap-2 text-left text-[11.5px] text-zinc-700 cursor-pointer transition-colors"
              >
                <span className="truncate">
                  <span className="font-mono text-[10.5px] text-violet-600 mr-1.5">#{idx + 1}</span>
                  {patch.summary}
                </span>
                <span className="text-[10.5px] font-mono text-zinc-400 shrink-0">
                  {formatTraceClock(patch.timestamp)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/** 1. System / 开局装备 / 中途热变更视图 */
const SystemPlainView: React.FC<{
  detail: TraceSystemPlainDetail;
  loadout?: TraceLoadoutLayer;
  onSelectNode?: (nodeId: string) => void;
  onPreviewFile?: (filePath: string) => void;
  onOpenExtensionsSettings?: () => void;
}> = ({ detail, loadout, onSelectNode, onPreviewFile, onOpenExtensionsSettings }) => {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopySection = async (key: string, text: string) => {
    const ok = await copyPlainText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1500);
    }
  };

  return (
    <div className="space-y-4">
      {/* 开局系统节点上方直接融入扁平开局装配总览 */}
      {detail.isInitial && loadout && (
        <LoadoutOverviewBlock
          loadout={loadout}
          onSelectNode={onSelectNode}
          onPreviewFile={onPreviewFile}
          onOpenExtensionsSettings={onOpenExtensionsSettings}
        />
      )}

      {/* 顶栏白话说明（仅非初始热补丁或压缩检查点时展示，初始节点已由装配总览说明） */}
      {(!detail.isInitial || !loadout) && (
        <div className="rounded-lg border border-[#ECECEE] bg-[#FAFAFB] p-3 space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
            <Sparkles className="w-3.5 h-3.5 text-violet-500" />
            <span>
              {detail.fromCompactionCheckpoint
                ? '上下文压缩检查点 · 完整系统提示词快照'
                : detail.isInitial
                  ? '开局系统提示词与初始工具装备'
                  : '运行中途环境热更新补丁'}
            </span>
          </div>
          <p className="text-[12.5px] text-zinc-800 leading-relaxed">{detail.summary}</p>
        </div>
      )}

      {/* 工具增删区 */}
      {(detail.toolsAdded.length > 0 || detail.toolsRemoved.length > 0) && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11.5px] font-semibold text-zinc-800">
            <span className="inline-flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-emerald-600" />
              工具声明变更
            </span>
            <span className="text-[10.5px] font-normal text-zinc-400">
              {detail.toolsAdded.length > 0 ? `+${detail.toolsAdded.length} 新增` : ''}
              {detail.toolsAdded.length > 0 && detail.toolsRemoved.length > 0 ? ' · ' : ''}
              {detail.toolsRemoved.length > 0 ? `-${detail.toolsRemoved.length} 移除` : ''}
            </span>
          </div>

          {detail.toolsRemoved.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {detail.toolsRemoved.map((name) => (
                <span
                  key={name}
                  className="px-2 py-0.5 rounded-full bg-rose-50 border border-rose-200/70 text-[11px] font-mono text-rose-700 line-through"
                >
                  {name}
                </span>
              ))}
            </div>
          )}

          {detail.toolsAdded.length > 0 && (
            <div className="space-y-1.5">
              {detail.toolsAdded.map((tool) => (
                <ToolDeclarationCard key={tool.name} tool={tool} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 中途热更新分段红绿 Diff */}
      {!detail.isInitial && detail.sectionDiffs.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
            <FileDiff className="w-3.5 h-3.5 text-violet-600" />
            <span>系统提示词分段变更对比（{detail.sectionDiffs.length} 段）</span>
          </div>
          {detail.sectionDiffs.map((diff) => {
            const totalLines =
              diff.beforeCleanContent.split('\n').length +
              diff.afterCleanContent.split('\n').length;
            const deltaTokens = diff.afterTokens - diff.beforeTokens;
            return (
              <div
                key={diff.key}
                className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/50 p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`px-1.5 py-[0.5px] rounded text-[10px] font-medium shrink-0 ${
                        diff.changeType === 'added'
                          ? 'bg-emerald-50 text-emerald-700'
                          : diff.changeType === 'removed'
                            ? 'bg-rose-50 text-rose-700'
                            : 'bg-blue-50 text-blue-700'
                      }`}
                    >
                      {diff.changeType === 'added'
                        ? '新增段'
                        : diff.changeType === 'removed'
                          ? '移除段'
                          : '更新段'}
                    </span>
                    <span className="font-medium text-zinc-800 truncate">{diff.title}</span>
                    <span className="font-mono text-[10px] text-zinc-400">({diff.key})</span>
                  </div>
                  <span className="font-mono text-[10.5px] text-zinc-500 shrink-0">
                    {deltaTokens >= 0 ? `+${deltaTokens}` : deltaTokens} tok
                  </span>
                </div>
                <EnhancedLineDiffView
                  oldText={diff.beforeCleanContent}
                  newText={diff.afterCleanContent}
                  isLargeDiff={totalLines > MAX_SYSTEM_DIFF_LINES}
                  totalLines={totalLines}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* 分段提示词折叠卡片 */}
      {detail.sections.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11.5px] font-semibold text-zinc-800">
            分段系统提示词（共 {detail.sections.length} 段，已自动剥离 XML 外壳）
          </div>
          <div className="space-y-1.5">
            {detail.sections.map((sec) => {
              const isOpen = Boolean(openSections[sec.key]);
              return (
                <div
                  key={sec.key}
                  className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden"
                >
                  <div className="px-3 py-2 flex items-center justify-between gap-2 hover:bg-[#F8F9FA] transition-colors">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenSections((prev) => ({ ...prev, [sec.key]: !prev[sec.key] }))
                      }
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      {isOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      )}
                      <span className="text-[12px] font-medium text-zinc-800 truncate">
                        {sec.title}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400 shrink-0">
                        {sec.key}
                      </span>
                    </button>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[10.5px] text-zinc-400">
                        ~{formatTokenCount(sec.estimatedTokens)} tok
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopySection(sec.key, sec.cleanContent)}
                        className="p-1 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 cursor-pointer"
                        title="复制该段提示词正文"
                      >
                        {copiedKey === sec.key ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <pre className="px-3.5 py-2.5 border-t border-[#ECECEE] bg-[#F8F9FA]/60 text-[11.5px] leading-relaxed font-mono text-zinc-700 whitespace-pre-wrap break-words max-h-72 overflow-y-auto select-text">
                      {sec.cleanContent || '（此段为空）'}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* forceSystemPrompt 强制整段提示词 */}
      {detail.forcedPromptContent && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold text-zinc-800">强制系统提示词全文</div>
          <pre className="p-3 rounded-xl border border-[#ECECEE] bg-[#F8F9FA] text-[11.5px] leading-relaxed font-mono text-zinc-700 whitespace-pre-wrap break-words max-h-80 overflow-y-auto select-text">
            {detail.forcedPromptContent}
          </pre>
        </div>
      )}
    </div>
  );
};

/** 2. 用户提问视图 */
const UserPlainView: React.FC<{
  detail: TraceUserPlainDetail;
  onPreviewFile?: (filePath: string) => void;
  onZoomImage: (img: TraceImageDescriptor) => void;
}> = ({ detail, onPreviewFile, onZoomImage }) => (
  <div className="space-y-4">
    {detail.explicitSkillName && (
      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-violet-50 border border-violet-200/80 text-[11.5px] text-violet-800">
        <Sparkles className="w-3.5 h-3.5" />
        <span>显式触发技能：{detail.explicitSkillName}</span>
      </div>
    )}

    <div className="space-y-1.5">
      <div className="text-[11.5px] font-semibold text-zinc-800">完整提问内容</div>
      <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/75 p-3.5 text-[13px] leading-relaxed text-zinc-800 whitespace-pre-wrap break-words select-text">
        {detail.text || '（仅包含图片或附件）'}
      </div>
    </div>

    <ImageGallerySection title="附带多模态图片" images={detail.images} onZoom={onZoomImage} />

    {detail.attachedFiles.length > 0 && (
      <div className="space-y-1.5">
        <div className="text-[11.5px] font-semibold text-zinc-800">
          关联工作区附件（{detail.attachedFiles.length} 份）
        </div>
        <div className="space-y-1.5">
          {detail.attachedFiles.map((f) => (
            <button
              key={f.path}
              type="button"
              data-file-path={f.path}
              onClick={() => onPreviewFile?.(f.path)}
              className="w-full px-3 py-2 rounded-lg border border-[#ECECEE] bg-white hover:bg-[#F8F9FA] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
              title={`点击在右侧预览\n${f.path}`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="text-[12px] font-medium text-zinc-800 truncate">{f.basename}</span>
              </span>
              <span className="text-[10.5px] font-mono text-zinc-400 truncate max-w-[180px]">
                {f.path}
              </span>
            </button>
          ))}
        </div>
      </div>
    )}
  </div>
);

/** 3. AI 思考推理视图 */
const ThinkingPlainView: React.FC<{ detail: TraceThinkingPlainDetail }> = ({ detail }) => {
  const [innerQuery, setInnerQuery] = useState('');
  const matchCount = useMemo(
    () => countOccurrences(detail.thinkingText, innerQuery),
    [detail.thinkingText, innerQuery]
  );

  return (
    <div className="space-y-3.5">
      {/* 核心意图高亮卡 */}
      <div className="rounded-xl border border-violet-200/80 bg-violet-50/55 p-3 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-violet-800">
            <Brain className="w-3.5 h-3.5" />
            核心思考意图
          </span>
          <div className="flex items-center gap-2 text-[10.5px] font-mono text-violet-600/90">
            <span>{detail.charCount.toLocaleString()} 字</span>
            {typeof detail.durationMs === 'number' && detail.durationMs > 0 && (
              <span>{formatTraceDuration(detail.durationMs, detail.isDurationEstimated)}</span>
            )}
          </div>
        </div>
        <p className="text-[12.5px] text-violet-950 leading-relaxed">
          {detail.redacted
            ? '模型厂商对这段思考内容进行了安全折叠脱敏，未返回明文。'
            : detail.intent || '内部推理分析'}
        </p>
        {detail.hasEncryptedSignature && (
          <div className="pt-1 text-[10.5px] text-violet-700/80">
            注：附带模型厂商加密思考签名（thinkingSignature），可在「原始数据 (JSON)」查看。
          </div>
        )}
      </div>

      {/* 页内搜索 + 完整思考正文 */}
      {!detail.redacted && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-zinc-800">完整思考推理过程</span>
            <div className="relative w-44">
              <Search className="w-3 h-3 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={innerQuery}
                onChange={(e) => setInnerQuery(e.target.value)}
                placeholder="页内搜索思考…"
                className="w-full h-6 pl-6 pr-12 rounded-md bg-[#F8F9FA] border border-[#ECECEE] focus:border-zinc-400 focus:bg-white outline-none text-[11px] text-zinc-700"
              />
              {innerQuery && (
                <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-zinc-400">
                  {matchCount}
                </span>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/70 p-3.5 max-h-[520px] overflow-y-auto text-[12.5px] leading-relaxed text-zinc-700 whitespace-pre-wrap break-words select-text">
            {renderHighlightedText(detail.thinkingText || '（无思考正文）', innerQuery)}
          </div>
        </div>
      )}
    </div>
  );
};

/** 4. AI 动手（工具与直接命令）视图 */
const ToolPlainView: React.FC<{
  detail: TraceToolPlainDetail;
  onPreviewFile?: (filePath: string) => void;
  onZoomImage: (img: TraceImageDescriptor) => void;
}> = ({ detail, onPreviewFile, onZoomImage }) => {
  const [showFullResult, setShowFullResult] = useState(false);
  const [expandedLongArgs, setExpandedLongArgs] = useState<Record<string, boolean>>({});
  const [showRawEditArgs, setShowRawEditArgs] = useState(false);

  const isEditTool = detail.toolName === 'edit' && Boolean(detail.editPairs?.length);
  const isBashTool =
    detail.toolName === 'bash' ||
    detail.toolName === 'bashExecution' ||
    typeof detail.bashCommand === 'string';

  const statusText =
    detail.status === 'running' ? '执行中' : detail.status === 'error' ? '执行失败' : '执行成功';
  const statusColor =
    detail.status === 'running'
      ? 'text-blue-600'
      : detail.status === 'error'
        ? 'text-rose-600'
        : 'text-emerald-600';

  const maxNestedDur = useMemo(() => {
    if (!detail.nestedCalls?.calls.length) return 1;
    return Math.max(
      1,
      ...detail.nestedCalls.calls.map((c) => (typeof c.durationMs === 'number' ? c.durationMs : 0))
    );
  }, [detail.nestedCalls]);

  return (
    <div className="space-y-4">
      {/* 顶部四格微指标（随检查器拖拽宽度容器自适应，窄栏 2×2、宽栏 1×4） */}
      <div className="grid grid-cols-2 @[460px]:grid-cols-4 gap-2 text-[11px]">
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/70 px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-zinc-400">能力来源</div>
          <div className="mt-0.5 font-medium text-zinc-800 truncate" title={detail.sourceLabel}>
            {detail.sourceLabel}
          </div>
        </div>
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/70 px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-zinc-400">执行状态</div>
          <div className={`mt-0.5 font-semibold inline-flex items-center gap-1 ${statusColor}`}>
            {detail.status === 'running' && <Loader2 className="w-3 h-3 animate-spin" />}
            {statusText}
          </div>
        </div>
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/70 px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-zinc-400">
            耗时{detail.isDurationEstimated ? '（推算）' : '（精确）'}
          </div>
          <div className="mt-0.5 font-mono font-semibold text-zinc-900 tabular-nums">
            {detail.durationMs && detail.durationMs > 0
              ? formatTraceDuration(detail.durationMs, detail.isDurationEstimated)
              : '—'}
          </div>
        </div>
        <div className="rounded-lg border border-[#ECECEE] bg-[#F8F9FA]/70 px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-zinc-400">返回体积</div>
          <div className="mt-0.5 font-mono font-semibold text-zinc-800 truncate">
            {formatByteSize(detail.resultBytes)}
            {detail.resultLineCount > 0 ? ` · ${detail.resultLineCount}行` : ''}
          </div>
        </div>
      </div>

      {/* 报错摘要卡 */}
      {detail.isError && (
        <div className="rounded-xl border border-rose-200/80 bg-rose-50/70 p-3 flex items-start gap-2 text-[12px] text-rose-900">
          <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
          <div className="min-w-0 whitespace-pre-wrap break-words font-mono text-[11.5px]">
            {detail.errorMessage || detail.resultPreviewText || '工具执行返回错误'}
          </div>
        </div>
      )}

      {/* 关联文件快捷预览条（read / write / edit） */}
      {detail.filePath && (
        <div
          data-file-path={detail.filePath}
          className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/70 px-3 py-2 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileCode2 className="w-4 h-4 text-zinc-500 shrink-0" />
            <span className="font-mono text-[11.5px] text-zinc-800 truncate" title={detail.filePath}>
              {detail.filePath}
            </span>
          </div>
          {onPreviewFile && (
            <button
              type="button"
              data-file-path={detail.filePath}
              onClick={() => onPreviewFile(detail.filePath!)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#ECECEE] hover:border-zinc-300 text-[11px] font-medium text-zinc-700 hover:text-zinc-950 transition-colors cursor-pointer shrink-0"
            >
              <Eye className="w-3 h-3" />
              <span>预览文件</span>
            </button>
          )}
        </div>
      )}

      {/* A. edit 专属增强红绿行级 Diff */}
      {isEditTool && detail.editPairs && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-semibold text-zinc-800 inline-flex items-center gap-1.5">
              <FileDiff className="w-3.5 h-3.5 text-blue-600" />
              代码变更 Diff（共 {detail.editPairs.length} 处替换）
            </span>
            <button
              type="button"
              onClick={() => setShowRawEditArgs((v) => !v)}
              className="text-[11px] text-zinc-400 hover:text-zinc-700 cursor-pointer"
            >
              {showRawEditArgs ? '隐藏参数表' : '查看参数表'}
            </button>
          </div>
          {detail.editPairs.map((pair: TraceEditPair, idx: number) => (
            <div key={idx} className="space-y-1">
              {detail.editPairs!.length > 1 && (
                <div className="flex items-center justify-between text-[10.5px] text-zinc-500">
                  <span>第 {idx + 1} 处修改</span>
                  <span className="font-mono">
                    <span className="text-emerald-600 mr-1.5">+{pair.addedLines}</span>
                    <span className="text-rose-500">-{pair.removedLines}</span>
                  </span>
                </div>
              )}
              <EnhancedLineDiffView
                oldText={pair.oldText}
                newText={pair.newText}
                isLargeDiff={pair.isLargeDiff}
                addedLines={pair.addedLines}
                removedLines={pair.removedLines}
                totalLines={pair.totalLines}
              />
            </div>
          ))}
        </div>
      )}

      {/* B. bash / bashExecution 专属终端命令与输出框 */}
      {isBashTool && (
        <div className="rounded-xl border border-[#ECECEE] overflow-hidden">
          <div className="px-3 py-2 bg-[#F8F9FA] border-b border-[#ECECEE] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 min-w-0 font-mono text-[12px] text-zinc-900">
              <Terminal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              <span className="break-all select-text">$ {detail.bashCommand || '(空命令)'}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0 text-[10.5px]">
              {typeof detail.exitCode === 'number' && (
                <span
                  className={`px-1.5 py-0.5 rounded font-mono font-medium ${
                    detail.exitCode === 0
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  exit {detail.exitCode}
                </span>
              )}
              {detail.cancelled && (
                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800">已中止</span>
              )}
              {detail.excludeFromContext && (
                <span className="px-1.5 py-0.5 rounded bg-zinc-200/70 text-zinc-600">
                  仅本地·未进 AI 记忆
                </span>
              )}
            </div>
          </div>

          {detail.truncated && (
            <div className="px-3 py-1.5 bg-amber-50/60 border-b border-amber-200/60 flex items-center justify-between gap-2 text-[11px] text-amber-900">
              <span>终端输出较长已截断</span>
              {detail.fullOutputPath && onPreviewFile && (
                <button
                  type="button"
                  data-file-path={detail.fullOutputPath}
                  onClick={() => onPreviewFile(detail.fullOutputPath!)}
                  className="underline hover:text-amber-950 cursor-pointer font-mono text-[10.5px]"
                >
                  打开完整日志 ({shortPathBase(detail.fullOutputPath)})
                </button>
              )}
            </div>
          )}

          {detail.resultText && (
            <pre className="p-3 bg-white font-mono text-[11.5px] leading-5 text-zinc-800 overflow-x-auto max-h-72 whitespace-pre-wrap break-words select-text">
              {showFullResult ? detail.resultText : detail.resultPreviewText}
            </pre>
          )}
          {detail.isResultLarge && !showFullResult && (
            <div className="px-3 py-1.5 border-t border-[#ECECEE] bg-[#F8F9FA] text-center">
              <button
                type="button"
                onClick={() => setShowFullResult(true)}
                className="text-[11px] text-zinc-600 hover:text-zinc-950 cursor-pointer"
              >
                展开全部终端输出（共 {formatByteSize(detail.resultBytes)}）
              </button>
            </div>
          )}
        </div>
      )}

      {/* C. write 专属写入内容预览 */}
      {detail.writePreview && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-semibold text-zinc-800">写入文件内容预览</span>
            <span className="text-[10.5px] font-mono text-zinc-400">
              {detail.writePreview.lineCount} 行 · {formatByteSize(detail.writePreview.byteSize)}
              {detail.writePreview.truncated ? '（已截取前段）' : ''}
            </span>
          </div>
          <pre className="p-3 rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/75 font-mono text-[11.5px] leading-5 text-zinc-800 overflow-x-auto max-h-64 whitespace-pre-wrap break-words select-text">
            {detail.writePreview.content}
          </pre>
        </div>
      )}

      {/* D. 结构化参数键值表（MCP 与普通工具默认展示，告别裸 JSON 花括号） */}
      {detail.argEntries.length > 0 && (!isEditTool || showRawEditArgs) && !isBashTool && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold text-zinc-800">调用参数</div>
          <div className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden divide-y divide-[#ECECEE]">
            {detail.argEntries.map((entry) => {
              const expanded = Boolean(expandedLongArgs[entry.key]);
              const rawVal = detail.args[entry.key];
              const fullStr =
                typeof rawVal === 'string'
                  ? rawVal
                  : (() => {
                      try {
                        return JSON.stringify(rawVal, null, 2);
                      } catch {
                        return String(rawVal);
                      }
                    })();
              return (
                <div
                  key={entry.key}
                  className="px-3 py-2 flex items-start justify-between gap-3 text-[11.5px]"
                >
                  <span className="font-mono text-zinc-500 shrink-0 min-w-[88px] max-w-[140px] truncate">
                    {entry.key}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div
                      className={`font-mono text-zinc-800 break-all select-text ${
                        expanded ? 'whitespace-pre-wrap' : 'line-clamp-3'
                      }`}
                    >
                      {expanded ? fullStr : entry.valuePreview}
                    </div>
                    {entry.isLong && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedLongArgs((prev) => ({
                            ...prev,
                            [entry.key]: !prev[entry.key],
                          }))
                        }
                        className="mt-1 text-[10.5px] text-blue-600 hover:text-blue-700 cursor-pointer"
                      >
                        {expanded ? '收起参数值' : '展开完整参数值'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* E. 内联多模态图片高清渲染（如 Playwright 截图） */}
      <ImageGallerySection title="返回内联图片" images={detail.inlineImages} onZoom={onZoomImage} />

      {/* F. 工具返回结果正文（非 bash 工具） */}
      {!isBashTool && detail.resultText && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-semibold text-zinc-800">工具返回结果</span>
            <span className="font-mono text-[10.5px] text-zinc-400">
              {formatByteSize(detail.resultBytes)}
            </span>
          </div>
          <pre
            className={`p-3 rounded-xl border font-mono text-[11.5px] leading-5 overflow-x-auto max-h-72 whitespace-pre-wrap break-words select-text ${
              detail.isError
                ? 'border-rose-200/80 bg-rose-50/40 text-rose-900'
                : 'border-[#ECECEE] bg-[#F8F9FA]/75 text-zinc-800'
            }`}
          >
            {showFullResult ? detail.resultText : detail.resultPreviewText}
          </pre>
          {detail.isResultLarge && !showFullResult && (
            <button
              type="button"
              onClick={() => setShowFullResult(true)}
              className="w-full py-1.5 rounded-lg border border-[#ECECEE] bg-white hover:bg-[#F8F9FA] text-[11px] text-zinc-600 hover:text-zinc-900 cursor-pointer"
            >
              展开全部返回文本（共 {formatByteSize(detail.resultBytes)}）
            </button>
          )}
        </div>
      )}

      {/* G. 嵌套子调用瀑布表（nestedCalls） */}
      {detail.nestedCalls && detail.nestedCalls.calls.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-semibold text-zinc-800 inline-flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-600" />
              内部嵌套子调用瀑布（{detail.nestedCalls.calls.length} 步）
            </span>
            {!detail.nestedCalls.complete && (
              <span className="text-[10.5px] text-amber-700">超限已截断，仅展示前段</span>
            )}
          </div>

          <div className="rounded-xl border border-[#ECECEE] bg-white divide-y divide-[#ECECEE] overflow-hidden">
            {detail.nestedCalls.calls.map((sub, idx) => {
              const pct =
                typeof sub.durationMs === 'number'
                  ? Math.max(4, Math.round((sub.durationMs / maxNestedDur) * 100))
                  : 0;
              return (
                <div key={sub.id} className="px-3 py-2 space-y-1 text-[11.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-mono text-[10px] text-zinc-400 w-4 shrink-0">
                        {idx + 1}.
                      </span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          sub.status === 'error'
                            ? 'bg-rose-500'
                            : sub.status === 'unfinished'
                              ? 'bg-amber-400'
                              : 'bg-emerald-500'
                        }`}
                      />
                      <span className="font-medium text-zinc-800 truncate">{sub.humanTitle}</span>
                    </div>
                    <span className="font-mono text-[10.5px] text-zinc-500 shrink-0 tabular-nums">
                      {typeof sub.durationMs === 'number'
                        ? formatTraceDuration(sub.durationMs)
                        : sub.status}
                    </span>
                  </div>
                  <div className="pl-5 flex items-center gap-2">
                    <span className="font-mono text-[10px] text-zinc-400 truncate max-w-[55%]">
                      {sub.name}
                    </span>
                    {pct > 0 && (
                      <div className="flex-1 h-1 rounded-full bg-zinc-100 overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className={`h-full rounded-full ${
                            sub.status === 'error' ? 'bg-rose-400' : 'bg-cyan-400'
                          }`}
                        />
                      </div>
                    )}
                  </div>
                  {sub.error && (
                    <div className="ml-5 px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-mono text-[10.5px] break-all">
                      {sub.error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {detail.nestedUsage && (
            <UsageBillCard title="嵌套子调用额外 Token 开销" usage={detail.nestedUsage} />
          )}
        </div>
      )}
    </div>
  );
};

/** 5. AI 回复与单次透明账单视图 */
const AssistantPlainView: React.FC<{ detail: TraceAssistantPlainDetail }> = ({ detail }) => {
  const modelDiverged =
    Boolean(detail.responseModel) &&
    Boolean(detail.model) &&
    detail.responseModel !== detail.model;
  const isErrStop = detail.stopReason === 'error' || Boolean(detail.errorMessage);

  return (
    <div className="space-y-4">
      {/* 物理响应模型核验 + 停止原因 */}
      <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/75 p-3 space-y-2 text-[11.5px]">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-zinc-500">请求模型</span>
          <span className="font-mono text-zinc-900 font-medium">
            {detail.model || '未知'}
            {detail.provider ? (
              <span className="text-zinc-400 font-normal ml-1">({detail.provider})</span>
            ) : null}
          </span>
        </div>

        {modelDiverged && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200/80 text-amber-900">
            <span>实际物理响应模型</span>
            <span className="font-mono font-semibold">{detail.responseModel}</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-zinc-500">停止原因</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
              isErrStop
                ? 'bg-rose-50 text-rose-700'
                : detail.stopReason === 'length' || detail.stopReason === 'aborted'
                  ? 'bg-amber-50 text-amber-800'
                  : 'bg-emerald-50 text-emerald-700'
            }`}
          >
            {detail.stopReasonLabel}
            {detail.rawStopReason && detail.rawStopReason !== detail.stopReason
              ? ` (${detail.rawStopReason})`
              : ''}
          </span>
        </div>

        {(detail.thinkingLevel || detail.api) && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <span>
              协议：{detail.api || '—'}
            </span>
            <span>
              思考档位：{detail.thinkingLevel || 'off'}
              {detail.providerThinkingLevel ? ` → ${detail.providerThinkingLevel}` : ''}
            </span>
          </div>
        )}
      </div>

      {/* 报错与诊断信息 */}
      {detail.errorMessage && (
        <div className="rounded-xl border border-rose-200/80 bg-rose-50/70 p-3 flex items-start gap-2 text-[12px] text-rose-900">
          <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
          <div className="whitespace-pre-wrap break-words">{detail.errorMessage}</div>
        </div>
      )}

      {detail.diagnostics && detail.diagnostics.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold text-zinc-800">运行时诊断信息</div>
          <div className="space-y-1">
            {detail.diagnostics.map((d, i) => (
              <div
                key={i}
                className="px-3 py-2 rounded-lg border border-amber-200/70 bg-amber-50/40 text-[11.5px] text-amber-950"
              >
                {d.code && <span className="font-mono font-semibold mr-1.5">[{d.code}]</span>}
                <span>{d.message || JSON.stringify(d)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 单次调用透明账单 */}
      {detail.usage && (
        <UsageBillCard
          usage={detail.usage}
          cacheHitRate={detail.cacheHitRate}
          reasoningPercentOfOutput={detail.reasoningPercentOfOutput}
          tokensPerSecond={detail.tokensPerSecond}
          ttftMs={detail.ttftMs}
          durationMs={detail.durationMs}
          isDurationEstimated={detail.isDurationEstimated}
        />
      )}

      {/* 回复正文预览 */}
      {detail.text && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-semibold text-zinc-800">回复正文预览</div>
          <div className="rounded-xl border border-[#ECECEE] bg-white p-3.5 text-[12.5px] leading-relaxed text-zinc-800 whitespace-pre-wrap break-words max-h-96 overflow-y-auto select-text">
            {detail.text}
          </div>
        </div>
      )}
    </div>
  );
};

/** 6. 压缩 / 分支摘要视图 */
const SummaryPlainView: React.FC<{
  detail: TraceSummaryPlainDetail;
  onPreviewFile?: (filePath: string) => void;
}> = ({ detail, onPreviewFile }) => {
  const afterRatio =
    detail.tokensBefore && detail.estimatedTokensAfter
      ? Math.min(100, Math.max(4, Math.round((detail.estimatedTokensAfter / detail.tokensBefore) * 100)))
      : null;

  return (
    <div className="space-y-4">
      {/* 瘦身前后对比进度条 */}
      {detail.summaryType === 'compaction' && typeof detail.tokensBefore === 'number' && (
        <div className="rounded-xl border border-amber-200/80 bg-amber-50/45 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-amber-950">
              <Archive className="w-3.5 h-3.5 text-amber-600" />
              上下文瘦身效果
            </span>
            {typeof detail.savedPercent === 'number' && (
              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-medium text-[11px]">
                省出 {detail.savedPercent}% 空间
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 font-mono text-[12px] text-amber-950">
            <span>{formatTokenCount(detail.tokensBefore)} tokens</span>
            <ArrowRight className="w-3.5 h-3.5 text-amber-500" />
            <span>
              {detail.estimatedTokensAfter
                ? `~${formatTokenCount(detail.estimatedTokensAfter)} tokens`
                : '压缩完成'}
            </span>
          </div>

          {afterRatio !== null && (
            <div className="h-2 w-full rounded-full bg-amber-200/60 overflow-hidden">
              <div
                style={{ width: `${afterRatio}%` }}
                className="h-full rounded-full bg-amber-500 transition-all"
              />
            </div>
          )}

          {detail.firstKeptEntryId && (
            <div className="text-[10.5px] text-amber-800/80 font-mono">
              保留起点 Entry：{detail.firstKeptEntryId}
            </div>
          )}
        </div>
      )}

      {detail.summaryType === 'branch_summary' && (
        <div className="rounded-xl border border-teal-200/80 bg-teal-50/50 p-3 flex items-center justify-between gap-2 text-[11.5px] text-teal-900">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <GitBranch className="w-3.5 h-3.5 text-teal-600" />
            跨分支探索结论继承摘要
          </span>
          {detail.fromId && <span className="font-mono text-[10.5px]">来源：{detail.fromId}</span>}
        </div>
      )}

      {/* 摘要全文 */}
      <div className="space-y-1.5">
        <div className="text-[11.5px] font-semibold text-zinc-800">摘要全文</div>
        <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/75 p-3.5 text-[12.5px] leading-relaxed text-zinc-800 whitespace-pre-wrap break-words max-h-80 overflow-y-auto select-text">
          {detail.summaryText || '（无摘要文本）'}
        </div>
      </div>

      {/* 涉及文件胶囊 */}
      {(detail.modifiedFiles.length > 0 || detail.readFiles.length > 0) && (
        <div className="space-y-2">
          <div className="text-[11.5px] font-semibold text-zinc-800">摘要追踪到的文件</div>
          <div className="flex flex-wrap gap-1.5">
            {detail.modifiedFiles.map((fp) => (
              <button
                key={`sm-mod-${fp}`}
                type="button"
                data-file-path={fp}
                onClick={() => onPreviewFile?.(fp)}
                title={`点击右侧预览\n${fp}`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50/80 border border-amber-200/80 text-[11px] font-mono text-zinc-800 hover:border-amber-300 cursor-pointer"
              >
                <span className="truncate max-w-[180px]">{shortPathBase(fp)}</span>
                <span className="text-[9.5px] font-sans text-amber-700">改</span>
              </button>
            ))}
            {detail.readFiles.map((fp) => (
              <button
                key={`sm-read-${fp}`}
                type="button"
                data-file-path={fp}
                onClick={() => onPreviewFile?.(fp)}
                title={`点击右侧预览\n${fp}`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-[#ECECEE] text-[11px] font-mono text-zinc-600 hover:border-zinc-300 cursor-pointer"
              >
                <span className="truncate max-w-[180px]">{shortPathBase(fp)}</span>
                <span className="text-[9.5px] font-sans text-zinc-400">读</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {detail.usage && <UsageBillCard title="生成本次摘要的 Token 开销" usage={detail.usage} />}
    </div>
  );
};

/** 7. 状态变更 / Usage / CustomMessage / ContextEdit / 重试 / 扩展异常视图 */
const EventPlainView: React.FC<{
  detail: TraceEventPlainDetail;
  onSelectNode?: (nodeId: string) => void;
  onZoomImage: (img: TraceImageDescriptor) => void;
}> = ({ detail, onSelectNode, onZoomImage }) => (
  <div className="space-y-4">
    {/* 三行大白话核心解读卡 */}
    <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/80 divide-y divide-[#ECECEE] overflow-hidden">
      <div className="p-3 space-y-0.5">
        <div className="text-[10.5px] font-medium text-zinc-400">1. 为什么触发</div>
        <p className="text-[12.5px] text-zinc-800 leading-relaxed">{detail.triggerReason}</p>
      </div>
      <div className="p-3 space-y-0.5">
        <div className="text-[10.5px] font-medium text-zinc-400">2. 对 AI 记忆（上下文）的影响</div>
        <p className="text-[12.5px] text-zinc-800 leading-relaxed">{detail.contextImpact}</p>
      </div>
      <div className="p-3 space-y-0.5">
        <div className="text-[10.5px] font-medium text-zinc-400">3. 耗时 / Token 开销</div>
        <p className="text-[12.5px] text-zinc-800 leading-relaxed">{detail.tokenImpact}</p>
      </div>
    </div>

    {/* 变更前后对比 */}
    {(detail.beforeValue || detail.afterValue) && (
      <div className="rounded-xl border border-[#ECECEE] bg-white p-3 flex items-center gap-2 flex-wrap text-[12px]">
        <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-600 font-mono text-[11px]">
          {detail.beforeValue || '原值'}
        </span>
        <ArrowRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
        <span className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-800 font-mono text-[11px] font-medium">
          {detail.afterValue || '新值'}
        </span>
      </div>
    )}

    {/* 关联目标节点跳转 */}
    {detail.targetNodeId && onSelectNode && (
      <button
        type="button"
        onClick={() => onSelectNode(detail.targetNodeId!)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#ECECEE] bg-white hover:bg-[#F8F9FA] text-[11.5px] text-zinc-700 hover:text-zinc-950 cursor-pointer"
      >
        <ArrowRight className="w-3.5 h-3.5 text-zinc-400" />
        <span>查看受影响的目标节点</span>
      </button>
    )}

    {/* 附加文本或图片 */}
    {detail.contentText && (
      <div className="space-y-1.5">
        <div className="text-[11.5px] font-semibold text-zinc-800">详细内容</div>
        <div className="rounded-xl border border-[#ECECEE] bg-white p-3 text-[12px] leading-relaxed text-zinc-700 whitespace-pre-wrap break-words max-h-72 overflow-y-auto select-text">
          {detail.contentText}
        </div>
      </div>
    )}

    {detail.inlineImages && detail.inlineImages.length > 0 && (
      <ImageGallerySection title="附带图片" images={detail.inlineImages} onZoom={onZoomImage} />
    )}

    {detail.usage && <UsageBillCard title="关联 Token 计费明细" usage={detail.usage} />}

    {detail.metaPairs.length > 0 && (
      <div className="rounded-xl border border-[#ECECEE] bg-white divide-y divide-[#ECECEE] overflow-hidden">
        {detail.metaPairs.map((pair, idx) => (
          <div key={idx} className="px-3 py-1.5 flex items-start justify-between gap-3 text-[11.5px]">
            <span className="text-zinc-400 shrink-0">{pair.label}</span>
            <span className="font-mono text-zinc-700 text-right break-all">{pair.value}</span>
          </div>
        ))}
      </div>
    )}
  </div>
);

// ============================================================
// 主组件：TraceInspectorPanel
// ============================================================

export const TraceInspectorPanel: React.FC<TraceInspectorPanelProps> = ({
  node,
  loadout,
  isLoadoutSelected = false,
  activeTab,
  onTabChange,
  onSelectNode,
  onJumpToChat,
  onPreviewFile,
  onOpenExtensionsSettings,
}) => {
  const [copiedHeader, setCopiedHeader] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);
  const [jsonSearch, setJsonSearch] = useState('');
  const [expandedJsonPaths, setExpandedJsonPaths] = useState<Set<string>>(() => new Set());
  const [lightboxImage, setLightboxImage] = useState<TraceImageDescriptor | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);

  // 空会话选中第 0 行「开局装配」时，构造轻量合成节点以统一支持「白话详情 | 原始 JSON」双页签
  const effectiveNode: TraceNodeRecord | null = useMemo(() => {
    if (node) return node;
    if (!isLoadoutSelected || !loadout) return null;
    return {
      id: '__loadout__',
      kind: 'system',
      category: 'system',
      title: '开局装配与环境快照',
      subtitle: loadout.identity.cwd || undefined,
      badge: '开局装配',
      status: 'info',
      compactionRegion: 'active',
      plainDetail: {
        kind: 'system',
        isInitial: true,
        fromCompactionCheckpoint: false,
        summary: '首条消息发送后将自动记录完整分段系统提示词与工具声明。',
        sections: loadout.sections,
        sectionDiffs: [],
        toolsAdded: loadout.activeTools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
        toolsRemoved: [],
      },
      rawJsonPayload: loadout,
    };
  }, [node, isLoadoutSelected, loadout]);

  // 切换选中节点时重置 JSON 局部展开、搜索态与详情滚动位置，防串状态
  useEffect(() => {
    setExpandedJsonPaths(new Set());
    setJsonSearch('');
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [effectiveNode?.id]);

  // 图片灯箱打开时按 Esc 优先关闭灯箱，避免误退出全景
  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLightboxImage(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage]);

  // JSON 安全脱敏预览（自动折叠 Base64 大图与 >16KB 大文本，0 卡顿）
  const sanitizedJson = useMemo(() => {
    if (!effectiveNode || activeTab !== 'json') return null;
    return sanitizeLargeJsonForPreview(effectiveNode.rawJsonPayload, {
      expandedPaths: expandedJsonPaths,
    });
  }, [effectiveNode, activeTab, expandedJsonPaths]);

  const jsonMatchCount = useMemo(
    () => (sanitizedJson ? countOccurrences(sanitizedJson.jsonText, jsonSearch) : 0),
    [sanitizedJson, jsonSearch]
  );

  const toggleJsonFieldExpand = (path: string) => {
    setExpandedJsonPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  /** 一键复制当前页签对应的核心内容 */
  const handleCopyCurrent = async () => {
    if (!effectiveNode) return;
    let payloadText = '';
    if (activeTab === 'json') {
      try {
        payloadText = JSON.stringify(effectiveNode.rawJsonPayload, null, 2);
      } catch {
        payloadText = String(effectiveNode.rawJsonPayload);
      }
    } else {
      const d = effectiveNode.plainDetail;
      if (d.kind === 'thinking') payloadText = d.thinkingText;
      else if (d.kind === 'user') payloadText = d.text;
      else if (d.kind === 'assistant') payloadText = d.text;
      else if (d.kind === 'summary') payloadText = d.summaryText;
      else if (d.kind === 'tool') {
        payloadText = d.resultText || d.bashCommand || JSON.stringify(d.args, null, 2);
      } else if (d.kind === 'system') {
        payloadText =
          d.forcedPromptContent ||
          d.sections.map((s) => `## ${s.title} (${s.key})\n${s.cleanContent}`).join('\n\n') ||
          JSON.stringify(loadout, null, 2);
      } else {
        payloadText = `${d.triggerReason}\n${d.contextImpact}\n${d.tokenImpact}`;
      }
    }

    const ok = await copyPlainText(payloadText);
    if (ok) {
      setCopiedHeader(true);
      window.setTimeout(() => setCopiedHeader(false), 1600);
    }
  };

  const handleCopyFullRawJson = async () => {
    if (!effectiveNode) return;
    let full = '';
    try {
      full = JSON.stringify(effectiveNode.rawJsonPayload, null, 2);
    } catch {
      full = String(effectiveNode.rawJsonPayload);
    }
    const ok = await copyPlainText(full);
    if (ok) {
      setCopiedJson(true);
      window.setTimeout(() => setCopiedJson(false), 1600);
    }
  };

  if (!effectiveNode) {
    return (
      <aside className="h-full bg-white flex flex-col items-center justify-center p-8 text-center select-none">
        <div className="w-9 h-9 rounded-full bg-[#FAFAFB] border border-[#ECECEE] flex items-center justify-center text-zinc-400 mb-2.5">
          <Code2 className="w-4 h-4" />
        </div>
        <p className="text-[13px] font-medium text-zinc-700">选择左侧任意步骤查看详情</p>
        <p className="mt-1 text-[12px] text-zinc-400 max-w-[260px] leading-relaxed">
          支持白话解读、代码 Diff、内联截图、Token 账单与完整原始 JSON。
        </p>
      </aside>
    );
  }

  return (
    <aside className="@container h-full bg-white flex flex-col min-w-0 overflow-hidden">
      {/* ==================== 1. 扁平固定顶栏 + 下划线双页签 ==================== */}
      <div className="px-4 pt-2.5 border-b border-[#ECECEE] bg-white shrink-0">
        {/* 第一行：类型标 + 标题 + 轻巧幽灵动作 */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`px-1.5 py-[1px] rounded text-[10.5px] font-medium shrink-0 ${getTraceCategoryBadgeClass(
                  effectiveNode.category,
                  effectiveNode.status
                )}`}
              >
                {effectiveNode.badge}
              </span>
              <h3
                className="text-[13px] font-semibold text-zinc-900 truncate"
                title={effectiveNode.title}
              >
                {effectiveNode.title}
              </h3>
            </div>
            {(effectiveNode.subtitle || effectiveNode.timestamp || effectiveNode.turnNo) && (
              <div className="flex items-center gap-2 text-[11px] text-zinc-400 min-w-0">
                {typeof effectiveNode.turnNo === 'number' && (
                  <span className="shrink-0">第 {effectiveNode.turnNo} 轮</span>
                )}
                {effectiveNode.timestamp && (
                  <span className="font-mono shrink-0">
                    {formatTraceClock(effectiveNode.timestamp)}
                  </span>
                )}
                {effectiveNode.subtitle && (
                  <span className="truncate font-mono text-[10.5px]" title={effectiveNode.subtitle}>
                    {effectiveNode.subtitle}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {effectiveNode.jumpAnchor && onJumpToChat && (
              <button
                type="button"
                onClick={() => onJumpToChat(effectiveNode.jumpAnchor!)}
                className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-[#F4F4F5] transition-colors cursor-pointer"
                title="切回对话并滚动高亮此节点所在位置"
              >
                <MessageSquare className="w-3 h-3" />
                <span className="hidden @[410px]:inline">定位到对话</span>
              </button>
            )}
            {effectiveNode.filePath && onPreviewFile && (
              <button
                type="button"
                data-file-path={effectiveNode.filePath}
                onClick={() => onPreviewFile(effectiveNode.filePath!)}
                className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-[#F4F4F5] transition-colors cursor-pointer"
                title={`在右侧预览 ${effectiveNode.filePath}`}
              >
                <Eye className="w-3 h-3" />
                <span className="hidden @[410px]:inline">预览文件</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCopyCurrent()}
              className="inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] text-zinc-500 hover:text-zinc-900 hover:bg-[#F4F4F5] transition-colors cursor-pointer"
              title={activeTab === 'json' ? '复制完整原始 JSON' : '复制本节点主要内容'}
            >
              {copiedHeader ? (
                <>
                  <Check className="w-3 h-3 text-emerald-600" />
                  <span className="text-emerald-700">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* 可选上下文状态微提示（纯文字轻标，无厚重胶囊） */}
        {(effectiveNode.compactionRegion === 'archived_before_compaction' ||
          effectiveNode.label ||
          effectiveNode.contextEdit ||
          effectiveNode.branchFork) && (
          <div className="mt-1.5 flex items-center gap-2.5 flex-wrap text-[10.5px]">
            {effectiveNode.compactionRegion === 'archived_before_compaction' && (
              <span className="inline-flex items-center gap-1 text-amber-700">
                <Archive className="w-3 h-3" />
                压缩前归档
              </span>
            )}
            {effectiveNode.label && (
              <span className="inline-flex items-center gap-1 text-amber-700">
                <Bookmark className="w-3 h-3" />
                {effectiveNode.label}
              </span>
            )}
            {effectiveNode.contextEdit && (
              <button
                type="button"
                onClick={() =>
                  effectiveNode.contextEdit?.editNodeId &&
                  onSelectNode?.(effectiveNode.contextEdit.editNodeId)
                }
                className="inline-flex items-center gap-1 text-zinc-500 hover:text-zinc-900 cursor-pointer"
              >
                <Scissors className="w-3 h-3" />
                {effectiveNode.contextEdit.mode === 'omitted' ? '已从上下文剔除' : '上下文已替换'}
              </button>
            )}
            {effectiveNode.branchFork && (
              <span className="inline-flex items-center gap-1 text-teal-700">
                <GitBranch className="w-3 h-3" />
                含 {effectiveNode.branchFork.branchCount} 条分支
              </span>
            )}
          </div>
        )}

        {/* 第二行：极简下划线双页签（零盒装套娃） */}
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-4 text-[12px]">
            <button
              type="button"
              onClick={() => onTabChange('plain')}
              className={`pb-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'plain'
                  ? 'border-zinc-900 text-zinc-900 font-medium'
                  : 'border-transparent text-zinc-400 hover:text-zinc-700'
              }`}
            >
              白话详情
            </button>
            <button
              type="button"
              onClick={() => onTabChange('json')}
              className={`pb-2 border-b-2 transition-colors cursor-pointer ${
                activeTab === 'json'
                  ? 'border-zinc-900 text-zinc-900 font-medium'
                  : 'border-transparent text-zinc-400 hover:text-zinc-700'
              }`}
            >
              原始数据 (JSON)
            </button>
          </div>

          {effectiveNode.entryId && (
            <span className="pb-2 text-[10.5px] font-mono text-zinc-400 truncate">
              id: {effectiveNode.entryId}
            </span>
          )}
        </div>
      </div>

      {/* ==================== 2. 主体内容滚动区 ==================== */}
      <div ref={bodyScrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5">
        {activeTab === 'plain' ? (
          <>
            {effectiveNode.plainDetail.kind === 'system' && (
              <SystemPlainView
                detail={effectiveNode.plainDetail}
                loadout={loadout}
                onSelectNode={onSelectNode}
                onPreviewFile={onPreviewFile}
                onOpenExtensionsSettings={onOpenExtensionsSettings}
              />
            )}
            {effectiveNode.plainDetail.kind === 'user' && (
              <UserPlainView
                detail={effectiveNode.plainDetail}
                onPreviewFile={onPreviewFile}
                onZoomImage={setLightboxImage}
              />
            )}
            {effectiveNode.plainDetail.kind === 'thinking' && (
              <ThinkingPlainView detail={effectiveNode.plainDetail} />
            )}
            {effectiveNode.plainDetail.kind === 'tool' && (
              <ToolPlainView
                detail={effectiveNode.plainDetail}
                onPreviewFile={onPreviewFile}
                onZoomImage={setLightboxImage}
              />
            )}
            {effectiveNode.plainDetail.kind === 'assistant' && (
              <AssistantPlainView detail={effectiveNode.plainDetail} />
            )}
            {effectiveNode.plainDetail.kind === 'summary' && (
              <SummaryPlainView detail={effectiveNode.plainDetail} onPreviewFile={onPreviewFile} />
            )}
            {effectiveNode.plainDetail.kind === 'event' && (
              <EventPlainView
                detail={effectiveNode.plainDetail}
                onSelectNode={onSelectNode}
                onZoomImage={setLightboxImage}
              />
            )}
          </>
        ) : (
          /* Tab 2：100% 原始数据 (JSON) — 带搜索高亮与大字段按需折叠保护 */
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[160px]">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={jsonSearch}
                  onChange={(e) => setJsonSearch(e.target.value)}
                  placeholder="搜索 JSON 键名或值…"
                  className="w-full h-7 pl-7 pr-16 rounded-lg bg-[#F8F9FA] border border-[#ECECEE] focus:border-zinc-400 focus:bg-white outline-none text-[11.5px] font-mono text-zinc-800"
                />
                {jsonSearch && (
                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                    <span className="text-[10px] font-mono text-zinc-500">
                      {jsonMatchCount} 处
                    </span>
                    <button
                      type="button"
                      onClick={() => setJsonSearch('')}
                      className="p-0.5 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {sanitizedJson && (
                  <span className="text-[10.5px] font-mono text-zinc-400">
                    原始 {formatByteSize(sanitizedJson.approxRawBytes)}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyFullRawJson()}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg border border-[#ECECEE] bg-white hover:bg-[#F8F9FA] text-[11px] text-zinc-700 hover:text-zinc-950 cursor-pointer"
                  title="复制未经裁剪的完整原始 JSON"
                >
                  {copiedJson ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      <span className="text-emerald-700">已复制完整 JSON</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>复制完整 JSON</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* 被自动折叠的大字段按需展开控制条 */}
            {sanitizedJson &&
              (sanitizedJson.collapsedFields.length > 0 || expandedJsonPaths.size > 0) && (
                <div className="rounded-xl border border-amber-200/70 bg-amber-50/40 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-amber-900 font-medium">
                    <span>大字段性能保护（点击可按需展开/折叠原始字段）</span>
                    {expandedJsonPaths.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setExpandedJsonPaths(new Set())}
                        className="text-[10.5px] underline hover:text-amber-950 cursor-pointer"
                      >
                        全部重新折叠 ({expandedJsonPaths.size})
                      </button>
                    )}
                  </div>
                  <div className="space-y-1">
                    {sanitizedJson.collapsedFields.map((field) => (
                      <div
                        key={field.path}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white/85 border border-amber-200/50 text-[11px]"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-mono text-zinc-700 mr-1.5">{field.path}</span>
                          <span className="text-zinc-400">
                            {field.kind === 'base64_image'
                              ? `Base64 图片 (${field.mimeType || 'image/*'}, ~${formatByteSize(
                                  field.byteLength
                                )})`
                              : `长文本 (~${formatByteSize(field.byteLength)}${
                                  field.lineCount ? `, ${field.lineCount} 行` : ''
                                })`}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleJsonFieldExpand(field.path)}
                          className="px-2 py-0.5 rounded bg-amber-100/80 hover:bg-amber-200/70 text-amber-950 text-[10.5px] font-medium shrink-0 cursor-pointer"
                        >
                          展开原值
                        </button>
                      </div>
                    ))}
                    {Array.from(expandedJsonPaths).map((expPath) => (
                      <div
                        key={`exp-${expPath}`}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white/70 border border-emerald-200/60 text-[11px]"
                      >
                        <span className="font-mono text-emerald-800 truncate">
                          已展开：{expPath}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleJsonFieldExpand(expPath)}
                          className="px-2 py-0.5 rounded bg-zinc-100 hover:bg-zinc-200 text-zinc-700 text-[10.5px] shrink-0 cursor-pointer"
                        >
                          重新折叠
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            {/* 格式化原生 JSON 代码块 */}
            <pre className="p-3.5 rounded-xl border border-[#ECECEE] bg-[#F8F9FA] font-mono text-[11.5px] leading-5 text-zinc-800 overflow-x-auto whitespace-pre-wrap break-all select-text">
              {sanitizedJson ? renderHighlightedText(sanitizedJson.jsonText, jsonSearch) : ''}
            </pre>
          </div>
        )}
      </div>

      {/* ==================== 3. 图片点击放大灯箱 ==================== */}
      {lightboxImage && (
        <div
          data-trace-lightbox="true"
          className="fixed inset-0 z-[95] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-6"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-w-[90vw] max-h-[88vh] rounded-2xl bg-white border border-[#ECECEE] shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-[#ECECEE] flex items-center justify-between gap-4 text-[12px] text-zinc-600">
              <span className="font-mono">
                {lightboxImage.mimeType} · {formatByteSize(lightboxImage.approxBytes)}
              </span>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 cursor-pointer"
                title="关闭预览"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-[#F8F9FA] overflow-auto flex items-center justify-center">
              <img
                src={`data:${lightboxImage.mimeType};base64,${lightboxImage.data}`}
                alt="高清预览"
                className="max-w-full max-h-[76vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
