/**
 * ============================================================
 * 【模块说明】原生流式对话画布与首屏欢迎区（src/components/MessageList.tsx）
 * 【核心职责与审美升级】
 *   1. 空会话首屏：采用 Linear / Claude Desktop 风格的居中极简品牌欢迎区，留白考究；
 *      若检测到当前尚未配置可用模型，以克制温润的卡片醒目引导点击
 *      「打开模型设置（支持订阅登录 & API Key）」，一步呼出可视化品牌小卡片设置中心。
 *   2. 消息流渲染：
 *      - 用户消息：支持图片缩略展示，并自动识别 `Attached files in workspace (read as needed):`
 *        原生路径头，将其优雅还原为精致的文件附件胶囊展示（同时保持原始文本匹配原生 Fork ID）；
 *      - 助手消息：流式 Markdown 代码卡片（带语言标签与一键复制）+ 可折叠 Thinking 思考块 +
 *        按 toolCallId 自动聚合的原生 4 工具红绿 Diff 卡片；
 *      - 完整承接原生 compactionSummary（上下文压缩检查点）、branchSummary 与 bashExecution。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  FileDiff,
  FileText,
  GitFork,
  Minimize2,
  Paperclip,
  RefreshCw,
  Settings,
  Terminal,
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

export interface MessageListProps {
  runtime: BridgeRuntimeInfo;
  messages: PiAgentMessage[];
  /** 当前正在流式生成中的助手消息快照（空闲时为 null） */
  streamingMessage: PiAgentMessage | null;
  /** 正在执行或刚结束的工具实时追踪表（按 toolCallId 索引） */
  liveTools: Record<string, LiveToolExecution>;
  /** 可用的模型清单（为空时展示可视化模型设置引导卡片） */
  models: PiModel[];
  /** 可用于 Fork 的历史用户消息映射（text -> entryId） */
  forkableMessages: PiForkMessageItem[];
  /** 是否处于普通浏览器预览模式（无 Electron IPC） */
  isBrowserPreview: boolean;
  onForkEntry: (entryId: string) => void;
  /** 一键打开可视化设置中心（默认定位到 providers 模型与账号小卡片页） */
  onOpenSettings: (tab?: 'providers' | 'updater' | 'about') => void;
  onRefreshModels: () => void;
}

/** 识别我们发送给 Pi 的原生附件提示头，将其拆分为「附件路径数组 + 用户正文」以便在气泡内优雅渲染胶囊 */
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

/** 轻量极简 Markdown 文本渲染器（围栏代码块带精致顶栏与一键复制） */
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
    <div className="space-y-3 text-[13.5px] leading-7 text-[#18181B]">
      {segments.map((seg, idx) => {
        if (seg.type === 'code') {
          return (
            <div
              key={idx}
              className="rounded-xl border border-[#E6E6E2] bg-[#F8F8F6] shadow-2xs overflow-hidden"
            >
              <div className="px-3.5 py-1.5 border-b border-[#EAEAE6] bg-[#FAF9F7] flex items-center justify-between text-[11px] text-[#787774]">
                <span className="font-mono font-medium">{seg.lang}</span>
                <button
                  type="button"
                  onClick={() => void copyCode(seg.value, idx)}
                  className="inline-flex items-center gap-1 hover:text-[#18181B] transition-colors cursor-pointer"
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
              <pre className="p-3.5 overflow-x-auto text-[12px] leading-5 font-mono text-[#18181B]">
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
                  className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[#F4F4F1] border border-[#E6E6E2] text-[12px] font-mono text-[#18181B]"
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

/** 可折叠的 Thinking 思考过程卡片 */
const ThinkingBlock: React.FC<{ thinking: string; defaultOpen?: boolean }> = ({
  thinking,
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  if (!thinking.trim()) return null;

  return (
    <div className="my-2 rounded-xl border border-[#ECECE8] bg-[#FBFBFA] overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3.5 py-1.5 flex items-center gap-1.5 text-[11.5px] text-[#787774] hover:text-[#18181B] transition-colors cursor-pointer"
      >
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        <Brain className="w-3.5 h-3.5" />
        <span>思考过程</span>
        <span className="ml-auto text-[10px] font-mono text-[#9B9A97]">{thinking.length} 字</span>
      </button>
      {open && (
        <div className="px-3.5 pb-3 pt-1.5 text-xs leading-relaxed text-[#64666A] whitespace-pre-wrap border-t border-[#F0F0EC] max-h-64 overflow-y-auto">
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
  onOpenSettings,
  onRefreshModels,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  // 将所有独立 toolResult 按 toolCallId 建索引，直接内嵌回对应的 ToolCallCard 中展示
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

  // 合并历史消息与当前流式吐字消息
  const visibleMessages = useMemo(() => {
    const base = messages.filter((m) => {
      if (m.role === 'system') return false;
      if (m.role === 'toolResult') return false;
      if (m.role === 'custom' && m.display === false) return false;
      return true;
    });
    return streamingMessage ? [...base, streamingMessage] : base;
  }, [messages, streamingMessage]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [visibleMessages.length, streamingMessage]);

  const findForkId = (userText: string): string | null => {
    const trimmed = userText.trim();
    if (!trimmed) return null;
    const hit = forkableMessages.find((item) => item.text.trim() === trimmed);
    return hit ? hit.entryId : null;
  };

  // ========== 空会话首屏：克制、优雅、层次分明的居中品牌欢迎区 ==========
  if (visibleMessages.length === 0) {
    const showModelSetupCard = models.length === 0;
    const versionText = runtime.piVersion.startsWith('v')
      ? runtime.piVersion
      : `v${runtime.piVersion}`;

    return (
      <div className="flex-1 overflow-y-auto px-6 py-6 flex items-center justify-center bg-white">
        <div className="max-w-[600px] w-full space-y-5">
          {/* 1. 居中品牌标志与原生宣言 */}
          <div className="text-center space-y-2.5">
            <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-[#18181B] text-white font-mono text-xl font-bold shadow-sm">
              π
            </div>

            <div className="flex justify-center">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F7F7F5] border border-[#EAEAE6] text-[11px] text-[#57585A]">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    runtime.connected ? 'bg-emerald-500' : 'bg-amber-500'
                  }`}
                />
                {isBrowserPreview
                  ? `纯原生桌面工作台 · Pi ${versionText} RPC 架构`
                  : `已直连本机 Pi ${versionText} · 官方原生 RPC 管道`}
              </span>
            </div>

            <h2 className="text-[22px] font-semibold tracking-tight text-[#18181B]">
              有什么需要 Pi 帮你构建或排查？
            </h2>
            <p className="text-[13px] text-[#64666A] leading-relaxed max-w-lg mx-auto">
              零提示词魔改、零私有会话数据库。指令与多模态附件原样直达本机{' '}
              <code className="px-1.5 py-0.5 rounded-md bg-[#F6F6F4] border border-[#EAEAE6] text-[11.5px] text-[#18181B]">
                pi --mode rpc
              </code>
              ，会话树与命令行终端 100% 实时互通。
            </p>
          </div>

          {/* 2. 尚未配置模型时的精致引导卡片（一步呼出品牌小卡片设置中心） */}
          {showModelSetupCard && (
            <div className="p-4 rounded-2xl border border-[#E6E5DF] bg-[#FAF9F6] shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                  <h3 className="text-[13px] font-semibold text-[#18181B]">
                    连接你的大模型账号即可开始对话
                  </h3>
                </div>
                <p className="text-xs text-[#64666A] leading-relaxed">
                  支持 ChatGPT / Copilot / Gemini / Kimi 订阅免按量登录，或配置 Claude / DeepSeek / 本地 Ollama。
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenSettings('providers')}
                  className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl bg-[#18181B] hover:bg-[#27272A] text-white text-xs font-medium shadow-2xs transition-all cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>打开模型设置（支持订阅登录 & API Key）</span>
                  <ArrowRight className="w-3 h-3 opacity-80" />
                </button>
                {!isBrowserPreview && (
                  <button
                    type="button"
                    onClick={onRefreshModels}
                    className="h-8 px-2.5 rounded-xl bg-white hover:bg-[#F3F3F0] border border-[#E5E5E0] text-xs text-[#52525B] inline-flex items-center gap-1 transition-colors cursor-pointer"
                    title="重新加载原生 auth.json 与可用模型列表"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 3. 四大原生核心体验速览小卡片 */}
          <div className="grid grid-cols-2 gap-2.5 text-left">
            <div className="p-3.5 rounded-xl border border-[#EAEAE6] bg-[#FBFBFA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#18181B]">
                <FileDiff className="w-3.5 h-3.5 text-[#52525B]" />
                <span>原生 4 工具与行级 Diff</span>
              </div>
              <p className="text-[11px] text-[#787774] leading-relaxed">
                自动折叠读写与终端输出，对 edit 代码修改高亮红绿增删对比。
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-[#EAEAE6] bg-[#FBFBFA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#18181B]">
                <Paperclip className="w-3.5 h-3.5 text-[#52525B]" />
                <span>多维附件与 @ 工作区引用</span>
              </div>
              <p className="text-[11px] text-[#787774] leading-relaxed">
                支持拖拽文件、粘贴截图与{' '}
                <code className="px-1 py-0.5 rounded bg-white border border-[#EAEAE6] font-mono text-[10.5px] text-[#3F3F46]">
                  @
                </code>{' '}
                搜索，由 Pi 按需精准读取不爆上下文。
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-[#EAEAE6] bg-[#FBFBFA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#18181B]">
                <CornerDownRight className="w-3.5 h-3.5 text-[#52525B]" />
                <span>运行中 Steer 随时纠偏</span>
              </div>
              <p className="text-[11px] text-[#787774] leading-relaxed">
                执行中途不锁死输入框，可即时 Steer 改方向或 FollowUp 排队下一项。
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-[#EAEAE6] bg-[#FBFBFA] space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#18181B]">
                <GitFork className="w-3.5 h-3.5 text-[#52525B]" />
                <span>树状会话随时 Fork 分叉</span>
              </div>
              <p className="text-[11px] text-[#787774] leading-relaxed">
                顶栏一键展开{' '}
                <code className="px-1 py-0.5 rounded bg-white border border-[#EAEAE6] font-mono text-[10.5px] text-[#3F3F46]">
                  .jsonl
                </code>{' '}
                原生分支树，从任意历史提问节点另辟新思路。
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ========== 正常对话流渲染 ==========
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
            const { attachedPaths, bodyText } = parseAttachedFilesHeader(fullUserText);

            return (
              <div key={index} className="group flex flex-col items-end space-y-1.5">
                <div className="max-w-[85%] rounded-2xl bg-[#F4F4F1] border border-[#E6E6E2] px-4 py-3 text-[13.5px] leading-relaxed text-[#18181B] shadow-2xs">
                  {/* 图片缩略图展示 */}
                  {images.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2.5">
                      {images.map((img, i) => (
                        <img
                          key={i}
                          src={`data:${img.mimeType};base64,${img.data}`}
                          alt="附加图片"
                          className="max-h-40 rounded-xl border border-[#E5E5E0] object-contain bg-white"
                        />
                      ))}
                    </div>
                  )}

                  {/* 文件附件路径胶囊展示 */}
                  {attachedPaths.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {attachedPaths.map((p, i) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-[#E5E5E0] text-[11.5px] font-mono text-[#3F3F46]"
                          title={p}
                        >
                          <FileText className="w-3 h-3 text-[#787774] shrink-0" />
                          <span className="truncate max-w-[220px]">{p}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap break-words">{bodyText}</div>
                </div>

                {forkId && (
                  <button
                    type="button"
                    onClick={() => onForkEntry(forkId)}
                    className="opacity-0 group-hover:opacity-100 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] text-[#787774] hover:text-[#18181B] hover:bg-[#F3F3F0] transition-all cursor-pointer"
                    title="从这条提问创建新的原生会话分支（fork）"
                  >
                    <GitFork className="w-3 h-3" />
                    从此分叉
                  </button>
                )}
              </div>
            );
          }

          // 2. 助手消息（含 Thinking 块、工具调用 Diff 卡片与 Markdown 正文）
          if (msg.role === 'assistant') {
            const blocks = Array.isArray(msg.content) ? msg.content : [];
            const isStreamingThis = msg === streamingMessage;

            return (
              <div key={index} className="space-y-2">
                <div className="flex items-center gap-2 text-[11.5px] text-[#8E8E93]">
                  <span className="w-5 h-5 rounded-md bg-[#18181B] text-white inline-flex items-center justify-center font-mono text-[10px] font-bold shadow-2xs">
                    π
                  </span>
                  <span className="font-medium text-[#3F3F46]">
                    {msg.model && msg.model !== 'unknown' ? msg.model : 'Pi'}
                  </span>
                  {msg.provider && msg.provider !== 'unknown' && (
                    <span className="text-[10.5px] text-[#9B9A97] font-mono">
                      · {msg.provider}
                    </span>
                  )}
                  {isStreamingThis && (
                    <span className="inline-flex items-center gap-1 text-blue-600 font-medium animate-pulse">
                      生成中…
                    </span>
                  )}
                </div>

                <div className="pl-7 space-y-2.5">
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

                  {msg.stopReason === 'error' && msg.errorMessage && (
                    <div className="p-3.5 rounded-xl bg-red-50/80 border border-red-200/90 text-xs text-red-900 flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{msg.errorMessage}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          }

          // 3. 上下文压缩检查点卡片（compactionSummary）
          if (msg.role === 'compactionSummary') {
            return (
              <div
                key={index}
                className="p-3.5 rounded-xl border border-amber-200/80 bg-amber-50/50 text-xs text-amber-950 space-y-1"
              >
                <div className="flex items-center gap-1.5 font-medium">
                  <Minimize2 className="w-3.5 h-3.5 text-amber-700" />
                  原生上下文压缩检查点（压缩前约 {msg.tokensBefore ?? '?'} tokens）
                </div>
                <p className="text-amber-900/85 whitespace-pre-wrap leading-relaxed">
                  {msg.summary}
                </p>
              </div>
            );
          }

          // 4. 分支切换摘要卡片（branchSummary）
          if (msg.role === 'branchSummary') {
            return (
              <div
                key={index}
                className="p-3.5 rounded-xl border border-[#E6E6E2] bg-[#FAF9F7] text-xs text-[#57585A] space-y-1"
              >
                <div className="font-medium text-[#18181B]">分支切换摘要</div>
                <p className="whitespace-pre-wrap leading-relaxed">{msg.summary}</p>
              </div>
            );
          }

          // 5. 直接执行的 bashExecution 消息
          if (msg.role === 'bashExecution') {
            return (
              <div
                key={index}
                className="rounded-xl border border-[#E6E6E2] bg-[#F8F8F6] overflow-hidden text-xs shadow-2xs"
              >
                <div className="px-3.5 py-2 border-b border-[#EAEAE6] flex items-center gap-2 font-mono text-[#18181B]">
                  <Terminal className="w-3.5 h-3.5 text-amber-700" />
                  <span>$ {msg.command}</span>
                  <span className="ml-auto text-[10.5px] text-[#8E8E93]">
                    exit {msg.exitCode ?? '?'}
                  </span>
                </div>
                {msg.output && (
                  <pre className="p-3.5 font-mono text-[11.5px] overflow-x-auto max-h-48 whitespace-pre-wrap">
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
                className="px-3.5 py-2.5 rounded-xl border border-dashed border-[#D4D4CE] bg-[#FAF9F7] text-xs text-[#57585A]"
              >
                <span className="text-[10px] font-mono text-[#8E8E93] block mb-1">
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
