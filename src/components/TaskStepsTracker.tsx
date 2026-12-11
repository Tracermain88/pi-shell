/**
 * ============================================================
 * 【模块说明】复杂任务步骤流程灯组件（src/components/TaskStepsTracker.tsx）
 * 【专业术语】Task Steps / Execution Checklist（实时步骤进度清单）
 * 【零侵入设计原则】
 *   1. 平时简单单轮聊天时完全不渲染（零视觉干扰）；
 *   2. 仅当当前轮次属于“复杂多步骤任务”时自动浮现在对话框上方：
 *      - 通道 A：自动识别模型自然输出的标准 Markdown 任务清单（- [x] / - [ ]）；
 *      - 通道 B：自动追踪 Pi 连续调用的多个工具执行步骤（>= 2 步，如 read -> edit -> bash），
 *        实时亮起状态灯（待办灰圈 / 进行中旋转蓝灯 / 已完成绿勾 / 异常红标）。
 *   3. 支持一键展开/折叠查看每步明细或手动收起隐藏。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Loader2,
  X,
  XCircle,
} from 'lucide-react';
import type { LiveToolExecution, PiAgentMessage, PiToolCallContent } from '../types/pi';

export interface DerivedTaskStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
}

interface TaskStepsTrackerProps {
  /** 当前会话全部消息 */
  messages: PiAgentMessage[];
  /** 当前流式生成中的助手消息 */
  streamingMessage: PiAgentMessage | null;
  /** 实时工具执行状态字典 */
  liveTools: Record<string, LiveToolExecution>;
  /** 是否正处于运行中 */
  isStreaming: boolean;
}

/** 将原生工具名与参数翻译为简短直观的中文步骤描述 */
export function describeToolStep(toolName: string, args: Record<string, unknown>): string {
  const rawPath =
    (typeof args.path === 'string' && args.path) ||
    (typeof args.file_path === 'string' && args.file_path) ||
    (typeof args.filePath === 'string' && args.filePath) ||
    (typeof args.file === 'string' && args.file) ||
    '';
  const shortFile = rawPath ? rawPath.replace(/\\/g, '/').split('/').pop() || rawPath : '';

  if (toolName === 'read') return shortFile ? `读取 ${shortFile}` : '读取文件内容';
  if (toolName === 'edit') return shortFile ? `修改 ${shortFile}` : '编辑文件代码';
  if (toolName === 'write') return shortFile ? `写入 ${shortFile}` : '创建或覆写文件';
  if (toolName === 'bash' || toolName === 'powershell') {
    const cmd =
      (typeof args.command === 'string' && args.command) ||
      (typeof args.cmd === 'string' && args.cmd) ||
      '';
    const briefCmd = cmd.trim().replace(/\s+/g, ' ').slice(0, 32);
    return briefCmd ? `运行 ${briefCmd}${cmd.trim().length > 32 ? '…' : ''}` : '执行终端命令';
  }
  if (toolName === 'grep' || toolName === 'find' || toolName === 'ls') {
    return shortFile ? `检索 ${shortFile}` : '检索工作区文件';
  }
  return `调用 ${toolName}`;
}

/** 从一段 Markdown 文本中提取显式勾选任务清单（至少 2 条才视为任务步骤） */
function extractMarkdownChecklist(text: string): DerivedTaskStep[] {
  const steps: DerivedTaskStep[] = [];
  const regex = /^(?:\s*(?:[-*+]|\d+\.))\s+\[([ xX~])\]\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    const mark = match[1];
    const title = match[2].trim().replace(/\*\*/g, '');
    if (!title) continue;
    steps.push({
      id: `md-step-${idx++}`,
      title: title.slice(0, 64),
      status: mark === 'x' || mark === 'X' ? 'done' : mark === '~' ? 'in_progress' : 'pending',
    });
  }

  return steps.length >= 2 ? steps : [];
}

export const TaskStepsTracker: React.FC<TaskStepsTrackerProps> = ({
  messages,
  streamingMessage,
  liveTools,
  isStreaming,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [dismissedTurnKey, setDismissedTurnKey] = useState<string>('');

  // 找到自最后一条用户提问以来的全部助手回复，作为当前任务的观察窗口
  const { turnKey, steps } = useMemo(() => {
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx < 0) {
      return { turnKey: '', steps: [] as DerivedTaskStep[] };
    }

    const key = `turn-${lastUserIdx}-${messages[lastUserIdx].timestamp || 0}`;
    const turnMessages = messages.slice(lastUserIdx + 1);
    if (streamingMessage) {
      turnMessages.push(streamingMessage);
    }

    // 建好本轮 toolResult 索引表
    const resultMap = new Map<string, { isError: boolean }>();
    for (const m of turnMessages) {
      if (m.role === 'toolResult' && m.toolCallId) {
        resultMap.set(m.toolCallId, { isError: Boolean(m.isError) });
      }
    }

    // 通道 A：先检查助手最新正文/思考里有没有标准的 Markdown 任务清单
    let latestMarkdownText = '';
    const toolSteps: DerivedTaskStep[] = [];
    const seenToolIds = new Set<string>();

    for (const m of turnMessages) {
      if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
      for (const block of m.content) {
        if (block.type === 'text' && block.text) {
          latestMarkdownText += `\n${block.text}`;
        } else if (block.type === 'toolCall') {
          const tc = block as PiToolCallContent;
          if (seenToolIds.has(tc.id)) continue;
          seenToolIds.add(tc.id);

          const live = liveTools[tc.id];
          const persisted = resultMap.get(tc.id);
          let status: DerivedTaskStep['status'] = 'done';
          if (live) {
            status =
              live.status === 'running'
                ? 'in_progress'
                : live.status === 'error'
                  ? 'failed'
                  : 'done';
          } else if (persisted) {
            status = persisted.isError ? 'failed' : 'done';
          } else if (isStreaming) {
            status = 'in_progress';
          }

          toolSteps.push({
            id: tc.id,
            title: describeToolStep(tc.name, tc.arguments || {}),
            status,
          });
        }
      }
    }

    const mdSteps = extractMarkdownChecklist(latestMarkdownText);
    if (mdSteps.length >= 2) {
      // 若正在运行中，把第一条 pending 自动点亮为进行中蓝灯
      if (isStreaming && !mdSteps.some((s) => s.status === 'in_progress')) {
        const firstPending = mdSteps.find((s) => s.status === 'pending');
        if (firstPending) firstPending.status = 'in_progress';
      }
      return { turnKey: key, steps: mdSteps };
    }

    // 通道 B：多步骤工具执行流程轨（至少 2 步才出现，避免简单问答打扰）
    if (toolSteps.length >= 2) {
      return { turnKey: key, steps: toolSteps };
    }

    return { turnKey: key, steps: [] as DerivedTaskStep[] };
  }, [messages, streamingMessage, liveTools, isStreaming]);

  if (steps.length < 2 || dismissedTurnKey === turnKey) {
    return null;
  }

  const doneCount = steps.filter((s) => s.status === 'done').length;
  const activeStep =
    steps.find((s) => s.status === 'in_progress') ||
    steps.find((s) => s.status === 'pending') ||
    steps[steps.length - 1];
  const allDone = doneCount === steps.length && !isStreaming;

  return (
    <div className="mb-2 rounded-xl border border-zinc-200/85 bg-[#FAFAFA] overflow-hidden transition-all select-none">
      {/* 顶部紧凑单行流程灯概览条 */}
      <div className="px-3 py-1.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
        >
          {allDone ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          ) : isStreaming ? (
            <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
          )}

          <span className="text-[11.5px] font-medium text-zinc-800 shrink-0 tabular-nums">
            步骤 {doneCount}/{steps.length}
          </span>

          {activeStep && (
            <span className="text-[11.5px] text-zinc-500 truncate">
              · {allDone ? '全部步骤已完成' : activeStep.title}
            </span>
          )}
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-700 hover:bg-zinc-200/50 cursor-pointer"
            title={expanded ? '收起步骤列表' : '展开全部步骤'}
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setDismissedTurnKey(turnKey)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-700 hover:bg-zinc-200/50 cursor-pointer"
            title="隐藏本次步骤提示"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* 展开后的完整步骤状态灯清单 */}
      {expanded && (
        <div className="px-3 pb-2.5 pt-1 border-t border-zinc-200/60 bg-white space-y-1.5 max-h-44 overflow-y-auto">
          {steps.map((step) => (
            <div key={step.id} className="flex items-center gap-2 text-[12px]">
              {step.status === 'done' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              )}
              {step.status === 'in_progress' && (
                <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
              )}
              {step.status === 'failed' && (
                <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
              )}
              {step.status === 'pending' && (
                <Circle className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              )}
              <span
                className={`truncate ${
                  step.status === 'done'
                    ? 'text-zinc-500'
                    : step.status === 'in_progress'
                      ? 'text-zinc-900 font-medium'
                      : step.status === 'failed'
                        ? 'text-red-700'
                        : 'text-zinc-400'
                }`}
              >
                {step.title}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
