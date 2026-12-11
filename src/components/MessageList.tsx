/**
 * ============================================================
 * 【模块说明】原生流式对话列表与消息渲染组件（MessageList）
 * 【核心职责】
 *   1. 把 Pi 返回的 messages 数组与正在流式吐字的 streamingMessage 清晰呈现在主界面：
 *      - 用户消息（文本 + 粘贴图片，支持点击一键原生 Fork 分叉）
 *      - 助手消息（流式 Markdown 代码块 + 可折叠 Thinking 思考过程 + 内嵌 4 工具 Diff 卡片）
 *      - 自动按 toolCallId 把独立的 toolResult 合并回对应的 ToolCallCard，避免信息割裂
 *      - 支持渲染原生 compactionSummary（压缩摘要）、branchSummary 与 bashExecution
 *   2. 当检测到本机尚未登录任何模型账号时，展示极简友好的原生登录引导卡。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  GitFork,
  KeyRound,
  RefreshCw,
  Terminal,
  Brain,
  Minimize2,
  AlertCircle,
} from 'lucide-react';
import type {
  BridgeRuntimeInfo,
  LiveToolExecution,
  PiAgentMessage,
  PiForkMessageItem,
  PiModel,
  PiTextContent,
  PiThinkingContent,
  PiToolCallContent,
} from '../types/pi';
import { ToolCallCard } from './ToolCallCard';

interface MessageListProps {
  runtime: BridgeRuntimeInfo;
  messages: PiAgentMessage[];
  /** 当前正在流式生成中的助手消息快照（空闲时为 null） */
  streamingMessage: PiAgentMessage | null;
  /** 正在执行或刚结束的工具实时追踪表（按 toolCallId 索引） */
  liveTools: Record<string, LiveToolExecution>;
  /** 可用的模型清单（为空时展示原生登录引导） */
  models: PiModel[];
  /** 可用于 Fork 的历史用户消息映射（text -> entryId） */
  forkableMessages: PiForkMessageItem[];
  /** 是否处于普通浏览器预览模式（无 Electron IPC） */
  isBrowserPreview: boolean;
  onForkEntry: (entryId: string) => void;
  onOpenAuthTerminal: () => void;
  onRefreshModels: () => void;
}

/** 轻量极简 Markdown 文本渲染器（专门把围栏代码块渲染成带一键复制的清晰卡片） */
const SimpleMarkdownText: React.FC<{ text: string }> = ({ text }) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  // 按 ``` 代码块切分普通段落与代码段
  const segments = useMemo(() => {
    const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    const list: Array<{ type: 'text' | 'code'; lang?: string; value: string }> = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        list.push({ type: 'text', value: text.slice(lastIndex, match.index) });
      }
      list.push({ type: 'code', lang: match[1] || 'text', value: match[2] });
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
      // 忽略剪贴板权限错误
    }
  };

  return (
    <div className="space-y-2.5 text-[13.5px] leading-relaxed text-[#1F2328]">
      {segments.map((seg, idx) => {
        if (seg.type === 'code') {
          return (
            <div
              key={idx}
              className="rounded-xl border border-[#E5E5E3] bg-[#F7F7F5] overflow-hidden"
            >
              <div className="px-3 py-1.5 border-b border-[#E5E5E3] flex items-center justify-between text-[11px] text-[#787774]">
                <span className="font-mono">{seg.lang}</span>
                <button
                  type="button"
                  onClick={() => copyCode(seg.value, idx)}
                  className="inline-flex items-center gap-1 hover:text-[#1F2328] cursor-pointer"
                >
                  {copiedIdx === idx ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      复制
                    </>
                  )}
                </button>
              </div>
              <pre className="p-3 overflow-x-auto text-[12px] leading-5 font-mono text-[#1F2328]">
                <code>{seg.value}</code>
              </pre>
            </div>
          );
        }

        // 普通文本段落保留换行，并高亮行内反引号 `code`
        const inlineParts = seg.value.split(/(`[^`\n]+`)/g);
        return (
          <div key={idx} className="whitespace-pre-wrap break-words">
            {inlineParts.map((part, pIdx) =>
              part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
                <code
                  key={pIdx}
                  className="px-1.5 py-0.5 mx-0.5 rounded bg-[#F3F3F0] border border-[#E5E5E3] text-[12px] font-mono text-[#1F2328]"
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

/** 可折叠的 Thinking 思考过程展示块 */
const ThinkingBlock: React.FC<{ thinking: string; defaultOpen?: boolean }> = ({
  thinking,
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  if (!thinking.trim()) return null;

  return (
    <div className="my-2 rounded-lg border border-[#ECECE9] bg-[#FBFbfa] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-1.5 flex items-center gap-1.5 text-[11px] text-[#787774] hover:text-[#1F2328] cursor-pointer"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <Brain className="w-3.5 h-3.5" />
        <span>思考过程（Thinking）</span>
        <span className="ml-auto text-[10px] text-[#9B9A97]">{thinking.length} 字</span>
      </button>
      {open && (
        <div className="px-3.5 pb-3 pt-1 text-xs leading-relaxed text-[#6B6F76] whitespace-pre-wrap border-t border-[#EFEFED] max-h-64 overflow-y-auto">
          {thinking}
        </div>
      )}
    </div>
  );
};

/** 提取 toolResult 的纯文本内容 */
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
  runtime,
  messages,
  streamingMessage,
  liveTools,
  models,
  forkableMessages,
  isBrowserPreview,
  onForkEntry,
  onOpenAuthTerminal,
  onRefreshModels,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  // 把所有 toolResult 提前按 toolCallId 建索引表，这样渲染助手消息里的 toolCall 时可直接合体展示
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

  // 合并历史消息与当前流式消息（过滤掉纯 system 和已内嵌到工具卡里的 toolResult）
  const visibleMessages = useMemo(() => {
    const base = messages.filter((m) => {
      if (m.role === 'system') return false;
      if (m.role === 'toolResult') return false;
      if (m.role === 'custom' && m.display === false) return false;
      return true;
    });
    return streamingMessage ? [...base, streamingMessage] : base;
  }, [messages, streamingMessage]);

  // 每次消息更新时平滑滚到底部
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [visibleMessages.length, streamingMessage]);

  // 根据用户消息文本查找它对应的可分叉 entryId
  const findForkId = (userText: string): string | null => {
    const trimmed = userText.trim();
    if (!trimmed) return null;
    const hit = forkableMessages.find((item) => item.text.trim() === trimmed);
    return hit ? hit.entryId : null;
  };

  // 空会话欢迎画面（兼顾“尚未配置模型”的新手极简引导）
  if (visibleMessages.length === 0) {
    const needsAuth = !isBrowserPreview && models.length === 0;
    return (
      <div className="flex-1 overflow-y-auto px-6 py-10 flex items-center justify-center bg-white">
        <div className="max-w-xl w-full space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-[#F7F7F5] border border-[#E5E5E3] text-[11px] text-[#57606A]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  runtime.connected ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              {isBrowserPreview
                ? '界面预览模式（请在 Electron 窗口运行以连接原生 Pi）'
                : `已直连原生 Pi ${runtime.piVersion} · RPC 管道模式`}
            </div>
            <h2 className="text-2xl font-semibold tracking-tight text-[#1F2328]">
              Pi Shell · 纯原生桌面工作台
            </h2>
            <p className="text-sm text-[#6B6F76] leading-relaxed">
              零私有数据库、零提示词魔改。你在这里发的每一条指令都原样直达本机{' '}
              <code className="px-1.5 py-0.5 rounded bg-[#F7F7F5] text-xs">pi --mode rpc</code>
              ，会话直接保存在 D 盘原生目录并与终端 100% 互通。
            </p>
          </div>

          {/* 尚未登录任何模型时的友好一步直达卡片 */}
          {needsAuth && (
            <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50/70 space-y-3">
              <div className="flex items-start gap-2.5">
                <KeyRound className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                <div className="space-y-1">
                  <h3 className="text-xs font-semibold text-amber-950">
                    还差最后一步：登录或配置一个大模型账号
                  </h3>
                  <p className="text-xs text-amber-900/80 leading-relaxed">
                    你的 Pi 内核已经装好并落盘在 D 盘，但目前还没有可用的模型凭证。点击下方按钮会自动弹出原生终端运行{' '}
                    <code>pi auth login</code>（支持 Claude / OpenAI / Gemini / DeepSeek 等），登录完成后点「刷新模型」就能立刻开聊！
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                <button
                  type="button"
                  onClick={onOpenAuthTerminal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#1F2328] text-white text-xs font-medium hover:bg-[#32383F] cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  一键启动原生登录 (pi auth login)
                </button>
                <button
                  type="button"
                  onClick={onRefreshModels}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-medium text-amber-950 hover:bg-amber-100/60 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  我登录好了，刷新模型
                </button>
              </div>
            </div>
          )}

          {/* 4 个核心原生特性速览卡片 */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-xl border border-[#E5E5E3] bg-[#FBFbfa] space-y-1">
              <div className="font-medium text-[#1F2328]">4 大原生工具 + 红绿 Diff</div>
              <p className="text-[11px] text-[#787774]">
                自动折叠 read / write / bash，并对 edit 修改高亮行级红绿对比。
              </p>
            </div>
            <div className="p-3.5 rounded-xl border border-[#E5E5E3] bg-[#FBFbfa] space-y-1">
              <div className="font-medium text-[#1F2328]">运行中 Steer / FollowUp</div>
              <p className="text-[11px] text-[#787774]">
                AI 干活时随时插话纠偏或排队下一个任务，不锁死输入框。
              </p>
            </div>
            <div className="p-3.5 rounded-xl border border-[#E5E5E3] bg-[#FBFbfa] space-y-1">
              <div className="font-medium text-[#1F2328]">原生树状会话分叉</div>
              <p className="text-[11px] text-[#787774]">
                右下角「分支树」直接查看 .jsonl 树，随时从历史节点 Fork。
              </p>
            </div>
            <div className="p-3.5 rounded-xl border border-[#E5E5E3] bg-[#FBFbfa] space-y-1">
              <div className="font-medium text-[#1F2328]">完整 Extension UI 宿主</div>
              <p className="text-[11px] text-[#787774]">
                原生承接扩展的选择框、确认弹窗、状态栏与 `/` 斜杠命令。
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 正常对话流渲染
  return (
    <div className="flex-1 overflow-y-auto px-6 py-6 bg-white">
      <div className="max-w-3xl mx-auto space-y-6">
        {visibleMessages.map((msg, index) => {
          // 1. 用户消息气泡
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

            return (
              <div key={index} className="group flex flex-col items-end space-y-1.5">
                <div className="max-w-[85%] rounded-2xl bg-[#F3F3F0] border border-[#E5E5E3] px-4 py-3 text-[13.5px] leading-relaxed text-[#1F2328] whitespace-pre-wrap break-words">
                  {images.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2">
                      {images.map((img, i) => (
                        <img
                          key={i}
                          src={`data:${img.mimeType};base64,${img.data}`}
                          alt="附件图片"
                          className="max-h-40 rounded-lg border border-[#E5E5E3] object-contain bg-white"
                        />
                      ))}
                    </div>
                  )}
                  {fullUserText}
                </div>

                {forkId && (
                  <button
                    type="button"
                    onClick={() => onForkEntry(forkId)}
                    className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] text-[#787774] hover:text-[#1F2328] hover:bg-[#F3F3F0] transition-all cursor-pointer"
                    title="从这条提问创建新的原生会话分支（fork）"
                  >
                    <GitFork className="w-3 h-3" />
                    从此分叉
                  </button>
                )}
              </div>
            );
          }

          // 2. 助手消息（包含 Thinking、工具调用 Diff 卡与正文）
          if (msg.role === 'assistant') {
            const blocks = Array.isArray(msg.content) ? msg.content : [];
            const isStreamingThis = msg === streamingMessage;

            return (
              <div key={index} className="space-y-1.5">
                <div className="flex items-center gap-2 text-[11px] text-[#9B9A97]">
                  <span className="w-5 h-5 rounded-md bg-[#1F2328] text-white inline-flex items-center justify-center font-mono text-[10px] font-bold">
                    π
                  </span>
                  <span className="font-medium text-[#57606A]">
                    {msg.model && msg.model !== 'unknown' ? msg.model : 'Pi'}
                  </span>
                  {isStreamingThis && (
                    <span className="text-blue-600 animate-pulse">正在输出…</span>
                  )}
                </div>

                <div className="pl-7 space-y-2">
                  {blocks.map((block, bIdx) => {
                    if (block.type === 'thinking') {
                      return (
                        <ThinkingBlock
                          key={bIdx}
                          thinking={(block as PiThinkingContent).thinking}
                          defaultOpen={isStreamingThis}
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

                      return (
                        <ToolCallCard
                          key={tc.id || bIdx}
                          toolName={tc.name}
                          args={tc.arguments || {}}
                          status={status}
                          resultText={resultText}
                          durationMs={live?.durationMs}
                        />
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

                  {/* 错误终止提示（如网络断开或模型配额错误） */}
                  {msg.stopReason === 'error' && msg.errorMessage && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{msg.errorMessage}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          }

          // 3. 上下文压缩摘要卡片（compactionSummary）
          if (msg.role === 'compactionSummary') {
            return (
              <div
                key={index}
                className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/60 text-xs text-amber-950 space-y-1"
              >
                <div className="flex items-center gap-1.5 font-medium">
                  <Minimize2 className="w-3.5 h-3.5" />
                  原生上下文压缩检查点（压缩前约 {msg.tokensBefore ?? '?'} tokens）
                </div>
                <p className="text-amber-900/85 whitespace-pre-wrap leading-relaxed">
                  {msg.summary}
                </p>
              </div>
            );
          }

          // 4. 分支摘要卡片（branchSummary）
          if (msg.role === 'branchSummary') {
            return (
              <div
                key={index}
                className="p-3.5 rounded-xl border border-[#E5E5E3] bg-[#FBFbfa] text-xs text-[#57606A] space-y-1"
              >
                <div className="font-medium text-[#1F2328]">分支切换摘要</div>
                <p className="whitespace-pre-wrap leading-relaxed">{msg.summary}</p>
              </div>
            );
          }

          // 5. 直接执行的 bashExecution 消息
          if (msg.role === 'bashExecution') {
            return (
              <div
                key={index}
                className="rounded-xl border border-[#E5E5E3] bg-[#F7F7F5] overflow-hidden text-xs"
              >
                <div className="px-3 py-1.5 border-b border-[#E5E5E3] flex items-center gap-2 font-mono text-[#1F2328]">
                  <Terminal className="w-3.5 h-3.5 text-amber-700" />
                  <span>$ {msg.command}</span>
                  <span className="ml-auto text-[10px] text-[#787774]">
                    exit {msg.exitCode ?? '?'}
                  </span>
                </div>
                {msg.output && (
                  <pre className="p-3 font-mono text-[11px] overflow-x-auto max-h-48 whitespace-pre-wrap">
                    {msg.output}
                  </pre>
                )}
              </div>
            );
          }

          // 6. 扩展注入的自定义消息
          if (msg.role === 'custom') {
            const text =
              typeof msg.content === 'string' ? msg.content : extractToolResultText(msg);
            return (
              <div
                key={index}
                className="px-3.5 py-2.5 rounded-xl border border-dashed border-[#D0D7DE] bg-[#FBFbfa] text-xs text-[#57606A]"
              >
                <span className="text-[10px] font-mono text-[#9B9A97] block mb-1">
                  extension:{msg.customType || 'custom'}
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
