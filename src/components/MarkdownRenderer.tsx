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
import {
  AlertTriangle,
  Check,
  Copy,
  FileText,
  Info,
  Lightbulb,
  ShieldAlert,
  Sparkles,
  WrapText,
} from 'lucide-react';
import { ArtifactPreviewBlock } from './ArtifactPreviewBlock';
import { MermaidBlock } from './MermaidBlock';
import { InlineMath, MathBlock } from './MathRenderer';

export interface MarkdownRendererProps {
  text: string;
  /** 是否正处于该文本块的流式输出阶段（启用未闭合语法防闪烁与柔和输入光标） */
  isStreaming?: boolean;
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
  /\.(tsx|ts|jsx|js|mjs|cjs|json|jsonl|md|markdown|mdx|txt|html|htm|css|scss|py|go|rs|java|cpp|cs|sql|sh|ps1|bat|yml|yaml|toml|xml|svg|png|jpg|jpeg|webp|gif|pdf|csv|docx|xlsx|pptx)$/i;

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

/** 判断 $...$ 内部是否为合法数学公式，避免误伤 $100 / $0.05 等价格文本 */
function looksLikeInlineMath(inner: string): boolean {
  const s = inner.trim();
  if (!s || s.length > 200) return false;
  // 若以数字开头且含汉字且无 LaTeX 命令（如 "$5到$10" 跨段），直接排除
  if (/^\d/.test(s) && /[\u4e00-\u9fff]/.test(s) && !/\\[a-zA-Z]+/.test(s)) {
    return false;
  }
  // 明显包含 LaTeX 命令、上下标、常见数学运算符，或纯单字母/短代数式
  return (
    /\\[a-zA-Z]+/.test(s) ||
    /[_^=<>+\-*/÷×∑∫√]/.test(s) ||
    /^[a-zA-Z](?:\([a-zA-Z0-9,\s]+\))?$/.test(s)
  );
}

/** 流式输出防闪烁预处理：仅对末尾活跃行的未闭合 `**` 与 `` ` `` 临时补全闭合，不改动历史文本 */
function stabilizeStreamingMarkdown(raw: string): string {
  if (!raw) return raw;
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  for (const l of lines) {
    if (/^\s*`{3,}/.test(l)) inFence = !inFence;
  }
  if (inFence) return raw;

  const lastIdx = lines.length - 1;
  let lastLine = lines[lastIdx];
  if (!lastLine.trim() || /^\s*`{3,}/.test(lastLine)) return raw;

  // 1. 若末尾行存在奇数个独立反引号，补全闭合避免裸露反引号抖动
  const singleTicks = lastLine.replace(/`{3,}/g, '').match(/`/g);
  if (singleTicks && singleTicks.length % 2 === 1) {
    lastLine = `${lastLine}\``;
  }

  // 2. 若末尾行存在奇数个 ** 加粗标记（且在行内代码外部），临时补全 ** 防星号闪烁
  const outsideCode = lastLine.replace(/`[^`\n]+`/g, '');
  const boldMarkers = outsideCode.match(/\*\*/g);
  if (boldMarkers && boldMarkers.length % 2 === 1 && !lastLine.trimEnd().endsWith('**')) {
    lastLine = `${lastLine}**`;
  }

  lines[lastIdx] = lastLine;
  return lines.join('\n');
}

function renderInlineMarkdown(raw: string, callbacks: InlineCallbacks): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // 匹配优先级：转义 \$ | `行内代码` | \(行内公式\) | $行内公式$ | [文本](链接) | 裸 http(s):// 链接 | **加粗** | ~~删除线~~ | *斜体*
  const tokenRegex =
    /(\\\$)|(`[^`\n]+`)|(\\\(([^)\n]+?)\\\))|((?<!\\)\$(?!\s)((?:[^$\n\\]|\\.)+?)(?<!\s)\$)|(\[([^\]]+)\]\(([^)\s]+)\))|(https?:\/\/[^\s<>()[\]"'`]+)|(\*\*([^*\n]+)\*\*)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)/g;

  let lastIdx = 0;
  let keySeq = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(raw)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(<React.Fragment key={keySeq++}>{raw.slice(lastIdx, match.index)}</React.Fragment>);
    }

    if (match[1]) {
      nodes.push(<React.Fragment key={keySeq++}>$</React.Fragment>);
    } else if (match[2]) {
      const codeInner = match[2].slice(1, -1);
      if (isLikelyLocalFilePath(codeInner) && callbacks.onPreviewFile) {
        nodes.push(
          <button
            key={keySeq++}
            type="button"
            data-file-path={codeInner}
            onClick={() => callbacks.onPreviewFile?.(codeInner)}
            className="inline px-[5px] py-[1.5px] mx-0.5 rounded-[5px] bg-[#F1F2F4]/90 hover:bg-[#E4E6EB]/90 text-[0.88em] leading-[1.35] font-mono text-[#1F2328] hover:underline decoration-zinc-400 underline-offset-2 align-baseline cursor-pointer transition-colors"
            title={`点击在右侧尝试预览：${codeInner}`}
          >
            {codeInner}
          </button>
        );
      } else {
        nodes.push(
          <code
            key={keySeq++}
            className="px-[5px] py-[1.5px] mx-0.5 rounded-[5px] bg-[#F1F2F4]/90 text-[0.88em] leading-[1.35] font-mono text-[#1F2328]"
          >
            {codeInner}
          </code>
        );
      }
    } else if (match[3]) {
      nodes.push(<InlineMath key={keySeq++} expr={match[4]} />);
    } else if (match[5]) {
      const mathInner = match[6];
      if (looksLikeInlineMath(mathInner)) {
        nodes.push(<InlineMath key={keySeq++} expr={mathInner} />);
      } else {
        nodes.push(<React.Fragment key={keySeq++}>{match[5]}</React.Fragment>);
      }
    } else if (match[7]) {
      const label = match[8];
      const href = match[9];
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
            className="inline-flex items-center gap-1 px-1.5 py-[1px] mx-0.5 rounded-[5px] bg-[#F1F2F4]/90 hover:bg-[#E4E6EB]/90 text-[0.88em] leading-[1.35] font-mono text-[#1F2328] align-baseline cursor-pointer transition-colors"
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
    } else if (match[10]) {
      let url = match[10];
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
    } else if (match[11]) {
      nodes.push(
        <strong key={keySeq++} className="font-semibold text-[#09090B]">
          {renderInlineMarkdown(match[12], callbacks)}
        </strong>
      );
    } else if (match[13]) {
      nodes.push(
        <del key={keySeq++} className="text-zinc-400 line-through">
          {renderInlineMarkdown(match[14], callbacks)}
        </del>
      );
    } else if (match[15]) {
      nodes.push(
        <em key={keySeq++} className="italic text-zinc-700">
          {renderInlineMarkdown(match[16], callbacks)}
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
  | { type: 'math'; expr: string }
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
    if (t === '$$' || /^\\\[\s*$/.test(t) || /^\$\$[^\n]+\$\$$/.test(t) || /^\\\[[^\n]+\\\]$/.test(t)) {
      return true;
    }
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

    // 1.5 块级数学公式 $$...$$ 或 \[...\]
    const singleDollarMath = /^\$\$(.+)\$\$$/.exec(trimmed);
    const singleBracketMath = /^\\\[(.+)\\\]$/.exec(trimmed);
    if (singleDollarMath || singleBracketMath) {
      const expr = (singleDollarMath?.[1] || singleBracketMath?.[1] || '').trim();
      if (expr) {
        blocks.push({ type: 'math', expr });
        i++;
        continue;
      }
    }
    if (trimmed === '$$' || trimmed === '\\[') {
      const closeToken = trimmed === '$$' ? '$$' : '\\]';
      const mathLines: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (lines[j].trim() === closeToken) {
          closed = true;
          break;
        }
        mathLines.push(lines[j]);
        j++;
      }
      if (closed && mathLines.join('\n').trim()) {
        blocks.push({ type: 'math', expr: mathLines.join('\n').trim() });
        i = j + 1;
        continue;
      }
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

type CalloutKind = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';

const CALLOUT_META: Record<
  CalloutKind,
  {
    label: string;
    containerClass: string;
    titleClass: string;
    Icon: React.FC<{ className?: string }>;
  }
> = {
  NOTE: {
    label: '备注',
    containerClass: 'border-sky-200/80 bg-sky-50/55 text-zinc-700',
    titleClass: 'text-sky-700',
    Icon: Info,
  },
  TIP: {
    label: '建议',
    containerClass: 'border-emerald-200/80 bg-emerald-50/55 text-zinc-700',
    titleClass: 'text-emerald-700',
    Icon: Lightbulb,
  },
  IMPORTANT: {
    label: '重点',
    containerClass: 'border-violet-200/80 bg-violet-50/55 text-zinc-700',
    titleClass: 'text-violet-700',
    Icon: Sparkles,
  },
  WARNING: {
    label: '注意',
    containerClass: 'border-amber-200/85 bg-amber-50/65 text-zinc-700',
    titleClass: 'text-amber-700',
    Icon: AlertTriangle,
  },
  CAUTION: {
    label: '警示',
    containerClass: 'border-rose-200/85 bg-rose-50/65 text-zinc-700',
    titleClass: 'text-rose-700',
    Icon: ShieldAlert,
  },
};

function tableBlockToMarkdown(headers: string[], aligns: TableAlign[], rows: string[][]): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|');
  const alignCell = (a: TableAlign) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : '---');
  const headRow = `| ${headers.map(esc).join(' | ')} |`;
  const sepRow = `| ${headers.map((_, idx) => alignCell(aligns[idx] || 'left')).join(' | ')} |`;
  const bodyRows = rows.map((r) => `| ${headers.map((_, idx) => esc(r[idx] ?? '')).join(' | ')} |`);
  return [headRow, sepRow, ...bodyRows].join('\n');
}

/**
 * 识别模型常写的独立加粗短小节行（如 `**唯一实质改动**` / `**连带变化**` / `**完全没变**`）：
 * - 必须是单行、纯 `**...**` 包裹且字数不超过 36 字；
 * - 排除句末含陈述标点（。！？.!?;；）的整句总结，避免误把摘要句当小节标题。
 */
function extractStandaloneBoldSubheading(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n')) return null;
  const m = /^\*\*([^*\n]{1,36})\*\*$/.exec(trimmed);
  if (!m) return null;
  const inner = m[1].trim();
  if (!inner || inner.includes('**')) return null;
  if (/[。！？.!?;；]$/.test(inner)) return null;
  return inner;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  text,
  isStreaming = false,
  onOpenInBuiltInBrowser,
  onOpenExternalUrl,
  onPreviewFile,
}) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [copiedTableIdx, setCopiedTableIdx] = useState<number | null>(null);
  const [wrappedCodeMap, setWrappedCodeMap] = useState<Record<number, boolean>>({});

  const displayText = useMemo(
    () => (isStreaming ? stabilizeStreamingMarkdown(text) : text),
    [text, isStreaming]
  );

  const blocks = useMemo(() => parseMarkdownBlocks(displayText), [displayText]);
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

  const copyTable = async (headers: string[], aligns: TableAlign[], rows: string[][], idx: number) => {
    try {
      await navigator.clipboard.writeText(tableBlockToMarkdown(headers, aligns, rows));
      setCopiedTableIdx(idx);
      setTimeout(() => setCopiedTableIdx((cur) => (cur === idx ? null : cur)), 1800);
    } catch {
      // 忽略
    }
  };

  const toggleWrapCode = (idx: number) => {
    setWrappedCodeMap((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <div className="pi-prose [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 select-text">
      {blocks.map((block, idx) => {
        const isLastBlock = idx === blocks.length - 1;

        if (block.type === 'math') {
          return <MathBlock key={`math-${idx}`} expr={block.expr} />;
        }

        if (block.type === 'code') {
          const lowerLang = block.lang.toLowerCase();
          if (lowerLang === 'mermaid') {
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
          const isSvgArtifact =
            lowerLang === 'svg' || (lowerLang === 'xml' && /<svg[\s>]/i.test(block.value));
          const isHtmlArtifact = lowerLang === 'html' || lowerLang === 'htm';
          if (isSvgArtifact || isHtmlArtifact) {
            return (
              <ArtifactPreviewBlock
                key={`artifact-${idx}-${isSvgArtifact ? 'svg' : 'html'}`}
                kind={isSvgArtifact ? 'svg' : 'html'}
                code={block.value}
                langLabel={block.lang}
                isStreaming={isStreaming && isLastBlock}
                highlightedCode={highlightCodeLines(block.value, block.lang)}
              />
            );
          }
          const isWrapped = Boolean(wrappedCodeMap[idx]);
          return (
            <div
              key={idx}
              className="my-3 rounded-xl border border-zinc-200/80 bg-[#F8F9FA] overflow-hidden"
            >
              <div className="px-3.5 py-1.5 border-b border-zinc-200/60 bg-[#F3F4F6]/65 flex items-center justify-between text-[11px] text-zinc-500 select-none">
                <span className="font-mono">{block.lang}</span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => toggleWrapCode(idx)}
                    className={`inline-flex items-center gap-1 transition-colors cursor-pointer ${
                      isWrapped ? 'text-zinc-900 font-medium' : 'hover:text-zinc-900'
                    }`}
                    title={isWrapped ? '取消自动折行' : '开启自动折行'}
                  >
                    <WrapText className="w-3 h-3" />
                    <span>折行</span>
                  </button>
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
              </div>
              <pre
                className={`p-3.5 text-[12.5px] leading-[1.6] font-mono text-zinc-900 ${
                  isWrapped ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto'
                }`}
              >
                <code>{highlightCodeLines(block.value, block.lang)}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'text-[1.24em] font-semibold text-[#09090B] tracking-[-0.015em] mt-6 mb-2.5 pb-1.5 border-b border-zinc-200/70 leading-snug'
              : block.level === 2
                ? 'text-[1.13em] font-semibold text-[#09090B] tracking-[-0.01em] mt-5 mb-2 leading-snug'
                : block.level === 3
                  ? 'text-[1.03em] font-semibold text-[#18181B] mt-4 mb-1.5 leading-snug'
                  : 'text-[0.96em] font-semibold text-[#27272A] mt-3 mb-1 leading-snug';
          return (
            <div key={idx} className={cls}>
              {renderInlineMarkdown(block.text, callbacks)}
            </div>
          );
        }

        if (block.type === 'hr') {
          return <hr key={idx} className="my-5 border-t border-zinc-200/75" />;
        }

        if (block.type === 'blockquote') {
          const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(
            (block.lines[0] || '').trim()
          );
          if (calloutMatch) {
            const kind = calloutMatch[1].toUpperCase() as CalloutKind;
            const meta = CALLOUT_META[kind];
            const Icon = meta.Icon;
            const inlineHeaderText = calloutMatch[2].trim();
            const bodyLines = block.lines.slice(1);
            return (
              <div
                key={idx}
                data-callout={kind.toLowerCase()}
                className={`my-3.5 rounded-xl border px-3.5 py-2.5 text-[0.94em] leading-[1.7] ${meta.containerClass}`}
              >
                <div className={`flex items-center gap-1.5 font-semibold text-[0.92em] ${meta.titleClass}`}>
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{meta.label}</span>
                  {inlineHeaderText && (
                    <span className="font-medium text-zinc-700">
                      · {renderInlineMarkdown(inlineHeaderText, callbacks)}
                    </span>
                  )}
                </div>
                {bodyLines.length > 0 && (
                  <div className="mt-1 space-y-1">
                    {bodyLines.map((qLine, qIdx) => (
                      <div key={qIdx}>
                        {qLine ? renderInlineMarkdown(qLine, callbacks) : '\u00A0'}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          return (
            <blockquote
              key={idx}
              className="my-3 pl-3.5 pr-3 py-2 border-l-[3px] border-zinc-300 bg-[#FAFAFB] rounded-r-lg text-[0.95em] text-zinc-600 space-y-1"
            >
              {block.lines.map((qLine, qIdx) => (
                <div key={qIdx} className="leading-[1.7]">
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
              className="group/tbl relative my-3.5 rounded-xl border border-zinc-200/80 bg-white overflow-hidden"
            >
              <button
                type="button"
                onClick={() => void copyTable(block.headers, block.aligns, block.rows, idx)}
                className="absolute top-1.5 right-2 z-10 opacity-0 group-hover/tbl:opacity-100 focus:opacity-100 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/95 border border-zinc-200/80 text-[10.5px] text-zinc-500 hover:text-zinc-900 shadow-2xs transition-opacity cursor-pointer"
                title="复制为 Markdown 表格"
              >
                {copiedTableIdx === idx ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600" />
                    <span className="text-emerald-700">已复制</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>复制表格</span>
                  </>
                )}
              </button>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[0.9em] leading-[1.65]">
                  <thead>
                    <tr className="bg-[#F8F9FA] border-b border-zinc-200/80">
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
                            className={`px-3.5 py-2.5 font-semibold text-[#18181B] whitespace-nowrap ${alignCls}`}
                          >
                            {renderInlineMarkdown(h, callbacks)}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-[#FAFAFB]/80 transition-colors">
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
                              className={`px-3.5 py-2.5 text-zinc-700 align-top ${alignCls}`}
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
            </div>
          );
        }

        if (block.type === 'list') {
          if (block.ordered) {
            return (
              <ol
                key={idx}
                start={block.start && block.start !== 1 ? block.start : undefined}
                className="my-2 pl-5 space-y-1.5 list-decimal marker:text-zinc-400"
              >
                {block.items.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    style={{ marginLeft: item.indent ? `${item.indent * 16}px` : undefined }}
                    className="pl-1"
                  >
                    {renderInlineMarkdown(item.text, callbacks)}
                    {isStreaming && isLastBlock && itemIdx === block.items.length - 1 && (
                      <span className="pi-streaming-caret" aria-hidden="true" />
                    )}
                  </li>
                ))}
              </ol>
            );
          }

          return (
            <ul key={idx} className="my-2 space-y-1.5 pl-1 list-none">
              {block.items.map((item, itemIdx) => (
                <li
                  key={itemIdx}
                  style={{ marginLeft: item.indent ? `${item.indent * 16}px` : undefined }}
                  className="flex items-start gap-2.5"
                >
                  {typeof item.checked === 'boolean' ? (
                    <span
                      className={`mt-[5px] w-3.5 h-3.5 rounded-[4px] border flex items-center justify-center shrink-0 ${
                        item.checked
                          ? 'bg-zinc-900 border-zinc-900 text-white'
                          : 'bg-white border-zinc-300'
                      }`}
                    >
                      {item.checked && <Check className="w-2.5 h-2.5" />}
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      data-refined-bullet={item.indent > 0 ? 'nested' : 'root'}
                      className={
                        item.indent > 0
                          ? 'mt-[0.74em] w-[4.5px] h-[4.5px] rounded-full border border-zinc-400/90 bg-transparent shrink-0'
                          : 'mt-[0.74em] w-[4.5px] h-[4.5px] rounded-full bg-zinc-400/85 shrink-0'
                      }
                    />
                  )}
                  <span className={`min-w-0 flex-1 ${item.checked ? 'text-zinc-500' : ''}`}>
                    {renderInlineMarkdown(item.text, callbacks)}
                    {isStreaming && isLastBlock && itemIdx === block.items.length - 1 && (
                      <span className="pi-streaming-caret" aria-hidden="true" />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          );
        }

        const boldSubheading = extractStandaloneBoldSubheading(block.text);
        if (boldSubheading) {
          return (
            <div
              key={idx}
              data-bold-subheading="true"
              className="mt-4 mb-1.5 text-[1.02em] font-semibold text-[#18181B] tracking-[-0.005em] leading-snug"
            >
              {renderInlineMarkdown(boldSubheading, callbacks)}
              {isStreaming && isLastBlock && (
                <span className="pi-streaming-caret" aria-hidden="true" />
              )}
            </div>
          );
        }

        return (
          <p key={idx} className="my-2.5 whitespace-pre-wrap break-words">
            {renderInlineMarkdown(block.text, callbacks)}
            {isStreaming && isLastBlock && (
              <span className="pi-streaming-caret" aria-hidden="true" />
            )}
          </p>
        );
      })}
    </div>
  );
};
