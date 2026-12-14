/**
 * ============================================================
 * 【模块说明】轻量级 GFM Markdown + 柔和代码语法高亮渲染器（src/components/MarkdownRenderer.tsx）
 * 【核心特性】
 *   1. 零第三方运行依赖、纯 React.ReactNode 安全渲染（绝不使用 dangerouslySetInnerHTML）；
 *   2. 完整支持 GFM 表格（含左/中/右对齐）、分级标题（# ~ ####）、有序/无序与任务复选列表、
 *      引用块、分割线、行内加粗/斜体/删除线/行内代码；
 *   3. 代码块内置柔和浅色多语言语法高亮（TS/JS/Python/Bash/JSON/HTML/CSS/SQL/Rust/Go/Diff）与一键复制；
 *   4. 100% 保留 Pi Shell 独有交互：file:// 点击右侧预览卡片、链接左键内置浏览器打开与右键菜单属性。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import { Check, Copy, FileText } from 'lucide-react';
import { MermaidBlock } from './MermaidBlock';

export interface MarkdownRendererProps {
  text: string;
  onOpenInBuiltInBrowser?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
  onPreviewFile?: (filePath: string) => void;
}

interface InlineCallbacks {
  onOpenInBuiltInBrowser?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
  onPreviewFile?: (filePath: string) => void;
}

// ============================================================
// 1. 轻量级单次扫描语法高亮器（柔和 Linear / Antigravity 浅色系）
// ============================================================
const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'default', 'def', 'del', 'do', 'elif', 'else', 'enum', 'export', 'extends',
  'finally', 'fn', 'for', 'from', 'func', 'function', 'if', 'impl', 'import',
  'in', 'interface', 'is', 'lambda', 'let', 'match', 'new', 'not', 'of', 'or',
  'package', 'pass', 'private', 'protected', 'pub', 'public', 'raise', 'readonly',
  'return', 'select', 'static', 'struct', 'super', 'switch', 'this', 'throw',
  'trait', 'try', 'type', 'typeof', 'use', 'var', 'void', 'where', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'CREATE', 'TABLE', 'JOIN', 'ORDER', 'BY', 'GROUP', 'LIMIT', 'AS', 'AND', 'OR',
]);

const CODE_LITERALS = new Set([
  'true', 'false', 'null', 'undefined', 'None', 'True', 'False', 'NaN', 'Infinity', 'self', 'Self',
]);

function highlightCodeLines(code: string, langRaw: string): React.ReactNode {
  const lang = (langRaw || '').toLowerCase().trim();

  // diff / patch 专用红绿高亮
  if (lang === 'diff' || lang === 'patch') {
    const lines = code.split('\n');
    return lines.map((line, i) => {
      const cls = line.startsWith('+++') || line.startsWith('---')
        ? 'text-zinc-500 font-medium'
        : line.startsWith('@@')
          ? 'text-sky-700 bg-sky-50/70 -mx-3.5 px-3.5 block'
          : line.startsWith('+')
            ? 'text-emerald-800 bg-emerald-50/75 -mx-3.5 px-3.5 block'
            : line.startsWith('-')
              ? 'text-rose-800 bg-rose-50/75 -mx-3.5 px-3.5 block'
              : 'text-zinc-800';
      return (
        <span key={i} className={cls}>
          {line}
          {i < lines.length - 1 ? '\n' : ''}
        </span>
      );
    });
  }

  // 文本/纯日志类直接原样渲染，避免误高亮
  if (!lang || lang === 'text' || lang === 'txt' || lang === 'plain' || lang === 'log' || lang === 'code') {
    return code;
  }

  // 超过 25KB 的超大代码块跳过着色以保持极致流畅
  if (code.length > 25000) {
    return code;
  }

  const isHashCommentLang = [
    'py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'ps1', 'powershell', 'rb', 'ruby',
  ].includes(lang);

  const tokenRegex = isHashCommentLang
    ? /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let seq = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(code.slice(lastIndex, match.index));
    }

    if (match[1]) {
      // 注释
      nodes.push(
        <span key={seq++} className="text-zinc-400 italic">
          {match[1]}
        </span>
      );
    } else if (match[2]) {
      // 字符串 / JSON Key
      const strVal = match[2];
      const afterSlice = code.slice(tokenRegex.lastIndex, tokenRegex.lastIndex + 4);
      const isJsonKey = lang === 'json' && /^\s*:/.test(afterSlice);
      nodes.push(
        <span key={seq++} className={isJsonKey ? 'text-sky-700' : 'text-emerald-700'}>
          {strVal}
        </span>
      );
    } else if (match[3]) {
      // 数字
      nodes.push(
        <span key={seq++} className="text-amber-700">
          {match[3]}
        </span>
      );
    } else if (match[4]) {
      const ident = match[4];
      if (CODE_KEYWORDS.has(ident)) {
        nodes.push(
          <span key={seq++} className="text-violet-700 font-medium">
            {ident}
          </span>
        );
      } else if (CODE_LITERALS.has(ident)) {
        nodes.push(
          <span key={seq++} className="text-amber-700 font-medium">
            {ident}
          </span>
        );
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(ident) && ident.length > 1) {
        // 类型名 / 组件名 / 常量
        nodes.push(
          <span key={seq++} className="text-sky-700">
            {ident}
          </span>
        );
      } else {
        nodes.push(ident);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < code.length) {
    nodes.push(code.slice(lastIndex));
  }
  return nodes;
}

// ============================================================
// 2. 行内 Markdown 解析（保留 file:// 预览与内置浏览器跳转）
// ============================================================
const FILE_EXT_WHITELIST =
  /\.(tsx|ts|jsx|js|mjs|cjs|json|jsonl|md|markdown|mdx|txt|html|htm|css|scss|py|go|rs|java|cpp|cs|sql|sh|ps1|bat|yml|yaml|toml|xml|svg|png|jpg|jpeg|webp|gif|pdf|csv)$/i;

/** 常见技术名词（防止把 `Node.js` / `Next.js` / `Vue.js` 等误判成可点击预览的本地文件） */
const COMMON_FRAMEWORK_NAMES = new Set([
  'node.js', 'next.js', 'nuxt.js', 'vue.js', 'react.js', 'three.js', 'express.js',
  'electron.js', 'vite.js', 'nest.js', 'angular.js', 'svelte.js', 'chart.js',
  'd3.js', 'p5.js', 'pixi.js', 'anime.js', 'babylon.js', 'socket.io', 'bun.sh',
  'deno.ts', 'astro.js', 'remix.js', 'gatsby.js', 'solid.js', 'alpine.js',
]);

export function isLikelyLocalFilePath(s: string): boolean {
  const t = s.trim();
  if (!t || t.length > 220) return false;
  if (/[\s()[\]{}=<>'"*?|]/.test(t)) return false;
  if (/^https?:\/\//i.test(t)) return false;
  if (COMMON_FRAMEWORK_NAMES.has(t.toLowerCase())) return false;
  // 必须包含明确目录分隔符或盘符，避免把正文中随口提到的裸文件名（如 `fontTable.xml`、`settings.xml`、`package.json`）误转为文件按钮
  if (!/[\\/]/.test(t)) return false;
  const withoutDrive = t.replace(/^[a-zA-Z]:[\\/]/, '');
  if (withoutDrive.includes(':')) return false;
  if (!FILE_EXT_WHITELIST.test(withoutDrive)) return false;
  const base = withoutDrive.replace(/\\/g, '/').split('/').pop() || '';
  return base.length >= 4 && !base.startsWith('.');
}

function renderInlineMarkdown(raw: string, callbacks: InlineCallbacks): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // 匹配优先级：`行内代码` | [文本](链接) | 裸 http(s):// 链接 | **加粗** | ~~删除线~~ | *斜体*
  const tokenRegex =
    /(`[^`\n]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()[\]"'`]+)|(\*\*([^*\n]+)\*\*)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)/g;

  let lastIdx = 0;
  let keySeq = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(<React.Fragment key={keySeq++}>{raw.slice(lastIdx, match.index)}</React.Fragment>);
    }

    if (match[1]) {
      const codeInner = match[1].slice(1, -1);
      if (isLikelyLocalFilePath(codeInner) && callbacks.onPreviewFile) {
        nodes.push(
          <button
            key={keySeq++}
            type="button"
            data-file-path={codeInner}
            onClick={() => callbacks.onPreviewFile?.(codeInner)}
            className="inline px-1.5 py-[1px] mx-0.5 rounded-md bg-zinc-100 hover:bg-zinc-200/80 border border-zinc-200/70 text-[12.5px] leading-[1.35] font-mono text-zinc-800 hover:underline decoration-zinc-400 underline-offset-2 align-baseline cursor-pointer transition-colors"
            title={`点击在右侧尝试预览：${codeInner}`}
          >
            {codeInner}
          </button>
        );
      } else {
        nodes.push(
          <code
            key={keySeq++}
            className="px-1.5 py-[1px] mx-0.5 rounded-md bg-zinc-100 border border-zinc-200/70 text-[12.5px] font-mono text-zinc-800"
          >
            {codeInner}
          </code>
        );
      }
    } else if (match[2]) {
      const label = match[3];
      const href = match[4];
      const isHttp = /^https?:\/\//i.test(href);
      const isFileUrl = /^file:\/\//i.test(href);
      const isUnsafeProto = /^(javascript|vbscript|data):/i.test(href);
      const isRelativeLocalFile = !isHttp && !isFileUrl && !isUnsafeProto && !href.startsWith('#') && isLikelyLocalFilePath(href.replace(/^\.\//, ''));

      if (isFileUrl || isRelativeLocalFile) {
        const previewTarget = isRelativeLocalFile ? href.replace(/^\.\//, '') : href;
        nodes.push(
          <button
            key={keySeq++}
            type="button"
            data-file-path={previewTarget}
            onClick={(e) => {
              e.preventDefault();
              callbacks.onPreviewFile?.(previewTarget);
            }}
            className="inline-flex items-center gap-1 px-1.5 py-[1px] mx-0.5 rounded-md bg-zinc-100 hover:bg-zinc-200/80 border border-zinc-200/80 text-[12.5px] font-mono text-zinc-800 align-baseline cursor-pointer transition-colors"
            title={`点击在右侧预览文件（右键更多选项）\n${previewTarget}`}
          >
            <FileText className="w-3 h-3 text-zinc-500 shrink-0" />
            <span>{label}</span>
          </button>
        );
      } else if (isHttp) {
        nodes.push(
          <a
            key={keySeq++}
            href={href}
            data-link-url={href}
            onClick={(e) => {
              e.preventDefault();
              if (e.ctrlKey || e.metaKey) {
                callbacks.onOpenExternalUrl?.(href);
              } else {
                callbacks.onOpenInBuiltInBrowser?.(href);
              }
            }}
            className="text-blue-600 hover:text-blue-700 underline decoration-blue-300/80 underline-offset-2 hover:decoration-blue-600 cursor-pointer break-all"
            title={`左键在客户端浏览器打开 · Ctrl+左键或右键可选择外部浏览器打开\n${href}`}
          >
            {label}
          </a>
        );
      } else {
        // 锚点或非安全协议按纯文本展示，不拉起外部或内置浏览器
        nodes.push(<React.Fragment key={keySeq++}>{label}</React.Fragment>);
      }
    } else if (match[5]) {
      let url = match[5];
      let trailing = '';
      while (/[.,;:!?)}\]]$/.test(url) && !url.endsWith('()')) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      nodes.push(
        <React.Fragment key={keySeq++}>
          <a
            href={url}
            data-link-url={url}
            onClick={(e) => {
              e.preventDefault();
              if (e.ctrlKey || e.metaKey) {
                callbacks.onOpenExternalUrl?.(url);
              } else {
                callbacks.onOpenInBuiltInBrowser?.(url);
              }
            }}
            className="text-blue-600 hover:text-blue-700 underline decoration-blue-300/80 underline-offset-2 hover:decoration-blue-600 cursor-pointer break-all"
            title={`左键在客户端浏览器打开 · 右键可选客户端内/外部浏览器打开\n${url}`}
          >
            {url}
          </a>
          {trailing}
        </React.Fragment>
      );
    } else if (match[6]) {
      nodes.push(
        <strong key={keySeq++} className="font-semibold text-zinc-900">
          {renderInlineMarkdown(match[7], callbacks)}
        </strong>
      );
    } else if (match[8]) {
      nodes.push(
        <del key={keySeq++} className="text-zinc-400 line-through">
          {renderInlineMarkdown(match[9], callbacks)}
        </del>
      );
    } else if (match[10]) {
      nodes.push(
        <em key={keySeq++} className="italic text-zinc-700">
          {renderInlineMarkdown(match[11], callbacks)}
        </em>
      );
    }

    lastIdx = tokenRegex.lastIndex;
  }

  if (lastIdx < raw.length) {
    nodes.push(<React.Fragment key={keySeq++}>{raw.slice(lastIdx)}</React.Fragment>);
  }
  return nodes;
}

// ============================================================
// 3. 块级 GFM 解析器（代码块 / 表格 / 标题 / 列表 / 引用 / 分割线 / 段落）
// ============================================================
type TableAlign = 'left' | 'center' | 'right';

type MarkdownBlock =
  | { type: 'code'; lang: string; value: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | {
      type: 'table';
      headers: string[];
      aligns: TableAlign[];
      rows: string[][];
    }
  | {
      type: 'list';
      ordered: boolean;
      start?: number;
      items: Array<{ text: string; indent: number; checked?: boolean }>;
    }
  | { type: 'paragraph'; text: string };

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let escaped = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      cur += ch;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparator(line: string, expectedCols?: number): TableAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  if (expectedCols && cells.length !== expectedCols) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) aligns.push('center');
    else if (cell.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function parseMarkdownBlocks(rawText: string): MarkdownBlock[] {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  const isBlockBoundary = (idx: number): boolean => {
    if (idx >= lines.length) return true;
    const l = lines[idx];
    const t = l.trim();
    if (!t) return true;
    if (/^`{3,}/.test(t)) return true;
    if (/^#{1,6}\s+/.test(t)) return true;
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return true;
    if (/^>\s?/.test(t)) return true;
    if (/^\s*([-*+]|\d+\.)\s+/.test(l)) return true;
    if (
      t.includes('|') &&
      idx + 1 < lines.length &&
      parseTableSeparator(lines[idx + 1], splitTableRow(l).length)
    ) {
      return true;
    }
    return false;
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // 1. 围栏代码块（支持 ``` / ```` 及带额外元信息如 ```ts title="x"）
    const fenceMatch = /^(`{3,})\s*([A-Za-z0-9_+#.-]*)(?:\s+.*)?$/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1];
      const lang = fenceMatch[2] || 'code';
      const closeRe = new RegExp(`^\`{${fenceMarker.length},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, value: codeLines.join('\n') });
      continue;
    }

    // 2. 分割线 --- / ***
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 3. 标题 # ~ ######（5-6 级归入 4 级视觉层级）
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const lvl = Math.min(4, headingMatch[1].length) as 1 | 2 | 3 | 4;
      blocks.push({
        type: 'heading',
        level: lvl,
        text: headingMatch[2].replace(/\s+#+$/, '').trim(),
      });
      i++;
      continue;
    }

    // 4. GFM 表格（严格校验表头列数与分隔线列数匹配，防止误伤普通文本）
    if (trimmed.includes('|') && i + 1 < lines.length) {
      const headers = splitTableRow(line);
      const aligns = parseTableSeparator(lines[i + 1], headers.length);
      if (aligns) {
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rLine = lines[i].trim();
          if (!rLine || !rLine.includes('|')) break;
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        blocks.push({ type: 'table', headers, aligns, rows });
        continue;
      }
    }

    // 5. 引用块 >
    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: qLines });
      continue;
    }

    // 6. 无序 / 有序 / 任务列表
    const ulMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    const olMatch = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const start = olMatch ? parseInt(olMatch[2], 10) : undefined;
      const items: Array<{ text: string; indent: number; checked?: boolean }> = [];
      while (i < lines.length) {
        const cur = lines[i];
        const m = ordered ? /^(\s*)\d+\.\s+(.*)$/.exec(cur) : /^(\s*)[-*+]\s+(.*)$/.exec(cur);
        if (!m) break;
        const indent = Math.min(2, Math.floor(m[1].length / 2));
        let itemText = m[2];
        let checked: boolean | undefined;
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(itemText);
        if (taskMatch && !ordered) {
          checked = taskMatch[1].toLowerCase() === 'x';
          itemText = taskMatch[2];
        }
        items.push({ text: itemText, indent, checked });
        i++;
      }
      blocks.push({ type: 'list', ordered, start, items });
      continue;
    }

    // 7. 普通段落（合并连续的非边界文本行）
    const pLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockBoundary(i)) {
      pLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'paragraph', text: pLines.join('\n') });
  }

  return blocks;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  text,
  onOpenInBuiltInBrowser,
  onOpenExternalUrl,
  onPreviewFile,
}) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  const callbacks: InlineCallbacks = useMemo(
    () => ({ onOpenInBuiltInBrowser, onOpenExternalUrl, onPreviewFile }),
    [onOpenInBuiltInBrowser, onOpenExternalUrl, onPreviewFile]
  );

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
    <div className="space-y-2.5 text-[14px] leading-7 text-zinc-800 select-text">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          if (block.lang.toLowerCase() === 'mermaid') {
            const diagramHead =
              block.value
                .replace(/%%\{[\s\S]*?\}%%/g, '')
                .split(/\r?\n/)
                .map((l) => l.trim())
                .find((l) => l && !l.startsWith('%%'))
                ?.split(/[\s{:]/)[0]
                ?.toLowerCase() || 'mmd';
            return <MermaidBlock key={`mermaid-${idx}-${diagramHead}`} code={block.value} />;
          }
          return (
            <div
              key={idx}
              className="rounded-xl border border-zinc-200/85 bg-[#F8F9FA] overflow-hidden"
            >
              <div className="px-3.5 py-1.5 border-b border-zinc-200/60 bg-[#F3F4F6]/60 flex items-center justify-between text-[11px] text-zinc-500 select-none">
                <span className="font-mono">{block.lang}</span>
                <button
                  type="button"
                  onClick={() => void copyCode(block.value, idx)}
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
              <pre className="p-3.5 overflow-x-auto text-[12.5px] leading-[1.6] font-mono text-zinc-900">
                <code>{highlightCodeLines(block.value, block.lang)}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'text-[17px] font-semibold text-zinc-950 pt-2 pb-1 border-b border-zinc-100 leading-snug'
              : block.level === 2
                ? 'text-[15.5px] font-semibold text-zinc-950 pt-1.5 leading-snug'
                : block.level === 3
                  ? 'text-[14.5px] font-semibold text-zinc-900 pt-1 leading-snug'
                  : 'text-[13.5px] font-semibold text-zinc-800 pt-0.5 leading-snug';
          return (
            <div key={idx} className={cls}>
              {renderInlineMarkdown(block.text, callbacks)}
            </div>
          );
        }

        if (block.type === 'hr') {
          return <hr key={idx} className="my-2 border-t border-zinc-200/80" />;
        }

        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={idx}
              className="pl-3.5 pr-3 py-1.5 border-l-[2.5px] border-zinc-300 bg-zinc-50/75 rounded-r-lg text-[13.5px] text-zinc-600 space-y-1"
            >
              {block.lines.map((qLine, qIdx) => (
                <div key={qIdx} className="leading-6">
                  {qLine ? renderInlineMarkdown(qLine, callbacks) : '\u00A0'}
                </div>
              ))}
            </blockquote>
          );
        }

        if (block.type === 'table') {
          return (
            <div
              key={idx}
              className="my-1 rounded-xl border border-zinc-200/85 bg-white overflow-x-auto"
            >
              <table className="w-full border-collapse text-[13px] leading-6">
                <thead>
                  <tr className="bg-[#FAFAFB] border-b border-zinc-200/80">
                    {block.headers.map((h, hIdx) => {
                      const align = block.aligns[hIdx] || 'left';
                      const alignCls =
                        align === 'center'
                          ? 'text-center'
                          : align === 'right'
                            ? 'text-right'
                            : 'text-left';
                      return (
                        <th
                          key={hIdx}
                          className={`px-3 py-2 font-semibold text-zinc-900 whitespace-nowrap ${alignCls}`}
                        >
                          {renderInlineMarkdown(h, callbacks)}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[#FAFAFB]/70 transition-colors">
                      {block.headers.map((_, cIdx) => {
                        const align = block.aligns[cIdx] || 'left';
                        const alignCls =
                          align === 'center'
                            ? 'text-center'
                            : align === 'right'
                              ? 'text-right'
                              : 'text-left';
                        return (
                          <td
                            key={cIdx}
                            className={`px-3 py-2 text-zinc-700 align-top ${alignCls}`}
                          >
                            {renderInlineMarkdown(row[cIdx] ?? '', callbacks)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'list') {
          if (block.ordered) {
            return (
              <ol
                key={idx}
                start={block.start && block.start !== 1 ? block.start : undefined}
                className="pl-5 space-y-1 list-decimal marker:text-zinc-400"
              >
                {block.items.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    style={{ marginLeft: item.indent ? `${item.indent * 16}px` : undefined }}
                    className="pl-0.5 leading-7"
                  >
                    {renderInlineMarkdown(item.text, callbacks)}
                  </li>
                ))}
              </ol>
            );
          }

          const hasTasks = block.items.some((it) => typeof it.checked === 'boolean');
          return (
            <ul
              key={idx}
              className={hasTasks ? 'space-y-1 pl-1' : 'pl-5 space-y-1 list-disc marker:text-zinc-400'}
            >
              {block.items.map((item, itemIdx) => (
                <li
                  key={itemIdx}
                  style={{ marginLeft: item.indent ? `${item.indent * 16}px` : undefined }}
                  className={
                    typeof item.checked === 'boolean'
                      ? 'flex items-start gap-2 leading-7 list-none'
                      : 'pl-0.5 leading-7'
                  }
                >
                  {typeof item.checked === 'boolean' && (
                    <span
                      className={`mt-2 w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center shrink-0 ${
                        item.checked
                          ? 'bg-zinc-900 border-zinc-900 text-white'
                          : 'bg-white border-zinc-300'
                      }`}
                    >
                      {item.checked && <Check className="w-2.5 h-2.5" />}
                    </span>
                  )}
                  <span className={item.checked ? 'text-zinc-500' : undefined}>
                    {renderInlineMarkdown(item.text, callbacks)}
                  </span>
                </li>
              ))}
            </ul>
          );
        }

        return (
          <div key={idx} className="whitespace-pre-wrap break-words">
            {renderInlineMarkdown(block.text, callbacks)}
          </div>
        );
      })}
    </div>
  );
};
