/**
 * ============================================================
 * 【模块说明】Antigravity 2.0 风格流式对话阅读流（src/components/MessageList.tsx）
 * 【设计规范】
 *   1. 视觉轴线：采用 max-w-[740px] mx-auto 与沉底 Composer 严格左右对齐，呼吸感充裕。
 *   2. 用户消息：靠右圆润浅灰无框气泡（bg-[#F4F4F5] rounded-2xl rounded-tr-md），
 *      鼠标悬停时左侧轻巧浮现“分叉”微图标；自动还原附件文件胶囊与多模态附图。
 *   3. AI 回复：去除突兀的黑底 π 方块头像，直接左对齐流式正文（14px leading-7 text-zinc-800），
 *      仅在顶部以极淡 11px 小字标注模型名。
 *   4. Thinking 思考过程：去除外围灰框，采用极简单行灰色小字按钮“▸ 思考过程”，
 *      展开后左侧一条 2px 浅灰竖线缩进呈现思考流。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  GitFork,
  Loader2,
  Minimize2,
  Terminal,
} from 'lucide-react';
import type {
  LiveToolExecution,
  PiAgentMessage,
  PiForkMessageItem,
  PiTextContent,
  PiThinkingContent,
  PiToolCallContent,
} from '../types/pi';
import { ToolCallCard } from './ToolCallCard';
import { describeToolStep } from './TaskStepsTracker';

export interface MessageListProps {
  messages: PiAgentMessage[];
  /** 当前正在流式生成中的助手消息快照（空闲时为 null） */
  streamingMessage: PiAgentMessage | null;
  /** 正在执行或刚结束的工具实时追踪表（按 toolCallId 索引） */
  liveTools: Record<string, LiveToolExecution>;
  /** 可用于 Fork 的历史用户消息映射 */
  forkableMessages: PiForkMessageItem[];
  /** 从指定历史节点执行原生 fork 分叉 */
  onForkEntry: (entryId: string) => void;
  /** 中央对话阅读区最大宽度（像素，支持左右拖拽同步调宽） */
  chatMaxWidth?: number;
  /** 来自执行轨迹面板的定位跳转请求（滚动并短暂高亮目标消息或工具卡片） */
  jumpTarget?: { messageIndex?: number; toolCallId?: string; nonce: number } | null;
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

/** 轻量极简 Markdown 正文与代码卡片渲染器 */
const SimpleMarkdownText: React.FC<{ text: string }> = ({ text }) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const segments = useMemo(() => {
    const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    const list: Array<{ type: 'text' | 'code'; lang?: string; value: string }> = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        list.push({ type: 'text', value: text.slice(lastIndex, match.index) });
      }
      list.push({ type: 'code', lang: match[1] || 'code', value: match[2] });
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      list.push({ type: 'text', value: text.slice(lastIndex) });
    }
    return list;
  }, [text]);

  const copyCode = async (code: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1800);
    } catch {
      // 忽略剪贴板权限限制
    }
  };

  return (
    <div className="space-y-3 text-[14px] leading-7 text-zinc-800">
      {segments.map((seg, idx) => {
        if (seg.type === 'code') {
          return (
            <div
              key={idx}
              className="rounded-xl border border-zinc-200/80 bg-[#F8F9FA] overflow-hidden"
            >
              <div className="px-3.5 py-1.5 border-b border-zinc-200/60 flex items-center justify-between text-[11px] text-zinc-500">
                <span className="font-mono">{seg.lang}</span>
                <button
                  type="button"
                  onClick={() => void copyCode(seg.value, idx)}
                  className="inline-flex items-center gap-1 hover:text-zinc-900 transition-colors cursor-pointer"
                >
                  {copiedIdx === idx ? (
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
              <pre className="p-3.5 overflow-x-auto text-[12.5px] leading-5 font-mono text-zinc-900">
                <code>{seg.value}</code>
              </pre>
            </div>
          );
        }

        const inlineParts = seg.value.split(/(`[^`\n]+`)/g);
        return (
          <div key={idx} className="whitespace-pre-wrap break-words">
            {inlineParts.map((part, pIdx) =>
              part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
                <code
                  key={pIdx}
                  className="px-1.5 py-0.5 mx-0.5 rounded bg-zinc-100 text-[12.5px] font-mono text-zinc-900"
                >
                  {part.slice(1, -1)}
                </code>
              ) : (
                <React.Fragment key={pIdx}>{part}</React.Fragment>
              )
            )}
          </div>
        );
      })}
    </div>
  );
};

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

/** Antigravity 同款极简无框 Thinking 思考摘要折叠行（折叠态直接展示实时一句话思考摘要） */
const ThinkingBlock: React.FC<{
  thinking: string;
  isStreaming?: boolean;
  defaultOpen?: boolean;
}> = ({ thinking, isStreaming = false, defaultOpen = false }) => {
  const [open, setOpen] = useState(defaultOpen);
  if (!thinking.trim()) return null;

  const summary = extractThinkingSummary(thinking);

  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="max-w-full inline-flex items-center gap-1.5 py-0.5 text-[12px] text-zinc-400 hover:text-zinc-600 transition-colors cursor-pointer select-none"
      >
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        )}
        {isStreaming && <Loader2 className="w-3 h-3 animate-spin text-zinc-400 shrink-0" />}
        <span className="shrink-0">{isStreaming ? '正在思考' : '思考过程'}</span>
        {summary && !open && (
          <span className="text-zinc-400/90 truncate max-w-[460px]">· {summary}</span>
        )}
      </button>

      {open && (
        <div className="mt-1.5 ml-1.5 pl-3 border-l-2 border-zinc-200 text-[12.5px] leading-relaxed text-zinc-500 whitespace-pre-wrap">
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

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  streamingMessage,
  liveTools,
  forkableMessages,
  onForkEntry,
  chatMaxWidth = 760,
  jumpTarget = null,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);

  const toolResultById = useMemo(() => {
    const map = new Map<string, { text: string; isError: boolean }>();
    for (const m of messages) {
      if (m.role === 'toolResult' && m.toolCallId) {
        map.set(m.toolCallId, {
          text: extractToolResultText(m),
          isError: Boolean(m.isError),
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

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [visibleItems.length, streamingMessage]);

  // 响应右上角执行轨迹面板的点击定位请求：滚动到指定工具卡片或消息并柔和闪烁提示
  useEffect(() => {
    if (!jumpTarget || !scrollContainerRef.current) return;
    const root = scrollContainerRef.current;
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
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedKey(key);
      const timer = window.setTimeout(() => {
        setHighlightedKey((cur) => (cur === key ? null : cur));
      }, 1500);
      return () => window.clearTimeout(timer);
    }
  }, [jumpTarget]);

  const findForkId = (userText: string): string | null => {
    const trimmed = userText.trim();
    if (!trimmed) return null;
    const hit = forkableMessages.find((item) => item.text.trim() === trimmed);
    return hit ? hit.entryId : null;
  };

  if (visibleItems.length === 0) {
    return null;
  }

  return (
    <div ref={scrollContainerRef} className="flex-1 overflow-y-auto px-6 py-6 bg-white">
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
            const forkId = findForkId(fullUserText);
            const { attachedPaths, bodyText } = parseAttachedFilesHeader(fullUserText);

            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                className={`group flex items-center justify-end gap-2 rounded-2xl transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/50 bg-blue-50/30 p-1 -m-1' : ''
                }`}
              >
                {forkId && (
                  <button
                    type="button"
                    onClick={() => onForkEntry(forkId)}
                    className="opacity-0 group-hover:opacity-100 p-1.5 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 transition-all cursor-pointer shrink-0"
                    title="从此消息分叉新分支"
                  >
                    <GitFork className="w-3.5 h-3.5" />
                  </button>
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
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {attachedPaths.map((p, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white/90 border border-zinc-200/80 text-[11.5px] font-mono text-zinc-700"
                          title={p}
                        >
                          <FileText className="w-3 h-3 text-zinc-400 shrink-0" />
                          <span className="truncate max-w-[220px]">{p}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap break-words">{bodyText}</div>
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

            return (
              <div
                key={index}
                data-trace-msg-index={origIndex}
                className={`space-y-1.5 rounded-xl transition-all duration-300 ${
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
                          defaultOpen={false}
                        />
                      );
                    }
                    if (block.type === 'toolCall') {
                      const tc = block as PiToolCallContent;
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
                            durationMs={live?.durationMs}
                          />
                        </div>
                      );
                    }
                    if (block.type === 'text') {
                      return (
                        <SimpleMarkdownText
                          key={bIdx}
                          text={(block as PiTextContent).text}
                        />
                      );
                    }
                    return null;
                  })}

                  {msg.stopReason === 'error' && msg.errorMessage && (
                    <div className="p-3 rounded-lg bg-red-50/70 border border-red-200/80 text-xs text-red-900 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{msg.errorMessage}</span>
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
                className={`p-3 rounded-lg border border-zinc-200/80 bg-zinc-50/70 text-xs text-zinc-600 space-y-1 transition-all duration-300 ${
                  isMsgHighlighted ? 'ring-2 ring-blue-400/60' : ''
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
                className="p-3 rounded-lg border border-zinc-200/80 bg-zinc-50/70 text-xs text-zinc-600 space-y-1"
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
                  <Terminal className="w-3.5 h-3.5 text-zinc-500" />
                  <span>$ {msg.command}</span>
                  <span className="ml-auto text-[10.5px] text-zinc-400">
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
                className="px-3 py-2 rounded-lg border border-dashed border-zinc-200 bg-zinc-50/50 text-xs text-zinc-600"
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

        <div ref={bottomRef} />
      </div>
    </div>
  );
};
