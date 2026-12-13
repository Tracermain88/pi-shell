/**
 * ============================================================
 * 【模块说明】工作区 Git 改动总览与单文件 Diff 服务（electron/gitChanges.ts）
 * 【核心原则】
 *   1. 纯本地只读视图 + 显式用户操作，0 Token 开销，绝不修改 Pi 系统提示词或核心行为；
 *   2. 严格使用 `-c core.quotepath=false` 与 `-z` NUL 分隔解析，100% 兼容中文路径与 Windows 空格路径；
 *   3. 撤销未跟踪新文件走 Windows 回收站（shell.trashItem），提交严格仅限本地 `git commit`，绝不擅自 push。
 * ============================================================
 */
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { shell } from 'electron';
import { buildPiChildEnv } from './piRpcBridge';

export type GitFileChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';

export interface GitChangedFile {
  relPath: string;
  oldPath?: string;
  absPath: string;
  basename: string;
  dirLabel: string;
  status: GitFileChangeKind;
  staged: boolean;
  added: number;
  removed: number;
  isBinary?: boolean;
}

export interface GitWorkspaceStatus {
  isGitRepo: boolean;
  repoRoot: string;
  branch: string;
  files: GitChangedFile[];
  totalAdded: number;
  totalRemoved: number;
  error?: string;
}

export interface GitDiffLine {
  type: 'hunk' | 'add' | 'del' | 'ctx';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface GitFileDiffResult {
  ok: boolean;
  relPath: string;
  absPath: string;
  status: GitFileChangeKind;
  isBinary?: boolean;
  truncated?: boolean;
  added: number;
  removed: number;
  lines: GitDiffLine[];
  error?: string;
}

const MAX_DIFF_BYTES = 260 * 1024;
const MAX_DIFF_LINES = 2500;

export function resolveWindowsGitBinary(): string {
  if (process.platform !== 'win32') {
    return 'git';
  }
  const rawPath = process.env.Path || process.env.PATH || '';
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates: string[] = [
    'D:\\aiwork\\dev-env\\PortableGit\\cmd\\git.exe',
    'D:\\aiwork\\dev-env\\PortableGit\\bin\\git.exe',
    ...rawPath
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => path.join(d, 'git.exe')),
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files\\Git\\bin\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    localAppData ? path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe') : '',
  ].filter(Boolean);

  if (localAppData) {
    const wingetPkgRoot = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetPkgRoot)) {
      try {
        for (const entry of fs.readdirSync(wingetPkgRoot, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.startsWith('Git.')) {
            candidates.push(path.join(wingetPkgRoot, entry.name, 'cmd', 'git.exe'));
          }
        }
      } catch {
        // 忽略目录枚举异常
      }
    }
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'git';
}

function resolveGitBinary(): string {
  return resolveWindowsGitBinary();
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 12000
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const gitBin = resolveGitBinary();
    execFile(
      gitBin,
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: buildPiChildEnv(),
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as NodeJS.ErrnoException).code === 'number'
            ? Number((err as NodeJS.ErrnoException).code)
            : null;
          resolve({
            ok: false,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' && stderr.trim() ? stderr.trim() : err.message,
            code,
          });
        } else {
          resolve({
            ok: true,
            stdout: typeof stdout === 'string' ? stdout : '',
            stderr: typeof stderr === 'string' ? stderr : '',
            code: 0,
          });
        }
      }
    );
  });
}

function isInsideRepo(repoRoot: string, targetAbs: string): boolean {
  const normRoot = path.resolve(repoRoot).toLowerCase();
  const normTarget = path.resolve(targetAbs).toLowerCase();
  return normTarget === normRoot || normTarget.startsWith(`${normRoot}${path.sep}`);
}

function parseNumstatZ(output: string): Map<string, { added: number; removed: number; isBinary: boolean }> {
  const map = new Map<string, { added: number; removed: number; isBinary: boolean }>();
  if (!output) return map;
  const parts = output.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(entry);
    if (!m) continue;
    const isBinary = m[1] === '-' || m[2] === '-';
    const added = isBinary ? 0 : parseInt(m[1], 10) || 0;
    const removed = isBinary ? 0 : parseInt(m[2], 10) || 0;
    let relPath = m[3];
    // 重命名条目在 -z 下格式为 "\t\t" 后跟两个 NUL 字段（oldPath, newPath）
    if (!relPath && i + 2 < parts.length) {
      relPath = parts[i + 2];
      i += 2;
    }
    if (relPath) {
      const key = relPath.replace(/\\/g, '/');
      const prev = map.get(key);
      map.set(key, {
        added: (prev?.added || 0) + added,
        removed: (prev?.removed || 0) + removed,
        isBinary: Boolean(prev?.isBinary || isBinary),
      });
    }
  }
  return map;
}

function countUntrackedLines(absPath: string): { lines: number; isBinary: boolean } {
  try {
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) return { lines: 0, isBinary: false };
    if (stat.size === 0) return { lines: 0, isBinary: false };
    const sampleSize = Math.min(stat.size, 8192);
    const fd = fs.openSync(absPath, 'r');
    const sample = Buffer.alloc(sampleSize);
    try {
      fs.readSync(fd, sample, 0, sampleSize, 0);
    } finally {
      fs.closeSync(fd);
    }
    for (let i = 0; i < sample.length; i++) {
      if (sample[i] === 0) return { lines: 0, isBinary: true };
    }
    if (stat.size > MAX_DIFF_BYTES) {
      return { lines: Math.round(stat.size / 42), isBinary: false };
    }
    const text = fs.readFileSync(absPath, 'utf8');
    if (!text) return { lines: 0, isBinary: false };
    const count = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
    return { lines: count, isBinary: false };
  } catch {
    return { lines: 0, isBinary: false };
  }
}

/** 获取工作区 Git 变更文件列表、分支名与总增删行统计 */
export async function getGitWorkspaceStatus(cwd: string): Promise<GitWorkspaceStatus> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isGitRepo: false, repoRoot: '', branch: '', files: [], totalAdded: 0, totalRemoved: 0 };
  }

  const rootRes = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!rootRes.ok || !rootRes.stdout.trim()) {
    return { isGitRepo: false, repoRoot: '', branch: '', files: [], totalAdded: 0, totalRemoved: 0 };
  }
  const repoRoot = path.resolve(rootRes.stdout.trim());

  const [branchRes, statusRes, unstagedNumRes, stagedNumRes] = await Promise.all([
    runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(repoRoot, ['status', '--porcelain=v1', '-uall', '-z']),
    runGit(repoRoot, ['diff', '--numstat', '-z']),
    runGit(repoRoot, ['diff', '--cached', '--numstat', '-z']),
  ]);

  let branch = branchRes.ok && branchRes.stdout.trim() ? branchRes.stdout.trim() : '';
  if (!branch) {
    const symRes = await runGit(repoRoot, ['symbolic-ref', '--short', 'HEAD']);
    branch = symRes.ok && symRes.stdout.trim() ? symRes.stdout.trim() : 'main';
  }
  if (!statusRes.ok) {
    return {
      isGitRepo: true,
      repoRoot,
      branch,
      files: [],
      totalAdded: 0,
      totalRemoved: 0,
      error: statusRes.stderr,
    };
  }

  const unstagedStats = parseNumstatZ(unstagedNumRes.stdout);
  const stagedStats = parseNumstatZ(stagedNumRes.stdout);

  const files: GitChangedFile[] = [];
  const tokens = statusRes.stdout.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec || rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    let relPath = rec.slice(3);
    let oldPath: string | undefined;
    // 重命名/拷贝在 porcelain -z 中后跟原路径 token，必须保留供安全撤销使用
    if ((x === 'R' || x === 'C' || y === 'R' || y === 'C') && i + 1 < tokens.length) {
      oldPath = tokens[i + 1].replace(/\\/g, '/');
      i += 1;
    }
    relPath = relPath.replace(/\\/g, '/');
    const absPath = path.resolve(repoRoot, relPath);
    const basename = path.posix.basename(relPath);
    const dirName = path.posix.dirname(relPath);
    const dirLabel = dirName === '.' ? '' : dirName;

    let status: GitFileChangeKind = 'modified';
    if (x === '?' && y === '?') status = 'untracked';
    else if (x === 'R' || y === 'R') status = 'renamed';
    else if (x === 'A' || y === 'A' || x === 'C' || y === 'C') status = 'added';
    else if (x === 'D' || y === 'D') status = 'deleted';
    else status = 'modified';

    const staged = x !== ' ' && x !== '?';
    let added = 0;
    let removed = 0;
    let isBinary = false;

    if (status === 'untracked') {
      const info = countUntrackedLines(absPath);
      added = info.lines;
      isBinary = info.isBinary;
    } else {
      const u = unstagedStats.get(relPath);
      const s = stagedStats.get(relPath);
      added = (u?.added || 0) + (s?.added || 0);
      removed = (u?.removed || 0) + (s?.removed || 0);
      isBinary = Boolean(u?.isBinary || s?.isBinary);
    }

    files.push({
      relPath,
      oldPath,
      absPath,
      basename,
      dirLabel,
      status,
      staged,
      added,
      removed,
      isBinary,
    });
  }

  // 排序：修改 > 新增/未跟踪 > 重命名 > 删除
  const rank: Record<GitFileChangeKind, number> = {
    modified: 0,
    added: 1,
    untracked: 2,
    renamed: 3,
    deleted: 4,
  };
  files.sort((a, b) => rank[a.status] - rank[b.status] || a.relPath.localeCompare(b.relPath));

  let totalAdded = 0;
  let totalRemoved = 0;
  for (const f of files) {
    totalAdded += f.added;
    totalRemoved += f.removed;
  }

  return {
    isGitRepo: true,
    repoRoot,
    branch,
    files,
    totalAdded,
    totalRemoved,
  };
}

/** 解析标准 unified diff 文本为带行号的结构化行数组 */
function parseUnifiedDiff(rawDiff: string): {
  lines: GitDiffLine[];
  added: number;
  removed: number;
  isBinary: boolean;
  truncated: boolean;
} {
  if (/^Binary files .* differ$/m.test(rawDiff) || /^GIT binary patch$/m.test(rawDiff)) {
    return { lines: [], added: 0, removed: 0, isBinary: true, truncated: false };
  }

  const rawLines = rawDiff.split(/\r?\n/);
  const lines: GitDiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let added = 0;
  let removed = 0;
  let inHunk = false;
  let truncated = false;

  for (const raw of rawLines) {
    if (lines.length >= MAX_DIFF_LINES) {
      truncated = true;
      break;
    }
    if (raw.startsWith('@@')) {
      inHunk = true;
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) {
        oldLine = parseInt(m[1], 10);
        newLine = parseInt(m[2], 10);
      }
      lines.push({ type: 'hunk', text: raw });
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith('\\ No newline at end of file')) continue;

    if (raw.startsWith('+')) {
      added += 1;
      lines.push({ type: 'add', text: raw.slice(1), newLine: newLine++ });
    } else if (raw.startsWith('-')) {
      removed += 1;
      lines.push({ type: 'del', text: raw.slice(1), oldLine: oldLine++ });
    } else if (raw.startsWith(' ')) {
      lines.push({ type: 'ctx', text: raw.slice(1), oldLine: oldLine++, newLine: newLine++ });
    }
  }

  return { lines, added, removed, isBinary: false, truncated };
}

/** 读取单个变更文件的红绿行级 Diff */
export async function getGitFileDiff(
  cwd: string,
  relPath: string,
  status: GitFileChangeKind,
  oldPath?: string
): Promise<GitFileDiffResult> {
  const rootRes = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!rootRes.ok || !rootRes.stdout.trim()) {
    return {
      ok: false,
      relPath,
      absPath: '',
      status,
      added: 0,
      removed: 0,
      lines: [],
      error: '当前工作区不是 Git 仓库',
    };
  }
  const repoRoot = path.resolve(rootRes.stdout.trim());
  const cleanRel = relPath.replace(/\\/g, '/');
  const absPath = path.resolve(repoRoot, cleanRel);

  if (!isInsideRepo(repoRoot, absPath)) {
    return {
      ok: false,
      relPath: cleanRel,
      absPath,
      status,
      added: 0,
      removed: 0,
      lines: [],
      error: '路径超出工作区范围',
    };
  }

  // 未跟踪新文件：直接安全读取为全增行视图
  if (status === 'untracked') {
    try {
      const stat = fs.statSync(absPath);
      if (!stat.isFile()) {
        return { ok: true, relPath: cleanRel, absPath, status, added: 0, removed: 0, lines: [] };
      }
      const info = countUntrackedLines(absPath);
      if (info.isBinary) {
        return {
          ok: true,
          relPath: cleanRel,
          absPath,
          status,
          isBinary: true,
          added: 0,
          removed: 0,
          lines: [],
        };
      }
      const truncated = stat.size > MAX_DIFF_BYTES;
      const fd = fs.openSync(absPath, 'r');
      const buf = Buffer.alloc(Math.min(stat.size, MAX_DIFF_BYTES));
      try {
        fs.readSync(fd, buf, 0, buf.length, 0);
      } finally {
        fs.closeSync(fd);
      }
      const rawLines = buf.toString('utf8').split(/\r?\n/);
      const capped = rawLines.slice(0, MAX_DIFF_LINES);
      const lines: GitDiffLine[] = [
        { type: 'hunk', text: `@@ -0,0 +1,${capped.length} @@ 新建文件` },
        ...capped.map((text, idx) => ({
          type: 'add' as const,
          text,
          newLine: idx + 1,
        })),
      ];
      return {
        ok: true,
        relPath: cleanRel,
        absPath,
        status,
        truncated: truncated || rawLines.length > MAX_DIFF_LINES,
        added: capped.length,
        removed: 0,
        lines,
      };
    } catch (err) {
      return {
        ok: false,
        relPath: cleanRel,
        absPath,
        status,
        added: 0,
        removed: 0,
        lines: [],
        error: err instanceof Error ? err.message : '读取新文件失败',
      };
    }
  }

  // 已跟踪文件：重命名时同时传入原路径与新路径并开启 -M，确保精确展示重命名行级差异而非误判为全文件新增
  const cleanOld =
    status === 'renamed' && typeof oldPath === 'string' && oldPath.trim()
      ? oldPath.trim().replace(/\\/g, '/')
      : '';
  const useRenamePair =
    Boolean(cleanOld) &&
    cleanOld !== cleanRel &&
    isInsideRepo(repoRoot, path.resolve(repoRoot, cleanOld));
  const pathArgs = useRenamePair ? [cleanOld, cleanRel] : [cleanRel];
  const renameFlags = useRenamePair ? ['-M'] : [];

  let diffRes = await runGit(repoRoot, ['diff', 'HEAD', ...renameFlags, '--unified=3', '--', ...pathArgs]);
  if (!diffRes.ok) {
    diffRes = await runGit(repoRoot, ['diff', '--cached', ...renameFlags, '--unified=3', '--', ...pathArgs]);
  }
  if (!diffRes.ok && !diffRes.stdout) {
    diffRes = await runGit(repoRoot, ['diff', ...renameFlags, '--unified=3', '--', ...pathArgs]);
  }

  if (!diffRes.ok && !diffRes.stdout) {
    return {
      ok: false,
      relPath: cleanRel,
      absPath,
      status,
      added: 0,
      removed: 0,
      lines: [],
      error: diffRes.stderr || '读取 Git Diff 失败',
    };
  }

  const parsed = parseUnifiedDiff(diffRes.stdout || '');
  return {
    ok: true,
    relPath: cleanRel,
    absPath,
    status,
    isBinary: parsed.isBinary,
    truncated: parsed.truncated,
    added: parsed.added,
    removed: parsed.removed,
    lines: parsed.lines,
  };
}

/** 安全撤销单个文件的改动（未跟踪新文件移入回收站，已跟踪文件恢复到 HEAD） */
export async function discardGitFileChanges(
  cwd: string,
  relPath: string,
  status: GitFileChangeKind,
  oldPath?: string
): Promise<{ success: boolean; error?: string }> {
  const rootRes = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!rootRes.ok || !rootRes.stdout.trim()) {
    return { success: false, error: '当前工作区不是 Git 仓库' };
  }
  const repoRoot = path.resolve(rootRes.stdout.trim());
  const cleanRel = relPath.replace(/\\/g, '/');
  const absPath = path.resolve(repoRoot, cleanRel);

  if (!isInsideRepo(repoRoot, absPath)) {
    return { success: false, error: '路径超出工作区范围' };
  }

  if (status === 'untracked') {
    try {
      if (fs.existsSync(absPath)) {
        await shell.trashItem(absPath);
      }
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : '移入回收站失败',
      };
    }
  }

  if (status === 'added') {
    // 刚 git add 的新文件：先撤出暂存区（空仓尚无 HEAD 时回退 git rm --cached），再安全移入回收站
    const resetRes = await runGit(repoRoot, ['reset', 'HEAD', '--', cleanRel]);
    if (!resetRes.ok) {
      await runGit(repoRoot, ['rm', '--cached', '--', cleanRel]);
    }
    try {
      if (fs.existsSync(absPath)) {
        await shell.trashItem(absPath);
      }
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : '撤销新增文件失败',
      };
    }
  }

  if (status === 'renamed' && oldPath) {
    const cleanOld = oldPath.replace(/\\/g, '/');
    const oldAbs = path.resolve(repoRoot, cleanOld);
    if (!isInsideRepo(repoRoot, oldAbs)) {
      return { success: false, error: '原文件路径超出工作区范围' };
    }
    await runGit(repoRoot, ['reset', 'HEAD', '--', cleanRel, cleanOld]);
    const restoreOld = await runGit(repoRoot, ['checkout', '--', cleanOld]);
    if (!restoreOld.ok) {
      return { success: false, error: restoreOld.stderr || '恢复重命名前的原文件失败' };
    }
    if (absPath.toLowerCase() !== oldAbs.toLowerCase() && fs.existsSync(absPath)) {
      try {
        await shell.trashItem(absPath);
      } catch {
        // 忽略回收站失败
      }
    }
    return { success: true };
  }

  // 普通修改/删除：先取消暂存再签出 HEAD 版本
  await runGit(repoRoot, ['reset', 'HEAD', '--', cleanRel]);
  const res = await runGit(repoRoot, ['checkout', '--', cleanRel]);
  if (!res.ok) {
    return { success: false, error: res.stderr || '撤销文件改动失败' };
  }
  return { success: true };
}

/** 仅在本地执行 git commit（严禁自动 push 到远程！） */
export async function commitGitChanges(
  cwd: string,
  message: string
): Promise<{ success: boolean; commitHash?: string; error?: string }> {
  const trimmed = message.trim();
  if (!trimmed) {
    return { success: false, error: '请输入提交说明' };
  }

  const rootRes = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!rootRes.ok || !rootRes.stdout.trim()) {
    return { success: false, error: '当前工作区不是 Git 仓库' };
  }
  const repoRoot = path.resolve(rootRes.stdout.trim());

  const addRes = await runGit(repoRoot, ['add', '-A']);
  if (!addRes.ok) {
    return { success: false, error: addRes.stderr || '暂存改动失败' };
  }

  const commitRes = await runGit(repoRoot, ['commit', '-m', trimmed]);
  if (!commitRes.ok) {
    return { success: false, error: commitRes.stderr || commitRes.stdout || '本地提交失败' };
  }

  const hashRes = await runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
  return {
    success: true,
    commitHash: hashRes.ok ? hashRes.stdout.trim() : undefined,
  };
}
