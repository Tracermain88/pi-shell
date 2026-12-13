/**
 * ============================================================
 * 【模块说明】Pi 原生会话文件扫描器（electron/sessionScanner.ts）
 * 【核心原则】
 *   绝不自建私有数据库！直接读取 PI_CODING_AGENT_DIR/sessions/ 目录下的
 *   原生 .jsonl 会话树文件，保证你在桌面壳子与命令行终端 `pi` 看到的记录 100% 互通。
 * 【读取策略】
 *   遵循官方 docs/session-format.md：
 *   - 第 1 行 SessionHeader：读取 sessionId、cwd、timestamp
 *   - 后续行：优先采用最新的 `session_info`（用户重命名的标题），
 *     若没有则取第一条用户消息文本前 48 字作为标题摘要。
 * ============================================================
 */
import fs from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';

export interface NativeSessionSummary {
  filePath: string;
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt: number;
  entryCount: number;
  archived?: boolean;
}

/** 从 user 消息的 content 字段提取纯文本预览 */
function extractUserText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    for (const block of content) {
      if (
        block &&
        typeof block === 'object' &&
        (block as { type?: string }).type === 'text' &&
        typeof (block as { text?: string }).text === 'string'
      ) {
        const text = (block as { text: string }).text.trim();
        if (text) return text;
      }
    }
  }
  return '';
}

/** 规范化路径以便做跨斜杠对比 */
function normalizeDir(p: string): string {
  return path.resolve(p).toLowerCase();
}

const INLINE_BASE64_BLOB_RE = /"data"\s*:\s*"[A-Za-z0-9+/=]{256,}"/g;
const CHUNK_READ_BYTES = 256 * 1024;
const MAX_SCAN_FILE_BYTES = 128 * 1024 * 1024;

/** 剥离单行 JSONL 中内联的大段图片 Base64 载荷，避免多张高清截图撑爆内存或干扰关键词匹配 */
function sanitizeJsonlLine(rawLine: string): string {
  if (rawLine.length <= 16384) return rawLine;
  return rawLine.replace(INLINE_BASE64_BLOB_RE, '"data":""');
}

/**
 * 流式分块读取 .jsonl 文件为轻量脱水行列表：
 * - <= 2MB 小文件直接单次读取；
 * - > 2MB 含多张截图的大会话文件按 256KB 分块扫描并即时剔除图片 Base64 段，
 *   保证 > 4MB 的长对话/截图会话既能精准提取标题与全文检索，又绝不阻塞主进程内存。
 */
function readSanitizedJsonlLines(filePath: string, fileSize?: number): string[] {
  const size = typeof fileSize === 'number' ? fileSize : fs.statSync(filePath).size;
  if (size <= 0 || size > MAX_SCAN_FILE_BYTES) return [];

  if (size <= 2 * 1024 * 1024) {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const lines: string[] = [];
    for (const l of raw.split('\n')) {
      const trimmed = l.trim();
      if (trimmed.length > 0) {
        lines.push(sanitizeJsonlLine(trimmed));
      }
    }
    return lines;
  }

  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(CHUNK_READ_BYTES);
  const decoder = new StringDecoder('utf8');
  const lines: string[] = [];
  let carry = '';
  let isFirstChunk = true;

  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, CHUNK_READ_BYTES, null)) > 0) {
      let chunkStr = decoder.write(buf.subarray(0, bytesRead));
      if (isFirstChunk) {
        chunkStr = chunkStr.replace(/^\uFEFF/, '');
        isFirstChunk = false;
      }
      carry += chunkStr;
      let nlIdx = carry.indexOf('\n');
      while (nlIdx !== -1) {
        const line = carry.slice(0, nlIdx).trim();
        carry = carry.slice(nlIdx + 1);
        if (line.length > 0) {
          lines.push(sanitizeJsonlLine(line));
        }
        nlIdx = carry.indexOf('\n');
      }
    }
    carry += decoder.end();
    const tail = carry.trim();
    if (tail.length > 0) {
      lines.push(sanitizeJsonlLine(tail));
    }
  } finally {
    fs.closeSync(fd);
  }

  return lines;
}

/** 解析单个原生 .jsonl 文件，提取会话摘要 */
function parseSessionFile(filePath: string): NativeSessionSummary | null {
  try {
    const stat = fs.statSync(filePath);
    const lines = readSanitizedJsonlLines(filePath, stat.size);
    if (lines.length === 0) return null;

    const header = JSON.parse(lines[0]) as {
      type?: string;
      id?: string;
      cwd?: string;
      timestamp?: string;
    };
    if (header.type !== 'session' || !header.id) return null;

    let sessionName = '';
    let firstUserPrompt = '';

    for (let i = 1; i < lines.length; i++) {
      try {
        const entry = JSON.parse(lines[i]) as {
          type?: string;
          name?: string;
          message?: { role?: string; content?: unknown };
        };
        if (entry.type === 'session_info' && typeof entry.name === 'string' && entry.name.trim()) {
          sessionName = entry.name.trim();
        } else if (
          !firstUserPrompt &&
          entry.type === 'message' &&
          entry.message?.role === 'user'
        ) {
          firstUserPrompt = extractUserText(entry.message.content);
        }
      } catch {
        // 容错：跳过可能正在写入中的最后半行
      }
    }

    const cleanedPrompt = firstUserPrompt
      .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
      .trim();
    const fallbackTitle = cleanedPrompt
      ? cleanedPrompt.replace(/\s+/g, ' ').slice(0, 48)
      : '空白会话';

    return {
      filePath,
      sessionId: header.id,
      cwd: header.cwd || '',
      title: sessionName || fallbackTitle,
      updatedAt: stat.mtimeMs,
      entryCount: Math.max(0, lines.length - 1),
    };
  } catch {
    return null;
  }
}

/**
 * 扫描 PI_CODING_AGENT_DIR/sessions/ 下的所有原生会话文件
 * @param agentDir            Pi 数据目录（如 D:\aiwork\piwork\pi-agent）
 * @param filterCwd           可选：若传入则仅返回匹配该工作目录的会话
 * @param archivedSessionIds  可选：用户已归档的会话 ID 集合（仅打标不修改原始 .jsonl）
 */
export function scanNativeSessions(
  agentDir: string,
  filterCwd?: string,
  archivedSessionIds?: Set<string>
): NativeSessionSummary[] {
  const sessionsRoot = path.join(agentDir, 'sessions');
  if (!fs.existsSync(sessionsRoot)) {
    return [];
  }

  const results: NativeSessionSummary[] = [];
  const targetNorm = filterCwd ? normalizeDir(filterCwd) : null;

  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const parsed = parseSessionFile(fullPath);
        if (!parsed) continue;
        if (targetNorm && (!parsed.cwd || normalizeDir(parsed.cwd) !== targetNorm)) {
          continue;
        }
        parsed.archived = Boolean(archivedSessionIds?.has(parsed.sessionId));
        results.push(parsed);
      }
    }
  };

  walk(sessionsRoot);

  // 按最近更新时间从新到旧排序
  results.sort((a, b) => b.updatedAt - a.updatedAt);
  return results;
}

export interface NativeSessionSearchHit {
  session: NativeSessionSummary;
  matchType: 'title' | 'content';
  snippet: string;
}

/** 提取单条消息（user / assistant）的可搜索纯文本 */
function extractSearchableMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (
        block &&
        typeof block === 'object' &&
        (block as { type?: string }).type === 'text' &&
        typeof (block as { text?: string }).text === 'string'
      ) {
        parts.push((block as { text: string }).text);
      }
    }
    return parts.join(' ');
  }
  return '';
}

/** 生成命中关键词前后约 80 字符的干净预览片段 */
function buildSnippet(text: string, needleLower: string): string {
  const flat = text
    .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const idx = flat.toLowerCase().indexOf(needleLower);
  if (idx === -1) return flat.slice(0, 96);
  const start = Math.max(0, idx - 28);
  const end = Math.min(flat.length, idx + needleLower.length + 58);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/**
 * 直读原生 .jsonl 会话目录进行单遍全局标题与正文全文检索（零重复读盘、绝不建私有数据库）
 */
export function searchNativeSessions(
  agentDir: string,
  query: string,
  archivedSessionIds?: Set<string>,
  limit = 24
): NativeSessionSearchHit[] {
  const needle = (query || '').trim().toLowerCase();
  const sessionsRoot = path.join(agentDir, 'sessions');
  if (!fs.existsSync(sessionsRoot)) return [];

  // 1. 仅按 mtime 快速收集文件路径并倒序排序（避免无谓读盘）
  const fileEntries: Array<{ filePath: string; mtimeMs: number; size: number }> = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const stat = fs.statSync(fullPath);
          fileEntries.push({ filePath: fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
        } catch {
          // 忽略
        }
      }
    }
  };
  walk(sessionsRoot);
  fileEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const hits: NativeSessionSearchHit[] = [];

  for (const item of fileEntries) {
    if (hits.length >= limit) break;
    if (item.size <= 0 || item.size > MAX_SCAN_FILE_BYTES) continue;

    let lines: string[];
    try {
      lines = readSanitizedJsonlLines(item.filePath, item.size);
    } catch {
      continue;
    }
    if (lines.length === 0) continue;

    // 有搜索词且脱掉 Base64 图片后的全量文本都不含关键词时，直接 O(1) 跳过逐行 JSON.parse！
    if (needle && !lines.some((l) => l.toLowerCase().includes(needle))) {
      continue;
    }

    let header: { type?: string; id?: string; cwd?: string };
    try {
      header = JSON.parse(lines[0]) as { type?: string; id?: string; cwd?: string };
    } catch {
      continue;
    }
    if (header.type !== 'session' || !header.id) continue;

    let sessionName = '';
    let firstUserPrompt = '';
    let matchedSnippet = '';

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      try {
        const entry = JSON.parse(line) as {
          type?: string;
          name?: string;
          message?: { role?: string; content?: unknown };
        };
        if (entry.type === 'session_info' && typeof entry.name === 'string' && entry.name.trim()) {
          sessionName = entry.name.trim();
        } else if (entry.type === 'message' && entry.message) {
          if (!firstUserPrompt && entry.message.role === 'user') {
            firstUserPrompt = extractUserText(entry.message.content);
          }
          if (
            needle &&
            !matchedSnippet &&
            (entry.message.role === 'user' || entry.message.role === 'assistant')
          ) {
            const text = extractSearchableMessageText(entry.message.content);
            if (text.toLowerCase().includes(needle)) {
              matchedSnippet = buildSnippet(text, needle);
            }
          }
        }
      } catch {
        // 容错跳过半行
      }
    }

    const cleanedPrompt = firstUserPrompt
      .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
      .trim();
    const title =
      sessionName || (cleanedPrompt ? cleanedPrompt.replace(/\s+/g, ' ').slice(0, 48) : '空白会话');
    const cwd = header.cwd || '';

    const session: NativeSessionSummary = {
      filePath: item.filePath,
      sessionId: header.id,
      cwd,
      title,
      updatedAt: item.mtimeMs,
      entryCount: Math.max(0, lines.length - 1),
      archived: Boolean(archivedSessionIds?.has(header.id)),
    };

    if (!needle || title.toLowerCase().includes(needle) || cwd.toLowerCase().includes(needle)) {
      hits.push({ session, matchType: 'title', snippet: cwd });
    } else if (matchedSnippet) {
      hits.push({ session, matchType: 'content', snippet: matchedSnippet });
    }
  }

  return hits;
}
