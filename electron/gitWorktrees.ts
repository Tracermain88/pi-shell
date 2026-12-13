/**
 * ============================================================
 * 【模块说明】D 盘 Git Worktree 并发隔离工作区管理器（electron/gitWorktrees.ts）
 * 【核心价值】
 *   当需要在同一个 Git 仓库里同时跑多个后台 Pi 会话时，通过标准 `git worktree add`
 *   在 `<agent-dir>/worktrees/`（D 盘）自动开辟独立工作目录与临时分支 `pi/wt-...`，
 *   彻底避免多任务并发改同一份代码互相覆盖；完成后可在抽屉中一键本地合并回主分支或清理！
 * ============================================================
 */
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { resolveWindowsGitBinary } from './gitChanges';
import { buildPiChildEnv, resolvePiAgentDir } from './piRpcBridge';

export interface GitWorktreeEntry {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  isManaged: boolean;
}

export interface GitWorktreeInfo {
  isGitRepo: boolean;
  repoRoot: string;
  mainRepoRoot: string;
  isManagedWorktree: boolean;
  branch: string;
  mainBranch: string;
  worktrees: GitWorktreeEntry[];
}

function getManagedWorktreesRoot(): string {
  const dir = path.join(resolvePiAgentDir(), 'worktrees');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function normPath(p: string): string {
  return path.resolve(p).replace(/\//g, '\\').toLowerCase();
}

function resolveGitBin(): string {
  return resolveWindowsGitBinary();
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 20000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      resolveGitBin(),
      ['-c', 'core.quotepath=false', ...args],
      {
        cwd,
        env: buildPiChildEnv(resolvePiAgentDir()),
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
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

function parseWorktreeListPorcelain(raw: string, managedRootNorm: string): GitWorktreeEntry[] {
  const blocks = raw.trim().split(/\r?\n\r?\n/).filter(Boolean);
  const items: GitWorktreeEntry[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/);
    let wtPath = '';
    let head = '';
    let branch = '';
    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        wtPath = path.resolve(line.slice('worktree '.length).trim());
      } else if (line.startsWith('HEAD ')) {
        head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
      }
    }
    if (!wtPath) continue;
    const managedPrefix = managedRootNorm.endsWith('\\') ? managedRootNorm : `${managedRootNorm}\\`;
    items.push({
      path: wtPath,
      head,
      branch: branch || '(detached)',
      isMain: i === 0,
      isManaged: normPath(wtPath).startsWith(managedPrefix),
    });
  }
  return items;
}

/** 探查当前目录是否为 Git 仓库及是否处于 Pi 管理的隔离 Worktree 中 */
export async function inspectGitWorktree(cwd: string): Promise<GitWorktreeInfo> {
  const empty: GitWorktreeInfo = {
    isGitRepo: false,
    repoRoot: '',
    mainRepoRoot: '',
    isManagedWorktree: false,
    branch: '',
    mainBranch: '',
    worktrees: [],
  };
  if (!cwd || !fs.existsSync(cwd)) return empty;

  const topRes = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (topRes.code !== 0) return empty;
  const repoRoot = path.resolve(topRes.stdout.trim());

  const listRes = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
  if (listRes.code !== 0) return empty;

  const managedRootNorm = normPath(getManagedWorktreesRoot());
  const worktrees = parseWorktreeListPorcelain(listRes.stdout, managedRootNorm);
  const mainEntry = worktrees.find((w) => w.isMain) || worktrees[0];
  const curNorm = normPath(repoRoot);
  const curEntry = worktrees.find((w) => normPath(w.path) === curNorm);

  return {
    isGitRepo: true,
    repoRoot,
    mainRepoRoot: mainEntry?.path || repoRoot,
    isManagedWorktree: Boolean(curEntry?.isManaged),
    branch: curEntry?.branch || '',
    mainBranch: mainEntry?.branch || 'main',
    worktrees,
  };
}

/** 在 D 盘数据目录下为当前仓库创建一个全新隔离的 Git Worktree 分支目录 */
export async function createGitWorktree(cwd: string): Promise<{
  success: boolean;
  worktreePath?: string;
  branch?: string;
  mainRepoRoot?: string;
  error?: string;
}> {
  const info = await inspectGitWorktree(cwd);
  if (!info.isGitRepo) {
    return { success: false, error: '当前工作区不是 Git 仓库，无法创建隔离 Worktree' };
  }

  const repoName =
    path
      .basename(info.mainRepoRoot)
      .replace(/[^\p{L}\p{N}._-]/gu, '_')
      .replace(/^_+|_+$/g, '') || 'repo';
  const now = new Date();
  const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  const rand = crypto.randomBytes(2).toString('hex');
  const branch = `pi/wt-${stamp}-${rand}`;
  const worktreePath = path.join(getManagedWorktreesRoot(), `${repoName}-${stamp}-${rand}`);

  const addRes = await runGit(info.mainRepoRoot, ['worktree', 'add', '-b', branch, worktreePath, 'HEAD']);
  if (addRes.code !== 0) {
    return {
      success: false,
      error: addRes.stderr.trim() || addRes.stdout.trim() || '创建 Git Worktree 失败（请确认仓库至少有一次提交）',
    };
  }

  return {
    success: true,
    worktreePath,
    branch,
    mainRepoRoot: info.mainRepoRoot,
  };
}

/**
 * 将隔离 Worktree 分支以纯本地方式合并回主工作区（绝不自动 push）
 * 若 Worktree 里有未提交改动，会提示先在抽屉里本地提交再合并，确保 100% 可控。
 */
export async function mergeGitWorktreeToMain(worktreePath: string): Promise<{
  success: boolean;
  mainRepoRoot?: string;
  summary?: string;
  error?: string;
}> {
  const info = await inspectGitWorktree(worktreePath);
  if (!info.isGitRepo || !info.isManagedWorktree) {
    return { success: false, error: '当前目录不是由 Pi Shell 创建的隔离 Worktree' };
  }
  if (!info.branch || info.branch === '(detached)') {
    return {
      success: false,
      error: '当前 Worktree 处于游离 HEAD（detached HEAD）状态，请先切回有效分支后再合并',
    };
  }
  if (!info.mainBranch || info.mainBranch === '(detached)') {
    return {
      success: false,
      error: `主工作区 (${path.basename(info.mainRepoRoot)}) 处于游离 HEAD（detached HEAD）状态，请先在主工作区检出目标分支后再合并`,
    };
  }

  // 1. 检查 Worktree 是否有未提交改动
  const wtStatus = await runGit(info.repoRoot, ['status', '--porcelain']);
  if (wtStatus.stdout.trim()) {
    return {
      success: false,
      error: '请先在下方填写提交说明并点击「本地提交」，把当前 Worktree 的改动落盘后再合并回主分支',
    };
  }

  // 2. 检查主工作区是否干净（防冲掉用户主目录未提交改动）
  const mainStatus = await runGit(info.mainRepoRoot, ['status', '--porcelain']);
  if (mainStatus.stdout.trim()) {
    return {
      success: false,
      error: `主工作区 (${path.basename(info.mainRepoRoot)}) 存在未提交改动，请先处理后再合并，避免冲突覆盖`,
    };
  }

  // 3. 在主工作区执行本地 merge（绝不 push）
  const mergeRes = await runGit(info.mainRepoRoot, ['merge', '--no-edit', info.branch]);
  if (mergeRes.code !== 0) {
    // 合并冲突时自动回退 merge 状态，保持主工作区干净安全
    await runGit(info.mainRepoRoot, ['merge', '--abort']);
    return {
      success: false,
      error: `合并到 ${info.mainBranch} 时存在代码冲突，已安全取消合并：${mergeRes.stderr.trim() || mergeRes.stdout.trim()}`,
    };
  }

  return {
    success: true,
    mainRepoRoot: info.mainRepoRoot,
    summary: `已将分支 ${info.branch} 本地合并至 ${info.mainBranch}`,
  };
}

/** 清理并删除指定的 Pi 隔离 Worktree 目录与已合并临时分支 */
export async function removeGitWorktree(worktreePath: string): Promise<{
  success: boolean;
  mainRepoRoot?: string;
  error?: string;
}> {
  const info = await inspectGitWorktree(worktreePath);
  if (!info.isGitRepo || !info.isManagedWorktree) {
    return { success: false, error: '仅允许清理 Pi Shell 创建的隔离 Worktree 目录' };
  }

  const rmRes = await runGit(info.mainRepoRoot, ['worktree', 'remove', '--force', info.repoRoot]);
  if (rmRes.code !== 0) {
    return {
      success: false,
      error: rmRes.stderr.trim() || rmRes.stdout.trim() || '移除 Worktree 失败（请确认没有程序占用目录）',
    };
  }

  if (info.branch && info.branch.startsWith('pi/wt-')) {
    await runGit(info.mainRepoRoot, ['branch', '-D', info.branch]);
  }

  return {
    success: true,
    mainRepoRoot: info.mainRepoRoot,
  };
}
