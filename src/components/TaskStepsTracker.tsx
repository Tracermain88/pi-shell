/**
 * ============================================================
 * 【模块说明】复杂任务拆解进度面板（src/components/TaskStepsTracker.tsx）
 * 【专业术语】Task Plan / Execution Checklist（高层任务拆解清单）
 * 【核心原则 — 彻底与底层工具调用解耦】
 *   1. 绝不拿 read/bash/mcp 等底层工具调用充数（那些归右上角「执行轨迹」面板负责）；
 *   2. 仅展示模型真正拆解出的高层阶段目标：
 *      - 通道 A（首选）：模型调用 Pi 原生扩展工具 `update_steps`（兼容 `update_plan` / `todo_write`）
 *        提交的结构化阶段列表（待办 / 进行中 / 已完成 / 跳过 / 失败）；
 *      - 通道 B（补充）：模型在正文中主动列出的标准 Markdown 勾选任务清单（- [ ] / - [x]，>=2 项）。
 *   3. 简单对话与单步操作完全隐藏（零视觉噪音），复杂任务出现时呈现清爽的进度条与阶段灯。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ListChecks,
  Loader2,
  MinusCircle,
  X,
  XCircle,
} from 'lucide-react';
import type { LiveToolExecution, PiAgentMessage, PiToolCallContent } from '../types/pi';
import { normalizeDisplayPath } from '../utils/sessionTraceBuilder';

export interface DerivedTaskStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';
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

/** 供 MessageList 实时焦点（Live Focus）使用：把正在执行的底层工具名翻译为简短人话 */
export function describeToolStep(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'agy_tool') {
    const innerTool = String(args.tool || '');
    const innerInput =
      args.input && typeof args.input === 'object'
        ? (args.input as Record<string, unknown>)
        : {};
    const kind = String(args.kind || '');
    const title = String(args.title || '');
    const pathHint = String(args.path || '');
    const lowerTool = innerTool.toLowerCase();
    const rawPathRaw =
      (typeof innerInput.Path === 'string' && innerInput.Path) ||
      (typeof innerInput.AbsolutePath === 'string' && innerInput.AbsolutePath) ||
      (typeof innerInput.path === 'string' && innerInput.path) ||
      (typeof innerInput.file_path === 'string' && innerInput.file_path) ||
      (typeof innerInput.FilePath === 'string' && innerInput.FilePath) ||
      (typeof innerInput.TargetFile === 'string' && innerInput.TargetFile) ||
      (typeof innerInput.File === 'string' && innerInput.File) ||
      (typeof innerInput.DirectoryPath === 'string' && innerInput.DirectoryPath) ||
      (typeof innerInput.SearchDirectory === 'string' && innerInput.SearchDirectory) ||
      pathHint;
    const rawPath = normalizeDisplayPath(rawPathRaw);
    const shortFile = rawPath
      ? rawPath.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || rawPath
      : '';
    const cmd =
      (typeof innerInput.CommandLine === 'string' && innerInput.CommandLine) ||
      (typeof innerInput.command === 'string' && innerInput.command) ||
      (typeof innerInput.Command === 'string' && innerInput.Command) ||
      '';
    const briefCmd = cmd.trim().replace(/\s+/g, ' ').slice(0, 32);
    const query =
      (typeof innerInput.Query === 'string' && innerInput.Query) ||
      (typeof innerInput.query === 'string' && innerInput.query) ||
      (typeof innerInput.Pattern === 'string' && innerInput.Pattern) ||
      (typeof innerInput.pattern === 'string' && innerInput.pattern) ||
      '';
    const url =
      (typeof innerInput.Url === 'string' && innerInput.Url) ||
      (typeof innerInput.URL === 'string' && innerInput.URL) ||
      (typeof innerInput.url === 'string' && innerInput.url) ||
      '';

    if (lowerTool === 'invoke_subagent' || lowerTool === 'browser_subagent') {
      return title ? `AGY · 子代理 ${title}` : 'AGY · 委派子代理';
    }
    if (lowerTool === 'search_web') {
      const q = query.slice(0, 28);
      return q ? `AGY · 联网搜索「${q}」` : 'AGY · 联网搜索';
    }
    if (
      lowerTool === 'read_url_content' ||
      lowerTool === 'open_browser_url' ||
      lowerTool.startsWith('browser_')
    ) {
      const shortUrl = url.replace(/^https?:\/\//i, '').slice(0, 32);
      return shortUrl ? `AGY · 打开网页 ${shortUrl}` : 'AGY · 网页/浏览器';
    }
    if (
      lowerTool === 'read_file' ||
      lowerTool === 'view_file' ||
      lowerTool === 'view_file_outline' ||
      lowerTool === 'view_code_item'
    ) {
      return shortFile ? `AGY · 读取 ${shortFile}` : 'AGY · 读取文件';
    }
    if (
      lowerTool === 'write_to_file' ||
      lowerTool === 'write_file' ||
      lowerTool === 'write'
    ) {
      return shortFile ? `AGY · 写入 ${shortFile}` : 'AGY · 写入文件';
    }
    if (
      lowerTool === 'replace_file_content' ||
      lowerTool === 'multi_replace_file_content' ||
      lowerTool === 'edit_file' ||
      lowerTool === 'edit' ||
      lowerTool === 'sed_file'
    ) {
      return shortFile ? `AGY · 编辑 ${shortFile}` : 'AGY · 编辑文件';
    }
    if (
      lowerTool === 'run_command' ||
      lowerTool === 'send_command_input' ||
      lowerTool === 'command_status'
    ) {
      return briefCmd
        ? `AGY · 终端 ${briefCmd}${cmd.trim().length > 32 ? '…' : ''}`
        : 'AGY · 终端';
    }
    if (
      lowerTool === 'grep_search' ||
      lowerTool === 'find_by_name' ||
      lowerTool === 'list_dir'
    ) {
      const q = query.slice(0, 28);
      if (q) return `AGY · 检索 ${q}`;
      return shortFile ? `AGY · 检索 ${shortFile}` : 'AGY · 检索文件';
    }
    if (kind === 'read') {
      return shortFile ? `AGY · 读取 ${shortFile}` : 'AGY · 读取文件';
    }
    if (kind === 'write') {
      return shortFile ? `AGY · 写入 ${shortFile}` : 'AGY · 写入文件';
    }
    if (kind === 'edit') {
      return shortFile ? `AGY · 编辑 ${shortFile}` : 'AGY · 编辑文件';
    }
    if (kind === 'execute') {
      return briefCmd
        ? `AGY · 终端 ${briefCmd}${cmd.trim().length > 32 ? '…' : ''}`
        : 'AGY · 终端';
    }
    if (kind === 'search') {
      const q = query.slice(0, 28);
      if (q) return `AGY · 检索 ${q}`;
      return shortFile ? `AGY · 检索 ${shortFile}` : 'AGY · 检索文件';
    }
    if (kind === 'web' || kind === 'fetch') {
      const shortUrl = url.replace(/^https?:\/\//i, '').slice(0, 32);
      return shortUrl ? `AGY · 打开网页 ${shortUrl}` : 'AGY · 网页/抓取';
    }
    return `AGY · ${title || innerTool || '工具调用'}`;
  }
  if (toolName === 'update_steps' || toolName === 'update_plan') {
    return '更新任务拆解清单';
  }
  if (toolName === 'ask_question') return '等待你的方案选择确认';
  if (toolName === 'submit_plan') return '提交规划方案等待批准';
  if (toolName === 'web_search') {
    const q = typeof args.query === 'string' ? args.query.slice(0, 28) : '';
    return q ? `联网搜索「${q}」` : '联网搜索资料';
  }
  if (toolName === 'web_fetch') {
    const u = typeof args.url === 'string' ? args.url.replace(/^https?:\/\//i, '').slice(0, 32) : '';
    return u ? `抓取网页正文 ${u}` : '抓取纯净网页正文';
  }
  if (toolName === 'run_subagent') {
    const role = typeof args.role === 'string' ? args.role : '只读调研员';
    return `委派子代理 · ${role}`;
  }
  if (toolName === 'builtin_browser_open') return '在右侧内置浏览器打开页面';
  if (toolName === 'builtin_browser_eval') return '在内置浏览器执行交互脚本';
  if (toolName === 'builtin_browser_screenshot') return '截取右侧内置浏览器画面';
  if (toolName === 'builtin_browser_console') return '检查内置浏览器控制台';
  if (toolName === 'builtin_browser_close') return '关闭右侧内置浏览器';
  if (toolName === 'tool_search') {
    return '按需检索扩展工具';
  }
  if (toolName === 'codemode') {
    return '执行组合工具脚本';
  }
  if (toolName.startsWith('mcp__')) {
    const parts = toolName.slice(5).split('__');
    const server = parts[0] || 'MCP';
    const action = parts[1] || '';
    if (action.includes('navigate')) return `浏览器打开网页 (${server})`;
    if (action.includes('screenshot')) return `浏览器截图验收 (${server})`;
    if (action.includes('snapshot')) return `读取页面结构 (${server})`;
    if (action.includes('console')) return `检查页面控制台 (${server})`;
    return `调用 ${server} 能力`;
  }

  const rawPathRaw =
    (typeof args.path === 'string' && args.path) ||
    (typeof args.file_path === 'string' && args.file_path) ||
    (typeof args.filePath === 'string' && args.filePath) ||
    (typeof args.file === 'string' && args.file) ||
    (typeof args.FilePath === 'string' && args.FilePath) ||
    (typeof args.TargetFile === 'string' && args.TargetFile) ||
    (typeof args.File === 'string' && args.File) ||
    (typeof args.DirectoryPath === 'string' && args.DirectoryPath) ||
    (typeof args.SearchDirectory === 'string' && args.SearchDirectory) ||
    '';
  const rawPath = normalizeDisplayPath(rawPathRaw);
  const shortFile = rawPath
    ? rawPath.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || rawPath
    : '';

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

/** 规范化阶段状态枚举 */
function normalizePlanStatus(raw: unknown): DerivedTaskStep['status'] {
  const s = String(raw || '').toLowerCase();
  if (s === 'done' || s === 'completed') return 'done';
  if (s === 'in_progress' || s === 'running' || s === 'active') return 'in_progress';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'skipped' || s === 'cancelled') return 'skipped';
  return 'pending';
}

/** 从 update_steps / update_plan 工具参数中解析高层任务阶段清单 */
function extractStepsFromToolArgs(args: Record<string, unknown>): DerivedTaskStep[] {
  const rawList = Array.isArray(args.steps)
    ? args.steps
    : Array.isArray(args.plan)
      ? args.plan
      : Array.isArray(args.todos)
        ? args.todos
        : null;
  if (!rawList) return [];

  const list: DerivedTaskStep[] = [];
  rawList.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const title = String(rec.title || rec.step || rec.content || rec.text || '').trim();
    if (!title) return;
    list.push({
      id: `plan-step-${idx}`,
      title: title.slice(0, 80),
      status: normalizePlanStatus(rec.status),
    });
  });
  return list;
}

/** 从一段 Markdown 文本中提取显式勾选任务清单（至少 2 条才视为任务拆解） */
function extractMarkdownChecklist(text: string): DerivedTaskStep[] {
  const steps: DerivedTaskStep[] = [];
  const regex = /^(?:\s*(?:[-*+]|\d+\.))\s+\[([ xX~-])\]\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    const mark = match[1];
    const title = match[2].trim().replace(/\*\*/g, '');
    if (!title) continue;
    steps.push({
      id: `md-step-${idx++}`,
      title: title.slice(0, 72),
      status:
        mark === 'x' || mark === 'X'
          ? 'done'
          : mark === '~'
            ? 'in_progress'
            : mark === '-'
              ? 'skipped'
              : 'pending',
    });
  }

  return steps.length >= 2 ? steps : [];
}

const PLAN_TOOL_NAMES = new Set(['update_steps', 'update_plan', 'todo_write']);

export const TaskStepsTracker: React.FC<TaskStepsTrackerProps> = ({
  messages,
  streamingMessage,
  liveTools,
  isStreaming,
}) => {
  // 默认展开查看拆解好的阶段清单，用户点击后可折叠为单行
  const [expanded, setExpanded] = useState(true);
  const [dismissedTurnKey, setDismissedTurnKey] = useState<string>('');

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

    // 通道 A：提取本轮最新一次 `update_steps` 高层任务拆解清单
    let latestPlanSteps: DerivedTaskStep[] = [];
    let latestMarkdownText = '';

    for (const m of turnMessages) {
      if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
      for (const block of m.content) {
        if (block.type === 'text' && block.text) {
          latestMarkdownText += `\n${block.text}`;
        } else if (block.type === 'toolCall') {
          const tc = block as PiToolCallContent;
          if (PLAN_TOOL_NAMES.has(tc.name)) {
            const liveArgs = liveTools[tc.id]?.args;
            const parsed = extractStepsFromToolArgs(liveArgs || tc.arguments || {});
            if (parsed.length > 0) {
              latestPlanSteps = parsed;
            }
          }
        }
      }
    }

    if (latestPlanSteps.length >= 2) {
      return { turnKey: key, steps: latestPlanSteps };
    }

    // 通道 B：若未调用 update_steps，但模型在正文中输出了规范的 Markdown 任务清单
    const mdSteps = extractMarkdownChecklist(latestMarkdownText);
    if (mdSteps.length >= 2) {
      if (isStreaming && !mdSteps.some((s) => s.status === 'in_progress')) {
        const firstPending = mdSteps.find((s) => s.status === 'pending');
        if (firstPending) firstPending.status = 'in_progress';
      }
      return { turnKey: key, steps: mdSteps };
    }

    // 绝不回退拿底层工具调用充数——没有高层任务拆解时保持完全隐藏
    return { turnKey: key, steps: [] as DerivedTaskStep[] };
  }, [messages, streamingMessage, liveTools, isStreaming]);

  if (steps.length < 2 || dismissedTurnKey === turnKey) {
    return null;
  }

  const doneCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const progressPct = Math.round((doneCount / steps.length) * 100);
  const activeStep =
    steps.find((s) => s.status === 'in_progress') ||
    steps.find((s) => s.status === 'pending') ||
    steps[steps.length - 1];
  const allDone = doneCount === steps.length && !isStreaming;

  return (
    <div className="mb-2 rounded-xl border border-[#E6E6E8] bg-white shadow-[0_1px_4px_rgba(0,0,0,0.03)] overflow-hidden transition-all select-none">
      {/* 顶部紧凑单行任务计划概览条 */}
      <div className="px-3 py-2 bg-[#FAFAFA] flex items-center justify-between gap-2">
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
            <ListChecks className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
          )}

          <span className="text-[12px] font-medium text-zinc-900 shrink-0 tabular-nums">
            任务计划 {doneCount}/{steps.length}
          </span>

          {activeStep && (
            <span className="text-[11.5px] text-zinc-500 truncate">
              · {allDone ? '全部阶段已完成' : activeStep.title}
            </span>
          )}
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-700 hover:bg-zinc-200/50 cursor-pointer"
            title={expanded ? '收起任务拆解' : '展开任务拆解'}
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setDismissedTurnKey(turnKey)}
            className="p-1 rounded text-zinc-400 hover:text-zinc-700 hover:bg-zinc-200/50 cursor-pointer"
            title="隐藏任务计划"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* 极细 2px 进度条 */}
      <div className="h-[2px] w-full bg-zinc-100">
        <div
          style={{ width: `${progressPct}%` }}
          className={`h-full transition-all duration-300 ${
            allDone ? 'bg-emerald-500' : 'bg-zinc-800'
          }`}
        />
      </div>

      {/* 展开后的高层任务拆解列表 */}
      {expanded && (
        <div className="px-3.5 py-2.5 bg-white space-y-1.5 max-h-48 overflow-y-auto">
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
              {step.status === 'skipped' && (
                <MinusCircle className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              )}
              {step.status === 'pending' && (
                <Circle className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
              )}
              <span
                className={`truncate ${
                  step.status === 'done' || step.status === 'skipped'
                    ? 'text-zinc-400 line-through'
                    : step.status === 'in_progress'
                      ? 'text-zinc-900 font-medium'
                      : step.status === 'failed'
                        ? 'text-red-600'
                        : 'text-zinc-600'
                }`}
                title={step.title}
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
