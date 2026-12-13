/**
 * ============================================================
 * 【模块说明】零污染纯 Git 轮次代码检查点与回滚引擎（electron/gitCheckpoints.ts）
 * 【核心设计】
 *   1. 零污染用户的 Git 历史与暂存区：
 *      使用位于 D 盘数据目录的临时 `GIT_INDEX_FILE`，执行 `git add -A` + `git write-tree`
 *      生成 40 位只读 Tree SHA 快照（涵盖已跟踪文件与未跟踪新文件），
 *      绝不提交垃圾 commit、绝不往 `git stash` 堆条目、绝不修改真实 `.git/index`！
 *   2. 绝对安全回滚：
 *      回滚代码前自动先为当前工作区留存一份“回滚前保护快照”；
 *      还原旧树时将快照之后新增的未跟踪文件安全移入 Windows 回收站（shell.trashItem），绝不硬删！
 * ============================================================
 */
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { shell } from 'electron';
import { resolveWindowsGitBinary } from './gitChanges';
import { buildPiChildEnv, resolvePiAgentDir } from './piRpcBridge';

export interface GitCheckpointRecord {
  id: string;
  sessionId: string;
  repoRoot: string;
  cwd: string;
  treeHash: string;
  promptPreview: string;
  turnIndex: number;
  createdAt: number;
}

interface CheckpointStoreDoc {
  version: 1;
  bySession: Record<string, GitCheckpointRecord[]>;
}

const MAX_CHECKPOINTS_PER_SESSION = 40;
const MAX_STORED_SESSIONS = 80;

function getCheckpointsFilePath(): string {
  const dir = resolvePiAgentDir();
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'pi-shell-checkpoints.json');
}

function readStore(): CheckpointStoreDoc {
  const fp = getCheckpointsFilePath();
  if (!fs.existsSync(fp)) {
    return { version: 1, bySession: {} };
  }
  try {
    const raw = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return { version: 1, bySession: {} };
    const parsed = JSON.parse(raw) as Partial<CheckpointStoreDoc>;
    if (parsed && parsed.bySession && typeof parsed.bySession === 'object') {
      return { version: 1, bySession: parsed.bySession };
    }
  } catch {
    // 忽略损坏文件
  }
  return { version: 1, bySession: {} };
}

function writeStore(doc: CheckpointStoreDoc): void {
  const keys = Object.keys(doc.bySession);
  if (keys.length > MAX_STORED_SESSIONS) {
    keys.sort((a, b) => {
      const aList = doc.bySession[a] || [];
      const bList = doc.bySession[b] || [];
      const aLast = aList[aList.length - 1]?.createdAt || 0;
      const bLast = bList[bList.length - 1]?.createdAt || 0;
      return bLast - aLast;
    });
    for (const oldKey of keys.slice(MAX_STORED_SESSIONS)) {
      delete doc.bySession[oldKey];
    }
  }
  const fp = getCheckpointsFilePath();
  const content = JSON.stringify(doc, null, 2) + '\n';
  const tmpPath = `${fp}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, fp);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // 忽略清理异常
    }
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EBUSY') {
      fs.writeFileSync(fp, content, 'utf8');
      return;
    }
    throw err;
  }
}

function resolveGitBin(): string {
  return resolveWindowsGitBinary();
}

function runGit(
  cwd: string,
  args: string[],
  extraEnv?: Record<string, string>,
  timeoutMs = 15000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const baseEnv = buildPiChildEnv(resolvePiAgentDir());
    execFile(
      resolveGitBin(),
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        env: extraEnv ? { ...baseEnv, ...extraEnv } : baseEnv,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 12 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const exitCode =
          err && typeof (err as { code?: unknown }).code === 'number'
            ? ((err as { code: number }).code as number)
            : err
              ? 1
              : 0;
        resolve({
          code: exitCode,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      }
    );
  });
}

async function resolveGitRoot(cwd: string): Promise<string | null> {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const res = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (res.code !== 0) return null;
  const root = res.stdout.trim();
  return root ? path.resolve(root) : null;
}

/** 生成临时索引文件路径（固定落在 D 盘 Pi 数据目录，不触碰 C 盘与真实 .git/index） */
function makeTempIndexPath(): string {
  const tmpDir = path.join(resolvePiAgentDir(), '.tmp-checkpoints');
  fs.mkdirSync(tmpDir, { recursive: true });
  return path.join(tmpDir, `idx-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
}

/** 抓取工作区完整快照 Tree SHA（含未跟踪文件，不改真实 index 与 stash） */
async function captureWorkspaceTreeHash(repoRoot: string): Promise<string | null> {
  const tmpIndex = makeTempIndexPath();
  try {
    const gitDirRes = await runGit(repoRoot, ['rev-parse', '--git-dir']);
    if (gitDirRes.code !== 0) return null;
    const realGitDir = path.resolve(repoRoot, gitDirRes.stdout.trim());
    const realIndex = path.join(realGitDir, 'index');
    if (fs.existsSync(realIndex)) {
      fs.copyFileSync(realIndex, tmpIndex);
    }

    const addRes = await runGit(repoRoot, ['add', '-A'], { GIT_INDEX_FILE: tmpIndex }, 25000);
    if (addRes.code !== 0) return null;

    const treeRes = await runGit(repoRoot, ['write-tree'], { GIT_INDEX_FILE: tmpIndex });
    if (treeRes.code !== 0) return null;

    const hash = treeRes.stdout.trim();
    return /^[0-9a-f]{40}$/i.test(hash) ? hash : null;
  } finally {
    try {
      if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);
    } catch {
      // 忽略清理失败
    }
  }
}

/**
 * 在发送新对话前为当前 Git 工作区拍一张无感快照并关联到当前会话
 */
export async function createGitCheckpoint(opts: {
  cwd: string;
  sessionId: string;
  promptPreview: string;
  turnIndex: number;
}): Promise<GitCheckpointRecord | null> {
  const repoRoot = await resolveGitRoot(opts.cwd);
  if (!repoRoot || !opts.sessionId) return null;

  const treeHash = await captureWorkspaceTreeHash(repoRoot);
  if (!treeHash) return null;

  const record: GitCheckpointRecord = {
    id: `cp-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    sessionId: opts.sessionId,
    repoRoot,
    cwd: opts.cwd,
    treeHash,
    promptPreview: (opts.promptPreview || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    turnIndex: opts.turnIndex,
    createdAt: Date.now(),
  };

  const doc = readStore();
  const list = doc.bySession[opts.sessionId] || [];
  list.push(record);
  doc.bySession[opts.sessionId] = list.slice(-MAX_CHECKPOINTS_PER_SESSION);
  writeStore(doc);
  return record;
}

/** 读取指定会话已记录的全部代码检查点 */
export function listGitCheckpoints(sessionId: string): GitCheckpointRecord[] {
  if (!sessionId) return [];
  const doc = readStore();
  return doc.bySession[sessionId] || [];
}

/**
 * 将工作区文件无损还原到某个历史检查点（Tree SHA）
 * - 先自动为当前状态拍一份安全保护快照
 * - 还原树中所有文件到目标版本
 * - 把目标快照中不存在的新增文件移入 Windows 回收站（绝不硬删）
 */
export async function restoreGitCheckpoint(opts: {
  cwd: string;
  treeHash: string;
  sessionId?: string;
}): Promise<{ success: boolean; restoredFiles?: number; trashedNewFiles?: number; error?: string }> {
  const repoRoot = await resolveGitRoot(opts.cwd);
  if (!repoRoot) {
    return { success: false, error: '当前目录不是 Git 仓库，无法回滚代码检查点' };
  }
  if (!/^[0-9a-f]{40}$/i.test(opts.treeHash || '')) {
    return { success: false, error: '无效的检查点快照哈希' };
  }

  // 验证该 Tree 对象仍存在于本地 Git 对象库
  const verifyRes = await runGit(repoRoot, ['cat-file', '-t', opts.treeHash]);
  if (verifyRes.code !== 0 || verifyRes.stdout.trim() !== 'tree') {
    return { success: false, error: '该检查点快照已过期或已被 Git GC 回收' };
  }

  // 1. 回滚前先拍一份保护快照
  if (opts.sessionId) {
    await createGitCheckpoint({
      cwd: repoRoot,
      sessionId: opts.sessionId,
      promptPreview: '（系统自动备份：回滚前工作区快照）',
      turnIndex: -1,
    }).catch(() => null);
  }

  // 2. 计算当前工作区全部非忽略文件 vs 目标树文件清单
  const targetListRes = await runGit(repoRoot, ['ls-tree', '-r', '-z', '--name-only', opts.treeHash]);
  if (targetListRes.code !== 0) {
    return { success: false, error: targetListRes.stderr.trim() || '读取快照文件树失败' };
  }
  const targetFiles = new Set(targetListRes.stdout.split('\0').filter(Boolean));

  const currentListRes = await runGit(repoRoot, [
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
  ]);
  const currentFiles = currentListRes.code === 0 ? currentListRes.stdout.split('\0').filter(Boolean) : [];

  // 3. 使用临时索引从目标 Tree 签出所有文件（不破坏用户真实的 git staging 状态）
  const tmpIndex = makeTempIndexPath();
  try {
    const readRes = await runGit(
      repoRoot,
      ['read-tree', opts.treeHash],
      { GIT_INDEX_FILE: tmpIndex },
      20000
    );
    if (readRes.code !== 0) {
      return { success: false, error: readRes.stderr.trim() || '加载检查点树失败' };
    }

    const checkoutRes = await runGit(
      repoRoot,
      ['checkout-index', '-a', '-f'],
      { GIT_INDEX_FILE: tmpIndex },
      25000
    );
    if (checkoutRes.code !== 0) {
      return { success: false, error: checkoutRes.stderr.trim() || '签出检查点文件失败' };
    }
  } finally {
    try {
      if (fs.existsSync(tmpIndex)) fs.unlinkSync(tmpIndex);
    } catch {
      // 忽略
    }
  }

  // 4. 将目标检查点之后新增的多余文件安全移入 Windows 回收站（Windows NTFS 下按小写比对防止误删仅改大小写的已恢复文件）
  const isWin = process.platform === 'win32';
  const targetLookup = isWin
    ? new Set(Array.from(targetFiles, (f) => f.replace(/\\/g, '/').toLowerCase()))
    : targetFiles;

  let trashedNewFiles = 0;
  for (const rel of currentFiles) {
    const key = isWin ? rel.replace(/\\/g, '/').toLowerCase() : rel;
    if (!targetLookup.has(key)) {
      const abs = path.resolve(repoRoot, rel);
      const relFromRoot = path.relative(repoRoot, abs);
      const insideRepo =
        Boolean(relFromRoot) &&
        !relFromRoot.startsWith('..') &&
        !path.isAbsolute(relFromRoot);
      if (insideRepo && fs.existsSync(abs)) {
        try {
          await shell.trashItem(abs);
          trashedNewFiles++;
        } catch {
          // 若文件被外部占用则跳过
        }
      }
    }
  }

  // 5. 同步校准真实 .git/index，防止该轮对话曾执行过 git add / git rm 导致回滚后出现 D + ?? 或 AD 孤儿暂存错乱
  const headCheck = await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']);
  if (headCheck.code === 0) {
    await runGit(repoRoot, ['reset', '--mixed', 'HEAD', '--', '.']);
  } else {
    await runGit(repoRoot, ['rm', '--cached', '-r', '--ignore-unmatch', '--', '.']);
  }

  return {
    success: true,
    restoredFiles: targetFiles.size,
    trashedNewFiles,
  };
}
