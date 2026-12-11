/**
 * ============================================================
 * 【模块说明】Pi 原生工具调用极简卡片（ToolCallCard）
 * 【核心特色】
 *   专门针对 Pi 最核心的 4 个原生工具（read / write / edit / bash）以及任意扩展/MCP 工具
 *   提供干净可折叠的视觉呈现：
 *   - edit ：自动计算并渲染行级「红绿可视化 Diff」，让你一眼看清改了哪几行！
 *   - read ：清爽展示读取的文件路径与输出内容
 *   - write：展示新建/覆写的文件路径与写入片段预览
 *   - bash ：展示执行的命令行与等宽终端输出
 * 【配合模块】
 *   由 src/components/MessageList.tsx 渲染在助手消息内部。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import { diffLines } from 'diff';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  FilePlus2,
  FileDiff,
  Terminal,
  Wrench,
  Loader2,
  CheckCircle2,
  XCircle,
} from 'lucide-react';

interface ToolCallCardProps {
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

/** 根据工具名返回对应的图标和中文动作简称 */
function getToolMeta(toolName: string): { icon: React.ReactNode; label: string } {
  switch (toolName) {
    case 'read':
      return { icon: <FileText className="w-3.5 h-3.5 text-slate-600" />, label: '读取文件' };
    case 'write':
      return { icon: <FilePlus2 className="w-3.5 h-3.5 text-emerald-700" />, label: '写入文件' };
    case 'edit':
      return { icon: <FileDiff className="w-3.5 h-3.5 text-blue-700" />, label: '编辑修改' };
    case 'bash':
      return { icon: <Terminal className="w-3.5 h-3.5 text-amber-700" />, label: '执行命令' };
    default:
      return { icon: <Wrench className="w-3.5 h-3.5 text-slate-600" />, label: toolName };
  }
}

export const ToolCallCard: React.FC<ToolCallCardProps> = ({
  toolName,
  args,
  status,
  resultText,
  durationMs,
}) => {
  // edit 工具默认展开红绿 Diff 方便用户第一时间审查修改；其他工具默认折叠保持界面极简清爽
  const [expanded, setExpanded] = useState<boolean>(toolName === 'edit' || status === 'error');

  const meta = getToolMeta(toolName);

  // 提取展示在折叠栏一行的精简摘要（如文件路径或 bash 命令）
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
    <div className="my-2 rounded-lg border border-[#E5E5E3] bg-[#FBFbfa] overflow-hidden">
      {/* 顶部可点击折叠栏 */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#F3F3F0] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[#9B9A97] shrink-0">
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </span>
          <span className="shrink-0">{meta.icon}</span>
          <span className="text-xs font-medium text-[#1F2328] shrink-0">{meta.label}</span>
          <code className="text-[11px] text-[#57606A] truncate bg-white px-1.5 py-0.5 rounded border border-[#EAEAE6]">
            {summaryTarget || toolName}
          </code>
        </div>

        {/* 右侧状态徽章与耗时 */}
        <div className="flex items-center gap-2 shrink-0 text-[11px]">
          {typeof durationMs === 'number' && status !== 'running' && (
            <span className="text-[#9B9A97] tabular-nums">
              {durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`}
            </span>
          )}
          {status === 'running' && (
            <span className="inline-flex items-center gap-1 text-blue-600">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              运行中
            </span>
          )}
          {status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
          {status === 'error' && <XCircle className="w-3.5 h-3.5 text-red-600" />}
        </div>
      </button>

      {/* 展开详情区域 */}
      {expanded && (
        <div className="border-t border-[#E5E5E3] bg-white text-xs divide-y divide-[#EFEFED]">
          {/* 1. 如果是 edit 且拿到了新旧文本：渲染直观的红绿行级 Diff */}
          {editDiffParts && (
            <div className="p-2.5 overflow-x-auto font-mono text-[11.5px] leading-5 bg-[#FAFAFA]">
              {editDiffParts.map((part, idx) => {
                const lines = part.value.replace(/\n$/, '').split('\n');
                const rowStyle = part.added
                  ? 'bg-emerald-50 text-emerald-900'
                  : part.removed
                    ? 'bg-red-50 text-red-900'
                    : 'text-[#57606A]';
                const prefix = part.added ? '+' : part.removed ? '-' : ' ';
                return (
                  <div key={idx}>
                    {lines.map((line, lIdx) => (
                      <div key={lIdx} className={`px-2 whitespace-pre ${rowStyle}`}>
                        <span className="inline-block w-4 select-none opacity-60">{prefix}</span>
                        {line}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}

          {/* 2. 非 edit 或没有 old/new 参数时，展示精简参数块 */}
          {!editDiffParts && Object.keys(args).length > 0 && (
            <div className="p-2.5">
              <div className="text-[10px] font-medium text-[#9B9A97] mb-1">输入参数</div>
              <pre className="text-[11px] leading-relaxed text-[#24292F] bg-[#F7F7F5] p-2 rounded overflow-x-auto max-h-48 whitespace-pre-wrap break-all">
                {toolName === 'bash'
                  ? pickStr(args, ['command', 'cmd'])
                  : JSON.stringify(args, null, 2)}
              </pre>
            </div>
          )}

          {/* 3. 工具执行结果输出 */}
          {resultText !== undefined && resultText.length > 0 && (
            <div className="p-2.5">
              <div className="text-[10px] font-medium text-[#9B9A97] mb-1">
                {status === 'error' ? '错误输出' : '执行输出'}
              </div>
              <pre
                className={`text-[11px] leading-relaxed p-2 rounded overflow-x-auto max-h-60 whitespace-pre-wrap break-all ${
                  status === 'error'
                    ? 'bg-red-50 text-red-800 border border-red-100'
                    : 'bg-[#F7F7F5] text-[#24292F]'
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
