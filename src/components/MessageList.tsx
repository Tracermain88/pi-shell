/**
 * ============================================================
 * 【模块说明】Antigravity 2.0 风格流式对话阅读流（src/components/MessageList.tsx）
 * 【设计规范】
 *   1. 视觉轴线：采用 max-w-[740px] mx-auto 与沉底 Composer 严格左右对齐，呼吸感充裕。
 *   2. 用户消息：靠右圆润浅灰无框气泡（bg-[#F4F4F5] rounded-2xl rounded-tr-md），
 *      鼠标悬停时左侧轻巧浮现“分叉”微图标；自动还原附件文件胶囊与多模态附图。
 *   3. AI 回复：去除突兀的黑底 π 方块头像，直接左对齐流式正文（14px leading-7 text-zinc-800），
 *      仅在顶部以极淡 11px 小字标注模型名。
 *   4. Thinking 思考过程：默认极简单行折叠（▸ 思考过程 · 摘要），展开后置于可控高度的独立滚动框内
 *      （默认 max-h-[260px]，支持切至 460px 放大阅读、复制与 overscroll-contain 独立滚动），彻底避免海量思考内容挤飞历史对话。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitFork,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import type {
  GitCheckpointRecord,
  LiveToolExecution,
  LiveUserBashState,
  PiAgentMessage,
  PiForkMessageItem,
  PiTextContent,
  PiThinkingContent,
  PiToolCallContent,
  ThinkingDisplayMode,
} from '../types/pi';
import { ToolCallCard } from './ToolCallCard';
import { FileCard } from './FileCard';
import { describeToolStep } from './TaskStepsTracker';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface MessageListProps {
  messages: PiAgentMessage[];
  /** 当前正在流式生成中的助手消息快照（空闲时为 null） */
  streamingMessage: PiAgentMessage | null;
  /** 当前会话是否处于流式运行态（含首字到达前的思考/连接等待期） */
  isStreaming?: boolean;
  /** 当前激活模型展示名称（用于在首字到达前即时呈现思考等待态） */
  activeModelLabel?: string;
  /** 正在执行或刚结束的工具实时追踪表（按 toolCallId 索引） */
  liveTools: Record<string, LiveToolExecution>;
  /** 当前正在运行的 `!` / `!!` 原生快捷终端命令实时输出 */
  liveUserBash?: LiveUserBashState | null;
  /** 可用于 Fork 的历史用户消息映射 */
  forkableMessages: PiForkMessageItem[];
  /** 当前会话记录的轮次 Git 代码检查点 */
  checkpoints?: GitCheckpointRecord[];
  /** 从指定历史节点执行原生 fork 分叉 */
  onForkEntry: (entryId: string) => void;
  /** 将代码工作区回滚到检查点并分叉对话 */
  onRewindToCheckpoint?: (opts: {
    entryId: string;
    treeHash: string;
    promptPreview: string;
  }) => void;
  /** 中央对话阅读区最大宽度（像素，支持左右拖拽同步调宽） */
  chatMaxWidth?: number;
  /** 来自执行轨迹面板或全景复盘的定位跳转请求（滚动并短暂高亮目标消息、工具卡或压缩摘要卡） */
  jumpTarget?: {
    messageIndex?: number;
    toolCallId?: string;
    entryId?: string;
    compactedIntoEntryId?: string;
    compactionMessageIndex?: number;
    nonce: number;
  } | null;
  /** 在右侧内置浏览器中打开网页链接 */
  onOpenInBuiltInBrowser?: (url: string) => void;
  /** 在系统外部浏览器中打开网页链接 */
  onOpenExternalUrl?: (url: string) => void;
  /** 在右侧文件预览面板中预览本地文件 */
  onPreviewFile?: (filePath: string) => void;
  /** 思考与步骤展示偏好（简洁折叠 / 过程展开答完收起 / 保持展开） */
  thinkingDisplayMode?: ThinkingDisplayMode;
}

/** 拆分我们发送给 Pi 的原生附件路径提示头，以便在气泡内优雅渲染文件胶囊 */
function parseAttachedFilesHeader(rawText: string): {
  attachedPaths: string[];
  bodyText: string;
} {
  const prefix = 'Attached files in workspace (read as needed):\n';
  if (!rawText.startsWith(prefix)) {
    return { attachedPaths: [], bodyText: rawText };
  }
  const rest = rawText.slice(prefix.length);
  const splitIdx = rest.indexOf('\n\n');
  if (splitIdx < 0) {
    return { attachedPaths: [], bodyText: rawText };
  }
  const headerBlock = rest.slice(0, splitIdx);
  const lines = headerBlock
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2).trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { attachedPaths: [], bodyText: rawText };
  }
  return {
    attachedPaths: lines,
    bodyText: rest.slice(splitIdx + 2),
  };
}

/** 严格白名单：判断行内反引号文本是否为真实本地文件路径（避免把 console.log / process.env 等代码标识符误判为文件） */
/** 辅助：从消息列表中提取用户轮次序数，供分叉与代码检查点精准匹配 */
function computeUserTurnOrdinals(items: Array<{ msg: PiAgentMessage }>): Map<number, number> {
  const map = new Map<number, number>();
  let ord = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].msg.role === 'user') {
      map.set(i, ord);
      ord++;
    }
  }
  return map;
}

/**
 * 从一条 AI 回复中收集去重后的【真正交付/改动】本地文件卡片：
 * - 仅收集本轮 `write`（已写入）/ `edit`（已修改）工具实际产出的本地文件，以及正文明确给出的 `[名称](file:///...)` 交付链接；
 * - 绝不再从普通反引号正文（如 `.docx` 内部结构 `word/document.xml`、`styles.xml`、`fontTable.xml`）盲目抓取虚构文件卡片，
 *   也绝不为仅 `read` 过的只读查看文件在回复底部重复铺大卡片，保持回答视觉克制干净。
 */
function collectAssistantFileCards(
  blocks: Array<PiTextContent | PiThinkingContent | PiToolCallContent | { type: string }>
): Array<{ filePath: string; label?: string; badge?: string }> {
  const map = new Map<string, { filePath: string; label?: string; badge?: string }>();

  const register = (rawPath: string, label?: string, badge?: string) => {
    const clean = rawPath.trim();
    if (!clean) return;
    // 以去锚点路径去重，优先保留“已写入 / 已修改”状态
    const key = clean
      .replace(/#.*$/, '')
      .replace(/^file:\/\/\/?/i, '')
      .replace(/\\/g, '/')
      .toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { filePath: clean, label, badge });
    } else if (badge === '已写入' || (badge === '已修改' && prev.badge !== '已写入')) {
      map.set(key, { filePath: clean, label: label || prev.label, badge });
    }
  };

  for (const blk of blocks) {
    if (blk.type === 'toolCall') {
      const tc = blk as PiToolCallContent;
      if (tc.name === 'write' || tc.name === 'edit') {
        const args = tc.arguments || {};
        const p =
          (typeof args.path === 'string' && args.path) ||
          (typeof args.file_path === 'string' && args.file_path) ||
          (typeof args.file === 'string' && args.file) ||
          '';
        if (p) {
          const badge = tc.name === 'write' ? '已写入' : '已修改';
          register(p, undefined, badge);
        }
      }
    } else if (blk.type === 'text') {
      const text = (blk as PiTextContent).text || '';
      const fileLinkRe = /\[([^\]\n]+)\]\((file:\/\/[^)\s]+)\)/gi;
      let m: RegExpExecArray | null;
      while ((m = fileLinkRe.exec(text)) !== null) {
        register(m[2], m[1], '文件');
      }
    }
  }

  return Array.from(map.values()).slice(0, 8);
}

/**
 * 从流式或完整思考文本中提炼一句干净可读的“实时思考摘要（Thinking Summary）”
 * - 优先取最新的 Markdown 加粗小标题（如 **正在检查多工作区配置**）或标题行
 * - 否则取最后一条有实质意义的短句并裁剪到 38 字以内
 */
function extractThinkingSummary(thinking: string): string {
  const cleaned = (thinking || '').trim();
  if (!cleaned) return '';

  // 1. 优先提取思考流中最新的 **小标题**
  const boldMatches = Array.from(cleaned.matchAll(/\*\*([^*\n]{2,48})\*\*/g));
  if (boldMatches.length > 0) {
    const latest = boldMatches[boldMatches.length - 1][1].trim();
    if (latest) return latest.length > 38 ? `${latest.slice(0, 38)}…` : latest;
  }

  // 2. 回退提取最新一行非空思考句
  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim())
    .filter((l) => l.length >= 2);
  if (lines.length === 0) return '';

  const candidate = lines[lines.length - 1];
  return candidate.length > 38 ? `${candidate.slice(0, 38)}…` : candidate;
}

/** 将长思考字数格式化为紧凑提示（如 2.4k 字） */
function formatThinkingLength(len: number): string {
  if (len < 500) return '';
  if (len >= 1000) {
    return `${(len / 1000).toFixed(1)}k 字`;
  }
  return `${len} 字`;
}

/**
 * Antigravity 同款极简 Thinking 思考过程折叠块：
 * - 折叠态：单行展示「▸ 思考过程 · 实时摘要」及长思考字数提示；
 * - 展开态：置于可控高度的独立滚动容器内（默认 260px，可切至 460px），
 *   带 overscroll-contain 防滚动穿透，流式生成时仅当处于底部附近才自动跟随，绝不把历史聊天挤飞。
 */
const ThinkingBlock: React.FC<{
  thinking: string;
  isStreaming?: boolean;
  displayMode?: ThinkingDisplayMode;
}> = ({ thinking, isStreaming = false, displayMode = 'collapsed' }) => {
  const userToggledRef = useRef(false);
  const [open, setOpen] = useState(
    displayMode === 'expanded' || (displayMode === 'expand-during-stream' && isStreaming)
  );
  const [expandedTall, setExpandedTall] = useState(false);
  const [copied, setCopied] = useState(false);
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (displayMode === 'expanded') {
      setOpen(true);
    } else if (displayMode === 'expand-during-stream') {
      setOpen(isStreaming);
    } else {
      setOpen(false);
    }
  }, [displayMode, isStreaming]);

  const trimmed = thinking.trim();
  const isLongThinking = trimmed.length >= 600 || trimmed.split('\n').length >= 10;

  // 流式思考展开时，仅在用户停留在思考框底部附近时自动跟随最新思考流
  useEffect(() => {
    if (!open || !isStreaming) return;
    const el = scrollBoxRef.current;
    if (!el || !stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [open, isStreaming, thinking]);

  if (!trimmed) return null;

  const summary = extractThinkingSummary(thinking);
  const lenBadge = formatThinkingLength(trimmed.length);

  const handleThinkingScroll = () => {
    const el = scrollBoxRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 40;
  };

  const handleCopyThinking = async () => {
    try {
      await navigator.clipboard.writeText(thinking);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 忽略剪贴板权限异常
    }
  };

  return (
    <div className="my-1.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            userToggledRef.current = true;
            setOpen((v) => !v);
            stickToBottomRef.current = true;
          }}
          className="min-w-0 max-w-full inline-flex items-center gap-1.5 py-0.5 text-[12px] text-zinc-400 hover:text-zinc-600 transition-colors cursor-pointer select-none"
        >
          {open ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
          )}
          {isStreaming && <Loader2 className="w-3 h-3 animate-spin text-zinc-400 shrink-0" />}
          <span className="shrink-0">{isStreaming ? '正在思考' : '思考过程'}</span>
          {lenBadge && (
            <span className="text-[10.5px] text-zinc-400/80 font-mono shrink-0">
              ({lenBadge})
            </span>
          )}
          {summary && !open && (
            <span className="text-zinc-400/90 truncate max-w-[420px]">· {summary}</span>
          )}
        </button>

        {open && (
          <div className="inline-flex items-center gap-1 shrink-0 select-none">
            {isLongThinking && (
              <button
                type="button"
                onClick={() => setExpandedTall((v) => !v)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition-colors cursor-pointer"
                title={expandedTall ? '恢复紧凑高度' : '放大阅读框高度'}
              >
                {expandedTall ? (
                  <>
                    <Minimize2 className="w-3 h-3" />
                    <span>紧凑</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3 h-3" />
                    <span>拉高</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCopyThinking()}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition-colors cursor-pointer"
              title="复制完整思考过程"
            >
              {copied ? (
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
        )}
      </div>

      {open && (
        <div
          ref={scrollBoxRef}
          onScroll={handleThinkingScroll}
          data-thinking-scrollbox="true"
          className={`mt-1.5 rounded-xl border border-[#ECECEE] bg-[#FAFAFB] px-3.5 py-2.5 overflow-y-auto overscroll-contain text-[12.5px] leading-relaxed text-zinc-500 whitespace-pre-wrap break-words select-text transition-[max-height] duration-150 ${
            expandedTall ? 'max-h-[460px]' : 'max-h-[260px]'
          }`}
        >
          {thinking}
        </div>
      )}
    </div>
  );
};

/** 提取 toolResult 文本 */
function extractToolResultText(msg: PiAgentMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((b) => (b.type === 'text' ? b.text : `[${b.type}]`))
      .join('\n');
  }
  return '';
}

/** 从 toolResult.details 中读取真实执行耗时（非负有限数字） */
function extractToolDetailsDurationMs(msg: PiAgentMessage): number | undefined {
  const details = msg.details;
  if (!details || typeof details !== 'object') return undefined;
  const raw = (details as { durationMs?: unknown }).durationMs;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  return raw;
}

/**
 * 首字到达前的即时思考等待行：
 * 当用户刚发送提问、模型正处于冷启动/服务端深度思考尚未吐出首段思考摘要前，
 * 立即呈现模型名 + 动态计时，消除 3~8 秒纯白空屏感。
 */
const PendingThinkingIndicator: React.FC<{ modelLabel?: string }> = ({ modelLabel }) => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const startAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(1, Math.floor((Date.now() - startAt) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const hintText =
    elapsedSec >= 3
      ? `正在深度思考，等待模型返回思考摘要… (${elapsedSec}s)`
      : elapsedSec >= 1
        ? `正在思考… (${elapsedSec}s)`
        : '正在思考…';

  return (
    <div className="space-y-1.5 select-none" data-testid="pending-thinking-indicator">
      <div className="flex items-center gap-2 text-[11px] text-zinc-400 min-w-0">
        {modelLabel && <span className="shrink-0">{modelLabel}</span>}
        <span className="inline-flex items-center gap-1.5 text-zinc-500 min-w-0">
          <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse shrink-0" />
          <span className="truncate">{hintText}</span>
        </span>
      </div>
      <div className="inline-flex items-center gap-1.5 py-0.5 text-[12px] text-zinc-400">
        <Loader2 className="w-3 h-3 animate-spin text-zinc-400 shrink-0" />
        <span>思考过程实时同步中</span>
      </div>
    </div>
  );
};

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  streamingMessage,
  isStreaming = false,
  activeModelLabel = '',
  liveTools,
  liveUserBash = null,
  forkableMessages,
  checkpoints = [],
  onForkEntry,
  onRewindToCheckpoint,
  chatMaxWidth = 760,
  jumpTarget = null,
  onOpenInBuiltInBrowser,
  onOpenExternalUrl,
  onPreviewFile,
  thinkingDisplayMode = 'collapsed',
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const prevItemCountRef = useRef(0);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [copiedReplyIndex, setCopiedReplyIndex] = useState<number | null>(null);
  const [openRewindIndex, setOpenRewindIndex] = useState<number | null>(null);

  // 点击外部或按 Esc 自动收起气泡上的检查点回滚菜单
  useEffect(() => {
    if (openRewindIndex === null) return;
    const handleOutside = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest('[data-rewind-menu-root="true"]')) {
        setOpenRewindIndex(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenRewindIndex(null);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openRewindIndex]);

  const handleOuterScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distance < 160;
  };

  const handleCopyReply = async (replyText: string, idx: number) => {
    if (!replyText.trim()) return;
    try {
      await navigator.clipboard.writeText(replyText);
      setCopiedReplyIndex(idx);
      window.setTimeout(() => {
        setCopiedReplyIndex((cur) => (cur === idx ? null : cur));
      }, 1800);
    } catch {
      // 忽略剪贴板权限异常
    }
  };

  const toolResultById = useMemo(() => {
    const map = new Map<
      string,
      { text: string; isError: boolean; detailsDurationMs?: number }
    >();
    for (const m of messages) {
      if (m.role === 'toolResult' && m.toolCallId) {
        map.set(m.toolCallId, {
          text: extractToolResultText(m),
          isError: Boolean(m.isError),
          detailsDurationMs: extractToolDetailsDurationMs(m),
        });
      }
    }
    return map;
  }, [messages]);

  const visibleItems = useMemo(() => {
    const items: Array<{ msg: PiAgentMessage; origIndex: number; isStreaming: boolean }> = [];
    messages.forEach((m, idx) => {
      if (m.role === 'system') return;
      if (m.role === 'toolResult') return;
      if (m.role === 'custom' && m.display === false) return;
      items.push({ msg: m, origIndex: idx, isStreaming: false });
    });
    if (streamingMessage) {
      items.push({ msg: streamingMessage, origIndex: messages.length, isStreaming: true });
    }
    return items;
  }, [messages, streamingMessage]);

  // 新消息到来时滚到底部；流式输出增量期间仅当用户停留在底部附近才跟随，绝不打断用户向上翻阅历史聊天
  useEffect(() => {
    const isNewMessage = visibleItems.length > prevItemCountRef.current;
    prevItemCountRef.current = visibleItems.length;
    if (isNewMessage || isNearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: isNewMessage ? 'smooth' : 'auto' });
    }
  }, [visibleItems.length, streamingMessage, isStreaming]);

  // 响应执行轨迹抽屉或全景复盘的点击定位请求：滚动到指定工具卡片、消息或压缩摘要卡并柔和闪烁提示
  useEffect(() => {
    if (!jumpTarget || !scrollContainerRef.current) return;
    let highlightTimer: number | null = null;
    // 使用双 rAF 确保从全景 hidden 切回聊天可见后浏览器已完成布局计算
    const raf = window.requestAnimationFrame(() => {
      const root = scrollContainerRef.current;
      if (!root) return;
      let targetEl: HTMLElement | null = null;
      let key: string | null = null;

      if (jumpTarget.toolCallId) {
        const escaped = jumpTarget.toolCallId.replace(/"/g, '\\"');
        targetEl = root.querySelector(`[data-trace-tool-id="${escaped}"]`);
        key = `tool:${jumpTarget.toolCallId}`;
      }
      if (!targetEl && typeof jumpTarget.messageIndex === 'number') {
        targetEl = root.querySelector(`[data-trace-msg-index="${jumpTarget.messageIndex}"]`);
        key = `msg:${jumpTarget.messageIndex}`;
      }
      if (!targetEl && typeof jumpTarget.compactionMessageIndex === 'number') {
        targetEl = root.querySelector(
          `[data-trace-msg-index="${jumpTarget.compactionMessageIndex}"]`
        );
        key = `msg:${jumpTarget.compactionMessageIndex}`;
      }
      if (!targetEl && jumpTarget.compactedIntoEntryId) {
        const compactNodes = root.querySelectorAll('[data-trace-compaction="true"]');
        if (compactNodes.length > 0) {
          const lastCompact = compactNodes[compactNodes.length - 1] as HTMLElement;
          targetEl = lastCompact;
          const idxAttr = lastCompact.getAttribute('data-trace-msg-index');
          key = idxAttr ? `msg:${idxAttr}` : 'compaction-fallback';
        }
      }

      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightedKey(key);
        highlightTimer = window.setTimeout(() => {
          setHighlightedKey((cur) => (cur === key ? null : cur));
        }, 1600);
      }
    });

    return () => {
      window.cancelAnimationFrame(raf);
      if (highlightTimer !== null) window.clearTimeout(highlightTimer);
    };
  }, [jumpTarget]);

  const userTurnOrdinals = useMemo(() => computeUserTurnOrdinals(visibleItems), [visibleItems]);

  const findForkId = (userText: string, turnOrdinal?: number): string | null => {
    const trimmed = userText.trim();
    if (!trimmed) return null;
    if (
      typeof turnOrdinal === 'number' &&
      forkableMessages[turnOrdinal] &&
      forkableMessages[turnOrdinal].text.trim() === trimmed
    ) {
      return forkableMessages[turnOrdinal].entryId;
    }
    const hit = forkableMessages.find((item) => item.text.trim() === trimmed);
    return hit ? hit.entryId : null;
  };

  const findCheckpointForTurn = (
    turnOrdinal?: number,
    cleanBodyText?: string
  ): GitCheckpointRecord | null => {
    if (checkpoints.length === 0) return null;
    const previewNeedle = (cleanBodyText || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    // 优先同时匹配轮次序数 + 提问正文前缀（防 /compact 后轮次号重置误撞旧检查点）
    if (typeof turnOrdinal === 'number' && previewNeedle) {
      for (let i = checkpoints.length - 1; i >= 0; i--) {
        if (
          checkpoints[i].turnIndex === turnOrdinal &&
          checkpoints[i].promptPreview === previewNeedle
        ) {
          return checkpoints[i];
        }
      }
    }
    if (previewNeedle) {
      for (let i = checkpoints.length - 1; i >= 0; i--) {
        if (checkpoints[i].turnIndex >= 0 && checkpoints[i].promptPreview === previewNeedle) {
          return checkpoints[i];
        }
      }
    }
    if (typeof turnOrdinal === 'number') {
      for (let i = checkpoints.length - 1; i >= 0; i--) {
        if (checkpoints[i].turnIndex === turnOrdinal) {
          return checkpoints[i];
        }
      }
    }
    return null;
  };

  const showPendingThinking = isStreaming && !streamingMessage && !liveUserBash;

  if (visibleItems.length === 0 && !showPendingThinking && !liveUserBash) {
    return null;
  }

  return (
    <div
      ref={scrollContainerRef}
      onScroll={handleOuterScroll}
      className="flex-1 overflow-y-auto px-6 py-6 bg-white"
    >
      <div
        style={{ maxWidth: `${chatMaxWidth}px` }}
        className="w-full mx-auto space-y-6 transition-[max-width] duration-75"
      >
        {visibleItems.map(({ msg, origIndex, isStreaming: isStreamingThis }, index) => {
          const isMsgHighlighted = highlightedKey === `msg:${origIndex}`;
          // 1. 用户消息：右对齐柔和无框浅灰气泡 + 悬停左侧浮现分叉微图标
          if (msg.role === 'user') {
            const textBlocks: string[] = [];
            const images: Array<{ data: string; mimeType: string }> = [];
            if (typeof msg.content === 'string') {
              textBlocks.push(msg.content);
            } else if (Array.isArray(msg.content)) {
              for (const b of msg.content) {
                if (b.type === 'text') textBlocks.push(b.text);
                if (b.type === 'image') images.push({ data: b.data, mimeType: b.mimeType });
              }
            }
            const fullUserText = textBlocks.join('\n');
            const turnOrdinal = userTurnOrdinals.get(index);
            const forkId = findForkId(fullUserText, turnOrdinal);
            const { attachedPaths, bodyText } = parseAttachedFilesHeader(fullUserText);
            const turnCheckpoint = findCheckpointForTurn(turnOrdinal, bodyText);
            const isRewindMenuOpen = openRewindIndex === index;

            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                className={`group relative flex items-center justify-end gap-1.5 rounded-2xl transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/50 bg-blue-50/30 p-1 -m-1' : ''
                }`}
              >
                {forkId && (
                  <div data-rewind-menu-root="true" className="relative flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenRewindIndex(null);
                        onForkEntry(forkId);
                      }}
                      className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 transition-all cursor-pointer"
                      title="编辑此消息并从此处分叉重发"
                    >
                      <Pencil className="w-3 h-3" />
                      <span>编辑重发</span>
                    </button>

                    {turnCheckpoint && onRewindToCheckpoint && (
                      <button
                        type="button"
                        onClick={() =>
                          setOpenRewindIndex((cur) => (cur === index ? null : index))
                        }
                        className={`p-1 rounded-md transition-all cursor-pointer ${
                          isRewindMenuOpen
                            ? 'opacity-100 bg-zinc-200/80 text-zinc-900'
                            : 'opacity-0 group-hover:opacity-100 text-zinc-400 hover:text-amber-700 hover:bg-amber-50'
                        }`}
                        title="回溯代码检查点（还原到此轮提问前的文件状态）"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {isRewindMenuOpen && turnCheckpoint && onRewindToCheckpoint && (
                      <div className="absolute right-0 top-full mt-1.5 w-60 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-30">
                        <div className="px-3 py-1.5 border-b border-zinc-100 text-[10.5px] text-zinc-400">
                          此轮已记录代码快照 ({turnCheckpoint.treeHash.slice(0, 7)})
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenRewindIndex(null);
                            onForkEntry(forkId);
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-zinc-50 flex items-start gap-2 cursor-pointer"
                        >
                          <GitFork className="w-3.5 h-3.5 text-zinc-500 mt-0.5 shrink-0" />
                          <div>
                            <div className="text-[12px] font-medium text-zinc-800">仅分叉对话</div>
                            <div className="text-[10.5px] text-zinc-400">保留当前硬盘代码不变</div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenRewindIndex(null);
                            onRewindToCheckpoint({
                              entryId: forkId,
                              treeHash: turnCheckpoint.treeHash,
                              promptPreview: turnCheckpoint.promptPreview,
                            });
                          }}
                          className="w-full px-3 py-2 text-left hover:bg-amber-50/70 flex items-start gap-2 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
                          <div>
                            <div className="text-[12px] font-medium text-amber-900">
                              回滚代码并分叉对话
                            </div>
                            <div className="text-[10.5px] text-amber-700/80">
                              自动备份当前状态后还原到此轮前
                            </div>
                          </div>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="bg-[#F4F4F5] text-zinc-900 px-4 py-2.5 rounded-2xl rounded-tr-md max-w-[82%] text-[14px] leading-relaxed">
                  {images.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2">
                      {images.map((img, i) => (
                        <img
                          key={i}
                          src={`data:${img.mimeType};base64,${img.data}`}
                          alt="附图"
                          className="max-h-40 rounded-xl border border-zinc-200/80 object-contain bg-white"
                        />
                      ))}
                    </div>
                  )}

                  {attachedPaths.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2.5">
                      {attachedPaths.map((p, i) => (
                        <FileCard
                          key={i}
                          filePath={p}
                          badge="附件"
                          compact
                          onPreview={(fp) => onPreviewFile?.(fp)}
                        />
                      ))}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap break-words select-text">{bodyText}</div>
                </div>
              </div>
            );
          }

          // 2. AI 回复：无黑底头像，纯净左对齐流式阅读体验
          if (msg.role === 'assistant') {
            const blocks = Array.isArray(msg.content) ? msg.content : [];
            const modelLabel =
              msg.model && msg.model !== 'unknown' ? msg.model : '';

            // 实时提炼本条流式回复当前的 Live Focus（正在执行的工具动作或最新思考摘要）
            let liveFocusText = '';
            if (isStreamingThis) {
              const runningTool = Object.values(liveTools).find((t) => t.status === 'running');
              if (runningTool) {
                liveFocusText = describeToolStep(runningTool.toolName, runningTool.args || {});
              } else {
                const lastBlock = blocks[blocks.length - 1];
                if (lastBlock?.type === 'thinking') {
                  const sum = extractThinkingSummary((lastBlock as PiThinkingContent).thinking);
                  liveFocusText = sum ? `思考中 · ${sum}` : '思考中…';
                } else if (lastBlock?.type === 'text') {
                  liveFocusText = '正在回复…';
                } else {
                  liveFocusText = '正在准备回复…';
                }
              }
            }

            const fullReplyText = blocks
              .filter((b): b is PiTextContent => b.type === 'text')
              .map((b) => b.text)
              .join('\n\n')
              .trim();
            const replyFileCards = collectAssistantFileCards(blocks);

            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                data-assistant-reply-text={fullReplyText || undefined}
                className={`group/reply space-y-1.5 rounded-xl transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/50 bg-blue-50/30 p-2 -m-2' : ''
                }`}
              >
                {(modelLabel || isStreamingThis) && (
                  <div className="flex items-center gap-2 text-[11px] text-zinc-400 select-none min-w-0">
                    {modelLabel && <span className="shrink-0">{modelLabel}</span>}
                    {isStreamingThis && (
                      <span className="inline-flex items-center gap-1.5 text-zinc-500 min-w-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse shrink-0" />
                        <span className="truncate">{liveFocusText}</span>
                      </span>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  {blocks.map((block, bIdx) => {
                    if (block.type === 'thinking') {
                      const isLatestThinking = isStreamingThis && bIdx === blocks.length - 1;
                      return (
                        <ThinkingBlock
                          key={bIdx}
                          thinking={(block as PiThinkingContent).thinking}
                          isStreaming={isLatestThinking}
                          displayMode={thinkingDisplayMode}
                        />
                      );
                    }
                    if (block.type === 'toolCall') {
                      const tc = block as PiToolCallContent;
                      // update_steps 拆解清单已由对话框上方 TaskStepsTracker 优雅呈现，不在正文流里重复堆原始 JSON 卡片
                      if (tc.name === 'update_steps' || tc.name === 'update_plan') {
                        return null;
                      }
                      const live = liveTools[tc.id];
                      const persisted = toolResultById.get(tc.id);
                      const status: 'running' | 'done' | 'error' = live
                        ? live.status
                        : persisted
                          ? persisted.isError
                            ? 'error'
                            : 'done'
                          : isStreamingThis
                            ? 'running'
                            : 'done';
                      const resultText = live?.outputText || persisted?.text;
                      const detailsDurationMs = persisted?.detailsDurationMs;
                      const effectiveDurationMs =
                        tc.name === 'agy_tool'
                          ? detailsDurationMs ?? live?.durationMs
                          : live?.durationMs ?? detailsDurationMs;

                      const isToolHighlighted = Boolean(
                        tc.id && highlightedKey === `tool:${tc.id}`
                      );

                      return (
                        <div
                          key={tc.id || bIdx}
                          data-trace-tool-id={tc.id || undefined}
                          className={`rounded-xl transition-all duration-300 ${
                            isToolHighlighted ? 'ring-2 ring-blue-500/60 bg-blue-50/40' : ''
                          }`}
                        >
                          <ToolCallCard
                            toolName={tc.name}
                            args={tc.arguments || {}}
                            status={status}
                            resultText={resultText}
                            durationMs={effectiveDurationMs}
                            onPreviewFile={onPreviewFile}
                          />
                        </div>
                      );
                    }
                    if (block.type === 'text') {
                      const isLatestStreamingText = isStreamingThis && bIdx === blocks.length - 1;
                      return (
                        <MarkdownRenderer
                          key={bIdx}
                          text={(block as PiTextContent).text}
                          isStreaming={isLatestStreamingText}
                          onOpenInBuiltInBrowser={onOpenInBuiltInBrowser}
                          onOpenExternalUrl={onOpenExternalUrl}
                          onPreviewFile={onPreviewFile}
                        />
                      );
                    }
                    return null;
                  })}

                  {/* 本条回复关联的文件卡片组（支持点击直接在右侧预览） */}
                  {replyFileCards.length > 0 && (
                    <div className="pt-1 flex flex-wrap gap-2">
                      {replyFileCards.map((fc) => (
                        <FileCard
                          key={fc.filePath}
                          filePath={fc.filePath}
                          label={fc.label}
                          badge={fc.badge}
                          onPreview={(fp) => onPreviewFile?.(fp)}
                        />
                      ))}
                    </div>
                  )}

                  {msg.stopReason === 'error' && msg.errorMessage && (
                    <div className="p-3 rounded-lg bg-red-50/70 border border-red-200/80 text-xs text-red-900 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{msg.errorMessage}</span>
                    </div>
                  )}

                  {/* 回复底部极简工具条：一键复制回复内容（流式结束后展示） */}
                  {!isStreamingThis && fullReplyText && (
                    <div className="pt-0.5 flex items-center gap-1 select-none opacity-65 group-hover/reply:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={() => void handleCopyReply(fullReplyText, index)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
                        title="复制整条回复内容（也可以选中部分文字后右键复制）"
                      >
                        {copiedReplyIndex === index ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span className="text-emerald-700">已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          }

          // 3. 上下文压缩检查点（compactionSummary）
          if (msg.role === 'compactionSummary') {
            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                data-trace-compaction="true"
                className={`p-3 rounded-lg border border-zinc-200/80 bg-zinc-50/70 text-xs text-zinc-600 space-y-1 transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/60 bg-blue-50/30' : ''
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-zinc-800">
                  <Minimize2 className="w-3.5 h-3.5 text-zinc-500" />
                  <span>上下文已压缩（压缩前约 {msg.tokensBefore ?? '?'} tokens）</span>
                </div>
                <p className="whitespace-pre-wrap leading-relaxed">{msg.summary}</p>
              </div>
            );
          }

          // 4. 分支切换摘要（branchSummary）
          if (msg.role === 'branchSummary') {
            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                className={`p-3 rounded-lg border border-zinc-200/80 bg-zinc-50/70 text-xs text-zinc-600 space-y-1 transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/60 bg-blue-50/30' : ''
                }`}
              >
                <div className="font-medium text-zinc-800">分支摘要</div>
                <p className="whitespace-pre-wrap leading-relaxed">{msg.summary}</p>
              </div>
            );
          }

          // 5. 直接执行的 bashExecution 消息
          if (msg.role === 'bashExecution') {
            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                className={`rounded-lg border border-zinc-200/80 bg-zinc-50/70 overflow-hidden text-xs transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/60' : ''
                }`}
              >
                <div className="px-3 py-1.5 border-b border-zinc-200/60 flex items-center gap-2 font-mono text-zinc-800">
                  <Terminal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate">$ {msg.command}</span>
                  {msg.excludeFromContext && (
                    <span className="px-1.5 py-[0.5px] rounded bg-zinc-200/70 font-sans text-[10px] text-zinc-600 shrink-0">
                      仅本地
                    </span>
                  )}
                  <span
                    className={`ml-auto text-[10.5px] shrink-0 ${
                      msg.exitCode === 0 ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    exit {msg.exitCode ?? '?'}
                  </span>
                </div>
                {msg.output && (
                  <pre className="p-3 font-mono text-[11.5px] text-zinc-700 overflow-x-auto max-h-48 whitespace-pre-wrap">
                    {msg.output}
                  </pre>
                )}
              </div>
            );
          }

          // 6. 扩展自定义消息
          if (msg.role === 'custom') {
            const text =
              typeof msg.content === 'string' ? msg.content : extractToolResultText(msg);
            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                className={`px-3 py-2 rounded-lg border border-dashed border-zinc-200 bg-zinc-50/50 text-xs text-zinc-600 transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/60 bg-blue-50/30' : ''
                }`}
              >
                <span className="text-[10px] font-mono text-zinc-400 block mb-0.5">
                  {msg.customType || 'extension'}
                </span>
                <div className="whitespace-pre-wrap">{text}</div>
              </div>
            );
          }

          return null;
        })}

        {/* 首字/首段思考摘要到达前的即时等待态，彻底告别提交问题后的空白等待 */}
        {showPendingThinking && <PendingThinkingIndicator modelLabel={activeModelLabel} />}

        {/* 正在流式执行中的 `!` / `!!` 原生终端命令实时卡片 */}
        {liveUserBash && (
          <div className="rounded-lg border border-amber-200/90 bg-zinc-50/80 overflow-hidden text-xs">
            <div className="px-3 py-1.5 border-b border-zinc-200/60 flex items-center gap-2 font-mono text-zinc-800">
              <Loader2 className="w-3.5 h-3.5 text-amber-600 animate-spin shrink-0" />
              <span className="truncate">$ {liveUserBash.command}</span>
              {liveUserBash.excludeFromContext && (
                <span className="px-1.5 py-[0.5px] rounded bg-zinc-200/70 font-sans text-[10px] text-zinc-600 shrink-0">
                  仅本地
                </span>
              )}
              <span className="ml-auto font-sans text-[10.5px] text-amber-700 shrink-0">
                执行中…
              </span>
            </div>
            <pre className="p-3 font-mono text-[11.5px] text-zinc-700 overflow-x-auto max-h-48 whitespace-pre-wrap">
              {liveUserBash.output || '正在等待命令输出…'}
            </pre>
          </div>
        )}

        <div ref={bottomRef} />
      </div>
    </div>
  );
};
