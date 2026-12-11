/**
 * ============================================================
 * 【模块说明】Pi 原生工具调用极简卡片（src/components/ToolCallCard.tsx）
 * 【核心特色】
 *   专门针对 Pi 最核心的 4 个原生工具（read / write / edit / bash）以及任意扩展/MCP 工具
 *   提供 Linear / GitHub Code Review 级别的精致可折叠卡片：
 *   - edit ：默认展开并自动计算行级「红绿可视化 Diff」，左缘带细腻色条，一眼看清每一行增删；
 *   - read / write / bash ：默认收起为单行清爽胶囊，点击即可展开查看完整命令与终端返回。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import { diffLines } from 'diff';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileDiff,
  FilePlus2,
  FileText,
  Loader2,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';

export interface ToolCallCardProps {
  /** 工具名称（如 read / write / edit / bash / mcp__xxx） */
  toolName: string;
  /** 工具调用参数对象 */
  args: Record<string, unknown>;
  /** 工具当前状态 */
  status: 'running' | 'done' | 'error';
  /** 工具执行返回文本（若已返回） */
  resultText?: string;
  /** 执行耗时（毫秒） */
  durationMs?: number;
}

/** 从参数对象中安全读取字符串字段 */
function pickStr(args: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = args[k];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return '';
}

/** 根据工具名返回对应的细腻色彩图标和中文动作简称 */
function getToolMeta(toolName: string): { icon: React.ReactNode; label: string } {
  switch (toolName) {
    case 'read':
      return { icon: <FileText className="w-3.5 h-3.5 text-[#52525B]" />, label: '读取文件' };
    case 'write':
      return { icon: <FilePlus2 className="w-3.5 h-3.5 text-emerald-700" />, label: '写入文件' };
    case 'edit':
      return { icon: <FileDiff className="w-3.5 h-3.5 text-blue-600" />, label: '编辑修改' };
    case 'bash':
      return { icon: <Terminal className="w-3.5 h-3.5 text-amber-700" />, label: '执行命令' };
    default:
      return { icon: <Wrench className="w-3.5 h-3.5 text-[#52525B]" />, label: toolName };
  }
}

export const ToolCallCard: React.FC<ToolCallCardProps> = ({
  toolName,
  args,
  status,
  resultText,
  durationMs,
}) => {
  // edit 工具与报错卡片默认展开，其他工具默认折叠保持主对话流清爽呼吸感
  const [expanded, setExpanded] = useState<boolean>(toolName === 'edit' || status === 'error');

  const meta = getToolMeta(toolName);

  // 提取展示在折叠栏单行的精简摘要（如文件路径或 bash 命令行）
  const summaryTarget = useMemo(() => {
    if (toolName === 'bash') {
      return pickStr(args, ['command', 'cmd']);
    }
    const filePath = pickStr(args, ['path', 'file_path', 'filePath', 'file']);
    if (filePath) return filePath;
    const keys = Object.keys(args);
    return keys.length > 0 ? JSON.stringify(args).slice(0, 72) : '';
  }, [toolName, args]);

  // 针对 edit 工具提取旧文本与新文本，计算精准行级红绿 Diff
  const editDiffParts = useMemo(() => {
    if (toolName !== 'edit') return null;
    const oldText = pickStr(args, ['oldText', 'old_text', 'old_string', 'oldString']);
    const newText = pickStr(args, ['newText', 'new_text', 'new_string', 'newString']);
    if (!oldText && !newText) return null;
    return diffLines(oldText, newText);
  }, [toolName, args]);

  return (
    <div className="my-2 rounded-xl border border-[#E6E6E2] bg-[#FAF9F7] shadow-2xs overflow-hidden">
      {/* 顶部可点击折叠摘要条 */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left hover:bg-[#F2F2EE] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[#8E8E93] shrink-0">
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </span>
          <span className="shrink-0">{meta.icon}</span>
          <span className="text-xs font-medium text-[#18181B] shrink-0">{meta.label}</span>
          <code className="text-[11px] text-[#52525B] truncate bg-white px-2 py-0.5 rounded-md border border-[#EAEAE6]">
            {summaryTarget || toolName}
          </code>
        </div>

        {/* 右侧状态徽章与耗时 */}
        <div className="flex items-center gap-2 shrink-0 text-[11px]">
          {typeof durationMs === 'number' && status !== 'running' && (
            <span className="text-[#8E8E93] tabular-nums font-mono text-[10.5px]">
              {durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`}
            </span>
          )}
          {status === 'running' && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[10.5px] font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              运行中
            </span>
          )}
          {status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
          {status === 'error' && <XCircle className="w-3.5 h-3.5 text-red-600" />}
        </div>
      </button>

      {/* 展开详情区域 */}
      {expanded && (
        <div className="border-t border-[#EAEAE6] bg-white text-xs divide-y divide-[#F0F0EC]">
          {/* 1. edit 工具行级红绿可视化 Diff */}
          {editDiffParts && (
            <div className="py-2 overflow-x-auto font-mono text-[11.5px] leading-5 bg-[#FCFCFB]">
              {editDiffParts.map((part, idx) => {
                const lines = part.value.replace(/\n$/, '').split('\n');
                const rowStyle = part.added
                  ? 'bg-emerald-50/80 text-emerald-950 border-l-2 border-emerald-500'
                  : part.removed
                    ? 'bg-rose-50/80 text-rose-950 border-l-2 border-rose-400'
                    : 'text-[#64666A] border-l-2 border-transparent';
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

          {/* 2. 其他工具的输入参数块 */}
          {!editDiffParts && Object.keys(args).length > 0 && (
            <div className="p-3">
              <div className="text-[10px] font-medium uppercase tracking-wider text-[#8E8E93] mb-1.5">
                输入参数
              </div>
              <pre className="text-[11.5px] leading-relaxed text-[#18181B] bg-[#F8F8F6] border border-[#EFEFED] p-2.5 rounded-lg overflow-x-auto max-h-48 whitespace-pre-wrap break-all">
                {toolName === 'bash'
                  ? pickStr(args, ['command', 'cmd'])
                  : JSON.stringify(args, null, 2)}
              </pre>
            </div>
          )}

          {/* 3. 工具执行结果输出 */}
          {resultText !== undefined && resultText.length > 0 && (
            <div className="p-3">
              <div className="text-[10px] font-medium uppercase tracking-wider text-[#8E8E93] mb-1.5">
                {status === 'error' ? '异常输出' : '执行结果'}
              </div>
              <pre
                className={`text-[11.5px] leading-relaxed p-2.5 rounded-lg overflow-x-auto max-h-60 whitespace-pre-wrap break-all ${
                  status === 'error'
                    ? 'bg-red-50/80 text-red-900 border border-red-200/80'
                    : 'bg-[#F8F8F6] text-[#27272A] border border-[#EFEFED]'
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
