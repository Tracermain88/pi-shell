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
import { normalizeDisplayPath } from '../utils/sessionTraceBuilder';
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

interface AgyEditPair {
  oldText: string;
  newText: string;
}

const EDIT_PAIR_OLD_KEYS = [
  'TargetContent',
  'Target',
  'oldText',
  'old_text',
  'old_string',
  'oldString',
];
const EDIT_PAIR_NEW_KEYS = [
  'ReplacementContent',
  'Replacement',
  'newText',
  'new_text',
  'new_string',
  'newString',
];
const DIRECT_EDIT_TOOL_NAMES = new Set([
  'edit',
  'replace_file_content',
  'multi_replace_file_content',
  'edit_file',
  'sed_file',
]);
const DIRECTORY_TOOL_NAMES = new Set(['list_dir', 'find_by_name', 'grep_search']);
const MAX_CARD_DIFF_LINES = 1200;

function countTextLines(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

function pickEditPairFromRecord(rec: Record<string, unknown>): AgyEditPair | null {
  const oldText = pickStr(rec, EDIT_PAIR_OLD_KEYS);
  const newText = pickStr(rec, EDIT_PAIR_NEW_KEYS);
  if (!oldText && !newText) return null;
  return { oldText, newText };
}

/** 提取单段/多段编辑替换对（兼容 ReplacementChunks / Edits / edits 与 Target / old 字段） */
function extractEditPairsFromArgs(source: Record<string, unknown>): AgyEditPair[] {
  for (const key of ['ReplacementChunks', 'Edits', 'edits']) {
    const rawList = source[key];
    if (!Array.isArray(rawList)) continue;
    const pairs: AgyEditPair[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const pair = pickEditPairFromRecord(item as Record<string, unknown>);
      if (pair) pairs.push(pair);
    }
    if (pairs.length > 0) return pairs;
  }
  const single = pickEditPairFromRecord(source);
  return single ? [single] : [];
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

type AgyDisplayType =
  | 'read'
  | 'write'
  | 'edit'
  | 'terminal'
  | 'search'
  | 'web_search'
  | 'web'
  | 'subagent'
  | 'fallback';

interface UnwrappedAgyTool {
  isAgy: boolean;
  innerTool: string;
  innerInput: Record<string, unknown>;
  kind: string;
  title: string;
  pathHint: string;
  displayType: AgyDisplayType;
  label: string;
  filePath: string;
  /** 路径是否仅来源于目录字段（DirectoryPath / SearchDirectory），严禁触发文件预览 */
  pathFromDirectoryField: boolean;
  command: string;
  query: string;
  url: string;
  oldText: string;
  newText: string;
  editPairs: AgyEditPair[];
}

function pickAgyPathInfo(
  innerInput: Record<string, unknown>,
  pathHint: string
): { path: string; fromDirectoryField: boolean } {
  const filePath = pickStr(innerInput, [
    'Path',
    'AbsolutePath',
    'path',
    'file_path',
    'FilePath',
    'TargetFile',
    'File',
  ]);
  if (filePath) {
    return { path: normalizeDisplayPath(filePath), fromDirectoryField: false };
  }
  const directoryPath = pickStr(innerInput, ['DirectoryPath', 'SearchDirectory']);
  if (directoryPath) {
    return { path: normalizeDisplayPath(directoryPath), fromDirectoryField: true };
  }
  return { path: normalizeDisplayPath(pathHint), fromDirectoryField: false };
}

/** 被动解包 Antigravity (`agy_tool`) 调用；其他工具原样返回空壳 */
export function unwrapAgyTool(
  toolName: string,
  args: Record<string, unknown>
): UnwrappedAgyTool {
  if (toolName !== 'agy_tool') {
    return {
      isAgy: false,
      innerTool: '',
      innerInput: {},
      kind: '',
      title: '',
      pathHint: '',
      displayType: 'fallback',
      label: toolName,
      filePath: '',
      pathFromDirectoryField: false,
      command: '',
      query: '',
      url: '',
      oldText: '',
      newText: '',
      editPairs: [],
    };
  }

  const innerTool = String(args.tool || '');
  const innerInput =
    args.input && typeof args.input === 'object'
      ? (args.input as Record<string, unknown>)
      : {};
  const kind = String(args.kind || '');
  const title = String(args.title || '');
  const pathHint = String(args.path || '');
  const lowerTool = innerTool.toLowerCase();
  const pathInfo = pickAgyPathInfo(innerInput, pathHint);
  const filePath = pathInfo.path;
  const command = pickStr(innerInput, ['CommandLine', 'command', 'Command', 'cmd']);
  const query = pickStr(innerInput, [
    'Query',
    'query',
    'Pattern',
    'pattern',
    'SearchPath',
    'searchPath',
  ]);
  const url = pickStr(innerInput, ['Url', 'URL', 'url', 'Uri', 'uri']);

  let displayType: AgyDisplayType = 'fallback';
  if (lowerTool === 'invoke_subagent' || lowerTool === 'browser_subagent') {
    displayType = 'subagent';
  } else if (lowerTool === 'search_web') {
    displayType = 'web_search';
  } else if (
    lowerTool === 'read_url_content' ||
    lowerTool === 'open_browser_url' ||
    lowerTool.startsWith('browser_')
  ) {
    displayType = 'web';
  } else if (
    lowerTool === 'read_file' ||
    lowerTool === 'view_file' ||
    lowerTool === 'view_file_outline' ||
    lowerTool === 'view_code_item'
  ) {
    displayType = 'read';
  } else if (
    lowerTool === 'write_to_file' ||
    lowerTool === 'write_file' ||
    lowerTool === 'write'
  ) {
    displayType = 'write';
  } else if (
    lowerTool === 'replace_file_content' ||
    lowerTool === 'multi_replace_file_content' ||
    lowerTool === 'edit_file' ||
    lowerTool === 'edit' ||
    lowerTool === 'sed_file'
  ) {
    displayType = 'edit';
  } else if (
    lowerTool === 'run_command' ||
    lowerTool === 'send_command_input' ||
    lowerTool === 'command_status'
  ) {
    displayType = 'terminal';
  } else if (
    lowerTool === 'grep_search' ||
    lowerTool === 'find_by_name' ||
    lowerTool === 'list_dir'
  ) {
    displayType = 'search';
  } else if (kind === 'read') {
    displayType = 'read';
  } else if (kind === 'write') {
    displayType = 'write';
  } else if (kind === 'edit') {
    displayType = 'edit';
  } else if (kind === 'execute') {
    displayType = 'terminal';
  } else if (kind === 'search') {
    displayType = 'search';
  } else if (kind === 'web' || kind === 'fetch') {
    displayType = 'web';
  }

  const editPairs = displayType === 'edit' ? extractEditPairsFromArgs(innerInput) : [];
  const oldText = editPairs[0]?.oldText || '';
  const newText = editPairs[0]?.newText || '';

  const labelMap: Record<Exclude<AgyDisplayType, 'fallback'>, string> = {
    read: '读取',
    write: '写入',
    edit: '编辑',
    terminal: '终端',
    search: '检索',
    web_search: '联网搜索',
    web: '网页/浏览器',
    subagent: '子代理',
  };
  const label = displayType === 'fallback' ? innerTool || 'agy_tool' : labelMap[displayType];

  return {
    isAgy: true,
    innerTool,
    innerInput,
    kind,
    title,
    pathHint,
    displayType,
    label,
    filePath,
    pathFromDirectoryField: pathInfo.fromDirectoryField,
    command,
    query,
    url,
    oldText,
    newText,
    editPairs,
  };
}

function getAgyToolMeta(
  displayType: AgyDisplayType,
  label: string
): { icon: React.ReactNode; label: string } {
  switch (displayType) {
    case 'read':
      return { icon: <FileText className="w-3.5 h-3.5 text-zinc-500" />, label };
    case 'write':
      return { icon: <FilePlus2 className="w-3.5 h-3.5 text-emerald-600" />, label };
    case 'edit':
      return { icon: <FileDiff className="w-3.5 h-3.5 text-blue-600" />, label };
    case 'terminal':
      return { icon: <Terminal className="w-3.5 h-3.5 text-zinc-600" />, label };
    case 'search':
      return { icon: <Search className="w-3.5 h-3.5 text-zinc-600" />, label };
    case 'web_search':
      return { icon: <Search className="w-3.5 h-3.5 text-blue-600" />, label };
    case 'web':
      return { icon: <Globe className="w-3.5 h-3.5 text-sky-600" />, label };
    case 'subagent':
      return { icon: <Bot className="w-3.5 h-3.5 text-violet-600" />, label };
    default:
      return { icon: <Wrench className="w-3.5 h-3.5 text-zinc-500" />, label };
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
  const isAgyTool = toolName === 'agy_tool';
  const agy = useMemo(() => unwrapAgyTool(toolName, args), [toolName, args]);
  const [expanded, setExpanded] = useState<boolean>(
    toolName === 'edit' || (isAgyTool && agy.displayType === 'edit') || status === 'error'
  );
  const meta = isAgyTool ? getAgyToolMeta(agy.displayType, agy.label) : getToolMeta(toolName);

  // 流式执行中当工具状态从 running 变为 error 时自动展开详情，兑现“异常卡片默认展开”契约
  useEffect(() => {
    if (status === 'error') {
      setExpanded(true);
    }
  }, [status]);

  const fileTargetPath = useMemo(() => {
    if (isAgyTool) {
      const isFileTool =
        agy.displayType === 'read' ||
        agy.displayType === 'write' ||
        agy.displayType === 'edit';
      const lowerTool = agy.innerTool.toLowerCase();
      // 目录工具与仅来自 DirectoryPath/SearchDirectory 的路径严禁渲染文件预览按钮
      if (!isFileTool || agy.pathFromDirectoryField || DIRECTORY_TOOL_NAMES.has(lowerTool)) {
        return '';
      }
      return normalizeDisplayPath(agy.filePath);
    }
    if (toolName === 'read' || toolName === 'write' || toolName === 'edit') {
      return normalizeDisplayPath(pickStr(args, ['path', 'file_path', 'filePath', 'file']));
    }
    return '';
  }, [isAgyTool, toolName, args, agy]);

  const summaryTarget = useMemo(() => {
    if (isAgyTool) {
      switch (agy.displayType) {
        case 'terminal':
          return agy.command || agy.title;
        case 'web_search':
          return agy.query || agy.title;
        case 'web':
          return agy.url || agy.title || agy.pathHint;
        case 'search':
          return agy.query || agy.filePath || agy.pathHint || agy.title;
        case 'subagent':
          return (
            agy.title || pickStr(agy.innerInput, ['Prompt', 'prompt', 'Role', 'role']) || agy.innerTool
          );
        case 'read':
        case 'write':
        case 'edit':
          return agy.filePath || agy.title;
        default:
          return agy.title || agy.innerTool || normalizeDisplayPath(agy.pathHint);
      }
    }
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
    const filePath = pickStr(args, [
      'path',
      'file_path',
      'filePath',
      'file',
      'FilePath',
      'TargetFile',
      'File',
      'DirectoryPath',
      'SearchDirectory',
    ]);
    if (filePath) return normalizeDisplayPath(filePath);
    const keys = Object.keys(args);
    return keys.length > 0 ? JSON.stringify(args).slice(0, 72) : '';
  }, [isAgyTool, toolName, args, agy]);

  const editDiff = useMemo(() => {
    // 折叠状态直接返回 null：0 解析 / 0 diff 计算开销
    if (!expanded) return null;
    let pairs: AgyEditPair[] = [];
    if (isAgyTool) {
      if (agy.displayType !== 'edit') return null;
      pairs = agy.editPairs;
    } else if (DIRECT_EDIT_TOOL_NAMES.has(toolName)) {
      pairs = extractEditPairsFromArgs(args);
    } else {
      return null;
    }
    if (pairs.length === 0) return null;

    let totalLines = 0;
    const lineStats = pairs.map((pair) => {
      const oldLines = countTextLines(pair.oldText);
      const newLines = countTextLines(pair.newText);
      totalLines += oldLines + newLines;
      return { oldLines, newLines };
    });

    if (totalLines > MAX_CARD_DIFF_LINES) {
      let added = 0;
      let removed = 0;
      for (const { oldLines, newLines } of lineStats) {
        added += Math.max(0, newLines - oldLines) || (newLines > 0 ? Math.min(newLines, 1) : 0);
        removed += Math.max(0, oldLines - newLines) || (oldLines > 0 ? Math.min(oldLines, 1) : 0);
      }
      return {
        kind: 'large' as const,
        changeCount: pairs.length,
        added,
        removed,
      };
    }

    // 工具仍在流式传参中时暂缓行级 Diff，等待 done / error 再计算
    if (status === 'running') {
      return { kind: 'pending' as const, changeCount: pairs.length };
    }

    return {
      kind: 'sections' as const,
      sections: pairs.map((pair, idx) => ({
        index: idx,
        oldText: pair.oldText,
        newText: pair.newText,
        parts: diffLines(pair.oldText, pair.newText),
      })),
    };
  }, [expanded, isAgyTool, toolName, args, agy, status]);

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
          {isAgyTool && (
            <span className="px-1 py-[0.5px] rounded bg-indigo-50 text-indigo-600 border border-indigo-200/70 text-[9.5px] font-mono font-medium shrink-0">
              AGY
            </span>
          )}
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
          {/* 1. edit 工具行级红绿可视化 Diff（支持单段与多段替换） */}
          {editDiff?.kind === 'large' && (
            <div className="px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 bg-amber-50/70 border-l-2 border-amber-400 font-sans">
              大段改动统计（总计 {editDiff.changeCount} 处修改，+{editDiff.added} / -{editDiff.removed} 行，已跳过行级 Diff 以保持流畅）
            </div>
          )}
          {editDiff?.kind === 'pending' && (
            <div className="px-3 py-2 text-[11.5px] leading-relaxed text-zinc-500 bg-zinc-50/70 font-sans">
              工具执行中，已完成 {editDiff.changeCount} 处修改参数接收，完成后展示行级 Diff…
            </div>
          )}
          {editDiff?.kind === 'sections' && (
            <div className="py-1.5 overflow-x-auto font-mono text-[11.5px] leading-5">
              {editDiff.sections.map((section) => (
                <div
                  key={section.index}
                  className={
                    section.index > 0 ? 'border-t border-zinc-200/70 mt-1 pt-1' : ''
                  }
                >
                  {editDiff.sections.length > 1 && (
                    <div className="px-3 py-1 text-[10.5px] font-sans font-medium text-zinc-500 bg-zinc-50/80 select-none">
                      第 {section.index + 1} 处改动
                    </div>
                  )}
                  {section.parts.map((part, pIdx) => {
                    const lines = part.value.replace(/\n$/, '').split('\n');
                    const rowStyle = part.added
                      ? 'bg-emerald-50/75 text-emerald-950 border-l-2 border-emerald-500'
                      : part.removed
                        ? 'bg-rose-50/75 text-rose-950 border-l-2 border-rose-400'
                        : 'text-zinc-500 border-l-2 border-transparent';
                    const prefix = part.added ? '+' : part.removed ? '-' : ' ';
                    return (
                      <div key={pIdx}>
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
              ))}
            </div>
          )}

          {/* 2. 其他工具的输入参数（agy_tool 优先展示解包后的 innerInput） */}
          {editDiff?.kind !== 'sections' &&
            (toolName === 'agy_tool' ? (
              Object.keys(agy.innerInput).length > 0 && (
                <div className="p-2.5">
                  <pre className="text-[11.5px] leading-relaxed font-mono text-zinc-800 bg-zinc-50 border border-zinc-200/60 p-2 rounded-md overflow-x-auto max-h-44 whitespace-pre-wrap break-all">
                    {JSON.stringify(agy.innerInput, null, 2)}
                  </pre>
                </div>
              )
            ) : (
              Object.keys(args).length > 0 && (
                <div className="p-2.5">
                  <pre className="text-[11.5px] leading-relaxed font-mono text-zinc-800 bg-zinc-50 border border-zinc-200/60 p-2 rounded-md overflow-x-auto max-h-44 whitespace-pre-wrap break-all">
                    {toolName === 'bash'
                      ? pickStr(args, ['command', 'cmd'])
                      : JSON.stringify(args, null, 2)}
                  </pre>
                </div>
              )
            ))}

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
