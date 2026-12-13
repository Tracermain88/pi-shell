/**
 * ============================================================
 * 【模块说明】纤薄紧凑型原生工具调用卡片（src/components/ToolCallCard.tsx）
 * 【设计规范】
 *   对标 Antigravity 2.0 / Cursor Agent 的纤薄单行工具条（rounded-lg border-zinc-200/80 bg-zinc-50/70）：
 *   - read / write / bash 等工具默认折叠为清爽紧凑的一行胶囊条，不打断正文阅读节奏；
 *   - edit 工具与异常卡片默认展开，清晰呈现行级红绿可视化 Diff。
 * ============================================================
 */
import React, { useEffect, useMemo, useState } from 'react';
import { diffLines } from 'diff';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Eye,
  FileDiff,
  FilePlus2,
  FileText,
  Globe,
  HelpCircle,
  Loader2,
  Search,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';

export interface ToolCallCardProps {
  /** 工具名称（如 read / write / edit / bash） */
  toolName: string;
  /** 工具调用参数对象 */
  args: Record<string, unknown>;
  /** 当前执行状态 */
  status: 'running' | 'done' | 'error';
  /** 工具执行返回文本 */
  resultText?: string;
  /** 执行耗时（毫秒） */
  durationMs?: number;
  /** 点击关联文件路径直接打开右侧文件预览 */
  onPreviewFile?: (filePath: string) => void;
}

function pickStr(args: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = args[k];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return '';
}

function getToolMeta(toolName: string): { icon: React.ReactNode; label: string } {
  switch (toolName) {
    case 'read':
      return { icon: <FileText className="w-3.5 h-3.5 text-zinc-500" />, label: '读取' };
    case 'write':
      return { icon: <FilePlus2 className="w-3.5 h-3.5 text-emerald-600" />, label: '写入' };
    case 'edit':
      return { icon: <FileDiff className="w-3.5 h-3.5 text-blue-600" />, label: '编辑' };
    case 'bash':
    case 'powershell':
      return { icon: <Terminal className="w-3.5 h-3.5 text-zinc-600" />, label: '终端' };
    case 'web_search':
      return { icon: <Search className="w-3.5 h-3.5 text-blue-600" />, label: '联网搜索' };
    case 'web_fetch':
      return { icon: <Globe className="w-3.5 h-3.5 text-sky-600" />, label: '抓取网页' };
    case 'run_subagent':
      return { icon: <Bot className="w-3.5 h-3.5 text-violet-600" />, label: '只读子代理' };
    case 'ask_question':
      return { icon: <HelpCircle className="w-3.5 h-3.5 text-zinc-700" />, label: '方案询问' };
    case 'submit_plan':
      return { icon: <ClipboardCheck className="w-3.5 h-3.5 text-amber-600" />, label: '规划审批' };
    default:
      return { icon: <Wrench className="w-3.5 h-3.5 text-zinc-500" />, label: toolName };
  }
}

export const ToolCallCard: React.FC<ToolCallCardProps> = ({
  toolName,
  args,
  status,
  resultText,
  durationMs,
  onPreviewFile,
}) => {
  const [expanded, setExpanded] = useState<boolean>(toolName === 'edit' || status === 'error');
  const meta = getToolMeta(toolName);

  // 流式执行中当工具状态从 running 变为 error 时自动展开详情，兑现“异常卡片默认展开”契约
  useEffect(() => {
    if (status === 'error') {
      setExpanded(true);
    }
  }, [status]);

  const fileTargetPath = useMemo(() => {
    if (toolName === 'read' || toolName === 'write' || toolName === 'edit') {
      return pickStr(args, ['path', 'file_path', 'filePath', 'file']);
    }
    return '';
  }, [toolName, args]);

  const summaryTarget = useMemo(() => {
    if (toolName === 'bash' || toolName === 'powershell') {
      return pickStr(args, ['command', 'cmd']);
    }
    if (toolName === 'web_search') {
      return pickStr(args, ['query']);
    }
    if (toolName === 'web_fetch') {
      return pickStr(args, ['url']);
    }
    if (toolName === 'run_subagent') {
      const role = pickStr(args, ['role']);
      const task = pickStr(args, ['task']).slice(0, 56);
      return role && task ? `${role} · ${task}` : role || task;
    }
    if (toolName === 'submit_plan') {
      return pickStr(args, ['title']);
    }
    const filePath = pickStr(args, ['path', 'file_path', 'filePath', 'file']);
    if (filePath) return filePath;
    const keys = Object.keys(args);
    return keys.length > 0 ? JSON.stringify(args).slice(0, 72) : '';
  }, [toolName, args]);

  const editDiffParts = useMemo(() => {
    if (toolName !== 'edit') return null;
    const oldText = pickStr(args, ['oldText', 'old_text', 'old_string', 'oldString']);
    const newText = pickStr(args, ['newText', 'new_text', 'new_string', 'newString']);
    if (!oldText && !newText) return null;
    return diffLines(oldText, newText);
  }, [toolName, args]);

  return (
    <div className="my-1.5 rounded-lg border border-zinc-200/80 bg-zinc-50/70 overflow-hidden">
      {/* 纤薄单行折叠胶囊头部 */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-1.5 flex items-center justify-between gap-2.5 text-left hover:bg-zinc-100/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-zinc-400 shrink-0">
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </span>
          <span className="shrink-0">{meta.icon}</span>
          <span className="text-[12px] font-medium text-zinc-700 shrink-0">{meta.label}</span>
          {summaryTarget && (
            <span className="font-mono text-[11.5px] text-zinc-500 truncate">
              {summaryTarget}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 text-[11px]">
          {fileTargetPath && onPreviewFile && (
            <span
              role="button"
              tabIndex={0}
              data-file-path={fileTargetPath}
              onClick={(e) => {
                e.stopPropagation();
                onPreviewFile(fileTargetPath);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onPreviewFile(fileTargetPath);
                }
              }}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-zinc-200/80 text-zinc-600 hover:text-zinc-900 hover:border-zinc-300 text-[10.5px] cursor-pointer transition-colors"
              title={`在右侧预览 ${fileTargetPath}`}
            >
              <Eye className="w-3 h-3" />
              <span>预览</span>
            </span>
          )}
          {typeof durationMs === 'number' && status !== 'running' && (
            <span className="text-zinc-400 tabular-nums font-mono text-[10.5px]">
              {durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`}
            </span>
          )}
          {status === 'running' && (
            <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin" />
          )}
          {status === 'done' && <Check className="w-3.5 h-3.5 text-zinc-400" />}
          {status === 'error' && <XCircle className="w-3.5 h-3.5 text-red-500" />}
        </div>
      </button>

      {/* 展开详情区域 */}
      {expanded && (
        <div className="border-t border-zinc-200/70 bg-white text-xs divide-y divide-zinc-100">
          {/* 1. edit 工具行级红绿可视化 Diff */}
          {editDiffParts && (
            <div className="py-1.5 overflow-x-auto font-mono text-[11.5px] leading-5">
              {editDiffParts.map((part, idx) => {
                const lines = part.value.replace(/\n$/, '').split('\n');
                const rowStyle = part.added
                  ? 'bg-emerald-50/75 text-emerald-950 border-l-2 border-emerald-500'
                  : part.removed
                    ? 'bg-rose-50/75 text-rose-950 border-l-2 border-rose-400'
                    : 'text-zinc-500 border-l-2 border-transparent';
                const prefix = part.added ? '+' : part.removed ? '-' : ' ';
                return (
                  <div key={idx}>
                    {lines.map((line, lIdx) => (
                      <div key={lIdx} className={`px-3 whitespace-pre ${rowStyle}`}>
                        <span className="inline-block w-4 select-none opacity-55">{prefix}</span>
                        {line}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {/* 2. 其他工具的输入参数 */}
          {!editDiffParts && Object.keys(args).length > 0 && (
            <div className="p-2.5">
              <pre className="text-[11.5px] leading-relaxed font-mono text-zinc-800 bg-zinc-50 border border-zinc-200/60 p-2 rounded-md overflow-x-auto max-h-44 whitespace-pre-wrap break-all">
                {toolName === 'bash'
                  ? pickStr(args, ['command', 'cmd'])
                  : JSON.stringify(args, null, 2)}
              </pre>
            </div>
          )}

          {/* 3. 工具执行输出 */}
          {resultText !== undefined && resultText.length > 0 && (
            <div className="p-2.5">
              <pre
                className={`text-[11.5px] leading-relaxed font-mono p-2 rounded-md overflow-x-auto max-h-56 whitespace-pre-wrap break-all ${
                  status === 'error'
                    ? 'bg-red-50/70 text-red-900 border border-red-200/70'
                    : 'bg-zinc-50 text-zinc-700 border border-zinc-200/60'
                }`}
              >
                {resultText}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
