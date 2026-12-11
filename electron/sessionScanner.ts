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

/** 解析单个原生 .jsonl 文件，提取会话摘要 */
function parseSessionFile(filePath: string): NativeSessionSummary | null {
  try {
    const stat = fs.statSync(filePath);
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n').filter((l) => l.trim().length > 0);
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
        if (targetNorm && parsed.cwd && normalizeDir(parsed.cwd) !== targetNorm) {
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
