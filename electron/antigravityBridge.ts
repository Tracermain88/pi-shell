/**
 * ============================================================
 * 【模块说明】Antigravity 可插拔桌面桥接模块（electron/antigravityBridge.ts）
 * 【核心职责】
 *   1. 实时探测 Antigravity 插件是否挂载（100% 可插拔，删除插件零残留、零报错）。
 *   2. 严格对齐插件数据目录 <agentDir>/antigravity：
 *      - config.json / accounts.json / model-catalog.json；
 *      - accounts.json 全量写入复用 accounts.lock（唯一 token 归属校验 + 10s 陈旧锁回收 + 抖动重试）
 *        与同目录 .tmp.<pid>.<rand> 原子 rename，防止与运行中的 Pi RPC Worker 并发冲突。
 *   3. 环境变量隔离、代理合并、agy usage 配额解析、agy models 模型折叠与官方 OAuth 交互式登录会话，
 *      全部与插件实现保持 100% 互通；所有子进程严禁 shell: true 并统一 windowsHide。
 *   4. 严禁向渲染层或日志泄漏任何 OAuth Token、密码或代理认证信息。
 * ============================================================
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolvePiAgentDir } from './piRpcBridge';

// ============================================================================
// 一、公共类型定义
// ============================================================================

export type AgyModelFamily = 'gemini' | 'claude';
export type AgyEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type AgyTransportMode = 'acp' | 'cli';
export type AgyPermissionMode = 'follow' | 'skip' | 'auto' | 'accept-edits' | 'plan';
export type AgyQuotaWindow = '5h' | '7d';
export type AgyFailureKind =
  | 'tos_violation'
  | 'quota'
  | 'effort_unsupported'
  | 'network'
  | 'auth'
  | 'context_overflow'
  | 'other';

export type AntigravityLoginStatus =
  | 'starting'
  | 'awaiting_code'
  | 'completing'
  | 'success'
  | 'error'
  | 'cancelled';

export interface AntigravityLoginEvent {
  accountId: string;
  status: AntigravityLoginStatus;
  authUrl?: string | null;
  message?: string;
  email?: string | null;
}

export interface AntigravityPluginInfo {
  installed: boolean;
  /** 磁盘上是否仍存在 Antigravity 插件源码（即使当前已在 settings.json 中停用，仍允许一键重新启用） */
  availableOnDisk: boolean;
  pluginPath: string;
  dataDir: string;
}

export interface AgyRuntimeConfig {
  transport: AgyTransportMode;
  permissionMode: AgyPermissionMode;
  agyBin: string;
  proxyUrl: string;
  timeoutMs: number;
  printTimeout: string;
  addDirs: string[];
  modelsCacheTtlMs: number;
}

export interface AgyFamilyCooldown {
  until: number;
  since: number;
  reason: string;
  consecutiveCount: number;
}

export interface AgyQuotaBucket {
  family: AgyModelFamily;
  window: AgyQuotaWindow;
  remainingPercent: number;
  resetsAt: string | null;
  label?: string;
}

export interface AgyQuotaSnapshot {
  fetchedAt: number;
  buckets: AgyQuotaBucket[];
  ok: boolean;
  error?: string;
}

export interface AgyAccount {
  id: string;
  alias: string;
  isPrimary: boolean;
  enabled: boolean;
  accountDir?: string;
  proxyUrl?: string;
  email?: string;
  authRequired: boolean;
  tosIsolated: boolean;
  tosIsolatedAt?: number;
  tosIsolationReason?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
  lastLoginAt?: number;
  lastError?: string;
  lastFailureKind?: AgyFailureKind;
  cooldowns: Partial<Record<AgyModelFamily, AgyFamilyCooldown>>;
  lastQuota?: AgyQuotaSnapshot;
  consecutiveQuotaErrors?: number;
}

export interface AgyPoolState {
  version: 1;
  preferredByFamily: Partial<Record<AgyModelFamily, string>>;
  accounts: AgyAccount[];
  updatedAt: number;
}

export interface AgyFoldedModel {
  id: string;
  name: string;
  family: AgyModelFamily;
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  supportedEfforts: AgyEffort[];
  defaultEffort: AgyEffort;
  effortToSlug: Partial<Record<AgyEffort, string>>;
  rawSlugs: string[];
}

export interface AgyModelCatalog {
  models: AgyFoldedModel[];
  fetchedAt: number;
  source: 'live' | 'cache' | 'fallback';
  agyVersion?: string;
}

export interface AntigravityPublicConfig {
  transport: AgyTransportMode;
  permissionMode: AgyPermissionMode;
  proxyUrl: string;
  timeoutMs: number;
}

export interface AntigravityActiveLogin {
  accountId: string;
  status: AntigravityLoginStatus;
  authUrl: string | null;
  message?: string;
  email?: string | null;
}

export interface AntigravityState {
  installed: boolean;
  /** 磁盘上是否仍存在插件目录（停用后为 true、物理删除后为 false，保持可插拔零残留） */
  availableOnDisk: boolean;
  pluginPath: string;
  dataDir: string;
  agyBin: string;
  agyVersion: string;
  config: AntigravityPublicConfig;
  accounts: AgyAccount[];
  preferredByFamily: Partial<Record<AgyModelFamily, string>>;
  catalog: AgyModelCatalog;
  activeLogin: AntigravityActiveLogin | null;
}

export interface AntigravityConfigPatch {
  transport?: AgyTransportMode;
  permissionMode?: AgyPermissionMode;
  proxyUrl?: string;
}

export interface AntigravityAccountPatch {
  id: string;
  alias?: string;
  enabled?: boolean;
  proxyUrl?: string;
  clearProxy?: boolean;
}

export interface AntigravityQuotaAccountResult {
  accountId: string;
  ok: boolean;
  error?: string;
}

export interface AntigravityQuotaResult {
  ok: boolean;
  state: AntigravityState;
  results: AntigravityQuotaAccountResult[];
}

export interface AntigravityAddAccountResult {
  account: AgyAccount;
  state: AntigravityState;
}

export interface AntigravityLoginStartResult {
  ok: boolean;
  accountId: string;
  state: AntigravityState;
  error?: string;
}

export interface AntigravityToggleResult {
  ok: boolean;
  enabled: boolean;
  state: AntigravityState;
  reloaded?: boolean;
  deferredUntilIdle?: boolean;
  error?: string;
}

// ============================================================================
// 二、基础工具：进程、文本脱敏、原子写、跨进程文件锁
// ============================================================================

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // 忙等兜底
    }
  }
}

function sanitizeArg(value: string): string {
  return String(value ?? '').replace(/\0/g, '');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactSensitiveText(input: string): string {
  return sanitizeArg(input ?? '')
    .replace(/(https?|socks5?):\/\/[^/\s:@]+:[^/\s@]+@/gi, '$1://***:***@')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/\b(?:sk|pk|AIza)[A-Za-z0-9._-]{10,}\b/g, '***')
    .replace(/(?:ya29\.|1\/\/)[A-Za-z0-9._-]+/g, '***');
}

function redactProxyUrl(raw: string | undefined | null): string {
  const cleaned = sanitizeArg(raw ?? '').trim();
  if (!cleaned) return '';
  // 先遮蔽 URL 中的认证段（user:pass@ 或 user@），再做通用敏感文本脱敏
  const masked = cleaned.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@]+)@/i, '$1***:***@');
  return redactSensitiveText(masked);
}

function safeErrorMessage(err: unknown): string {
  return redactSensitiveText(err instanceof Error ? err.message : String(err)).slice(0, 400);
}

interface KillableChild {
  pid?: number;
  exitCode?: number | null;
  kill?: (signal?: NodeJS.Signals | number) => boolean;
}

function safeChildKill(child: KillableChild): void {
  try {
    child.kill?.();
  } catch {
    // 进程可能已退出
  }
}

/** 清理整棵子进程树（Windows 使用 taskkill.exe /T /F /PID，shell: false） */
function killProcessTree(child: ChildProcess | KillableChild | null | undefined): void {
  if (!child) return;
  const pid =
    typeof child.pid === 'number' && Number.isFinite(child.pid) && child.pid > 0
      ? child.pid
      : undefined;

  if (process.platform === 'win32') {
    if (pid !== undefined) {
      let launched = false;
      try {
        const killer = spawn('taskkill.exe', ['/T', '/F', '/PID', String(pid)], {
          stdio: 'ignore',
          windowsHide: true,
          shell: false,
        });
        launched = true;
        killer.on('error', () => safeChildKill(child));
        killer.on('close', () => {
          if (child.exitCode === null || child.exitCode === undefined) safeChildKill(child);
        });
        killer.unref?.();
      } catch {
        launched = false;
      }
      if (!launched) safeChildKill(child);
      return;
    }
    safeChildKill(child);
    return;
  }

  if (pid !== undefined) {
    try {
      process.kill(-pid, 'SIGTERM');
      return;
    } catch {
      // 回退单进程 kill
    }
  }
  safeChildKill(child);
}

/** 原子写 JSON：同目录 .tmp.<pid>.<rand> + rename，Windows 瞬态占用带退避重试 */
function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    let lastErr: unknown;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException).code;
        if (
          process.platform === 'win32' &&
          (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')
        ) {
          sleepSync(20 * (attempt + 1) + Math.floor(Math.random() * 25));
          continue;
        }
        break;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // 忽略临时文件清理失败
    }
    throw err;
  }
}

interface LockPayload {
  pid?: number;
  at?: number;
  token?: string;
}

function readLockPayload(lockPath: string): LockPayload | null {
  try {
    const text = fs.readFileSync(lockPath, 'utf8');
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? (parsed as LockPayload) : null;
  } catch {
    return null;
  }
}

function lockRetryBackoff(): void {
  sleepSync(15 + Math.floor(Math.random() * 35));
}

/**
 * 跨进程文件锁：与插件 file-lock.ts 完全一致。
 * openSync(lockPath, "wx") + 唯一 token 归属校验 + 10s 陈旧锁回收 + 抖动重试。
 */
function withFileLockSync<T>(
  lockPath: string,
  fn: () => T,
  options: { timeoutMs?: number; staleMs?: number } = {},
): T {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const staleMs = options.staleMs ?? 10_000;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const token = `${process.pid}:${Date.now()}:${crypto.randomUUID()}`;

  let fd: number | null = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > staleMs) {
          try {
            const statAfter = fs.statSync(lockPath);
            if (Date.now() - statAfter.mtimeMs > staleMs) {
              fs.unlinkSync(lockPath);
            }
          } catch (statAfterErr) {
            if ((statAfterErr as NodeJS.ErrnoException).code === 'ENOENT') continue;
          }
        }
      } catch (statErr) {
        if ((statErr as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw statErr;
      }
      if (Date.now() >= deadline) {
        throw new Error(`获取跨进程文件锁超时：${lockPath}`);
      }
      lockRetryBackoff();
      continue;
    }
    try {
      fs.writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, at: Date.now(), token }),
        'utf8',
      );
    } catch (writeErr) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
      throw writeErr;
    }
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    const current = readLockPayload(lockPath);
    if (current && current.token === token) {
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkErr) {
        if ((unlinkErr as NodeJS.ErrnoException).code !== 'ENOENT') {
          // 忽略释放期竞争
        }
      }
    }
  }
}

// ============================================================================
// 三、插件实时探测（100% 可插拔）
// ============================================================================

function isFileSync(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function normalizeRelPath(raw: string): string {
  return sanitizeArg(raw)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function toRelIfInside(baseDir: string, targetDir: string): string | null {
  try {
    const rel = path.relative(path.resolve(baseDir), path.resolve(targetDir));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return normalizeRelPath(rel);
  } catch {
    return null;
  }
}

function wildcardToRegExp(pattern: string): RegExp {
  let source = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*';
        i += 1;
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  source += '$';
  return new RegExp(source);
}

interface ExclusionRule {
  pattern: string;
  baseDir: string;
}

function matchExclusionRule(targetDir: string, rule: ExclusionRule): boolean {
  const rel = toRelIfInside(rule.baseDir, targetDir);
  if (!rel) return false;
  const pattern = normalizeRelPath(rule.pattern);
  if (!pattern) return false;
  const candidates = [rel, `${rel}/index.ts`];
  if (!/[*?]/.test(pattern)) {
    const base = pattern.replace(/\/+$/, '');
    return candidates.some((item) => item === base || item.startsWith(`${base}/`));
  }
  if (pattern.endsWith('/**')) {
    const base = pattern.slice(0, -3).replace(/\/+$/, '');
    return candidates.some((item) => item === base || item.startsWith(`${base}/`));
  }
  const regex = wildcardToRegExp(pattern);
  return candidates.some((item) => regex.test(item) || regex.test(`${item}`));
}

function collectExclusionEntries(
  raw: unknown,
  baseDir: string,
  out: ExclusionRule[],
): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.startsWith('!')) {
        const pattern = normalizeRelPath(trimmed.slice(1));
        if (pattern) out.push({ pattern, baseDir });
      }
    } else if (isRecord(item)) {
      const value = typeof item.path === 'string' ? item.path : typeof item.source === 'string' ? item.source : '';
      const trimmed = value.trim();
      if (trimmed.startsWith('!')) {
        const pattern = normalizeRelPath(trimmed.slice(1));
        if (pattern) out.push({ pattern, baseDir });
      }
    }
  }
}

function collectExcludeField(raw: unknown, baseDir: string, out: ExclusionRule[]): void {
  if (!Array.isArray(raw)) return;
  for (const item of raw) {
    if (typeof item === 'string') {
      const pattern = normalizeRelPath(item.trim().replace(/^!/, ''));
      if (pattern) out.push({ pattern, baseDir });
    }
  }
}

function expandHomePath(raw: string): string {
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

function resolveSettingsEntryPath(raw: string, baseDir: string): string | null {
  let value = sanitizeArg(raw).trim();
  if (!value) return null;
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (/^(npm|git|https?|ssh):/i.test(value)) return null;
  if (/^file:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      value = decodeURIComponent(parsed.pathname);
      if (/^\/[A-Za-z]:/.test(value)) value = value.slice(1);
    } catch {
      return null;
    }
  }
  const expanded = expandHomePath(value);
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(baseDir, expanded);
}

/** 从任意扩展路径条目解析出 Antigravity 插件目录（必须存在 index.ts） */
function candidateDirFromExtensionPath(resolved: string): string | null {
  try {
    if (!fs.existsSync(resolved)) return null;
    const stat = fs.statSync(resolved);
    if (stat.isFile()) {
      if (
        path.basename(resolved).toLowerCase() === 'index.ts' &&
        path.basename(path.dirname(resolved)).toLowerCase() === 'antigravity'
      ) {
        return path.dirname(resolved);
      }
      return null;
    }
    if (stat.isDirectory()) {
      if (
        path.basename(resolved).toLowerCase() === 'antigravity' &&
        isFileSync(path.join(resolved, 'index.ts'))
      ) {
        return resolved;
      }
      const nested = path.join(resolved, 'antigravity');
      if (isFileSync(path.join(nested, 'index.ts'))) return nested;
      const packageExt = path.join(resolved, 'extensions', 'antigravity');
      if (isFileSync(path.join(packageExt, 'index.ts'))) return packageExt;
    }
  } catch {
    // 忽略不可访问路径
  }
  return null;
}

function readAgentSettings(agentDir: string): Record<string, unknown> | null {
  try {
    const file = path.join(agentDir, 'settings.json');
    if (!fs.existsSync(file)) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 实时检测 Antigravity 插件是否挂载：
 * - 扫描 <agentDir>/settings.json 的 packages / extensions（兼容字符串路径与 { source, extensions } 对象）；
 * - 尊重 `!extensions/antigravity/**` 等排除规则；
 * - 同时检查 <agentDir>/extensions/antigravity/index.ts 内置扩展目录。
 */
export function detectAntigravityPlugin(): AntigravityPluginInfo {
  const agentDir = resolvePiAgentDir();
  const dataDir = path.join(agentDir, 'antigravity');
  const settings = readAgentSettings(agentDir);
  const globalExclusions: ExclusionRule[] = [];
  const packagesRaw = Array.isArray(settings?.packages) ? settings!.packages : [];
  const extensionsRaw = Array.isArray(settings?.extensions) ? settings!.extensions : [];

  // 第一遍：收集全局排除规则（与顺序无关）
  collectExclusionEntries(extensionsRaw, agentDir, globalExclusions);
  collectExcludeField(settings?.exclude, agentDir, globalExclusions);
  for (const pkgRaw of packagesRaw) {
    if (typeof pkgRaw === 'string') {
      const trimmed = pkgRaw.trim();
      if (trimmed.startsWith('!')) {
        const pattern = normalizeRelPath(trimmed.slice(1));
        if (pattern) globalExclusions.push({ pattern, baseDir: agentDir });
      }
    } else if (isRecord(pkgRaw)) {
      const pkgRootRaw = typeof pkgRaw.source === 'string' ? pkgRaw.source.trim() : '';
      const pkgRoot = pkgRootRaw ? resolveSettingsEntryPath(pkgRootRaw, agentDir) : null;
      const pkgBase = pkgRoot || agentDir;
      collectExclusionEntries(pkgRaw.extensions, pkgBase, globalExclusions);
      collectExcludeField(pkgRaw.exclude, pkgBase, globalExclusions);
    }
  }

  const candidates: string[] = [];
  const tryAddCandidate = (
    dir: string | null,
    exclusions: ExclusionRule[],
  ): void => {
    if (!dir) return;
    if (!isFileSync(path.join(dir, 'index.ts'))) return;
    if (exclusions.some((rule) => matchExclusionRule(dir, rule))) return;
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (candidates.some((item) => (process.platform === 'win32' ? item.toLowerCase() : item) === key)) {
      return;
    }
    candidates.push(resolved);
  };

  // 1. <agentDir>/extensions/antigravity/index.ts
  tryAddCandidate(path.join(agentDir, 'extensions', 'antigravity'), globalExclusions);

  // 2. settings.json packages（兼容字符串与 { source, extensions } 对象）
  for (const pkgRaw of packagesRaw) {
    if (typeof pkgRaw === 'string') {
      const trimmed = pkgRaw.trim();
      if (!trimmed || trimmed.startsWith('!')) continue;
      const pkgRoot = resolveSettingsEntryPath(trimmed, agentDir);
      if (!pkgRoot) continue;
      tryAddCandidate(path.join(pkgRoot, 'extensions', 'antigravity'), globalExclusions);
      continue;
    }
    if (!isRecord(pkgRaw)) continue;
    if (pkgRaw.enabled === false) continue;
    const source = typeof pkgRaw.source === 'string' ? pkgRaw.source.trim() : '';
    const pkgRoot = source ? resolveSettingsEntryPath(source, agentDir) : null;
    const pkgBase = pkgRoot || agentDir;
    const localExclusions: ExclusionRule[] = [...globalExclusions];
    collectExclusionEntries(pkgRaw.extensions, pkgBase, localExclusions);
    collectExcludeField(pkgRaw.exclude, pkgBase, localExclusions);

    if (Array.isArray(pkgRaw.extensions)) {
      for (const entry of pkgRaw.extensions) {
        const entryRaw =
          typeof entry === 'string'
            ? entry
            : isRecord(entry) && typeof entry.path === 'string'
              ? entry.path
              : '';
        const trimmed = entryRaw.trim();
        if (!trimmed || trimmed.startsWith('!')) continue;
        const bases = pkgRoot ? [pkgRoot, agentDir] : [agentDir];
        for (const base of bases) {
          const resolved = resolveSettingsEntryPath(trimmed, base);
          if (!resolved) continue;
          const dir = candidateDirFromExtensionPath(resolved);
          if (dir) {
            tryAddCandidate(dir, localExclusions);
            break;
          }
        }
      }
    }
    if (pkgRoot) {
      tryAddCandidate(path.join(pkgRoot, 'extensions', 'antigravity'), localExclusions);
    }
  }

  // 3. settings.json extensions 显式扩展路径
  for (const entry of extensionsRaw) {
    const entryRaw =
      typeof entry === 'string'
        ? entry
        : isRecord(entry) && typeof entry.path === 'string'
          ? entry.path
          : '';
    const trimmed = entryRaw.trim();
    if (!trimmed || trimmed.startsWith('!')) continue;
    const resolved = resolveSettingsEntryPath(trimmed, agentDir);
    if (!resolved) continue;
    const dir = candidateDirFromExtensionPath(resolved);
    if (dir) tryAddCandidate(dir, globalExclusions);
  }

  if (candidates.length === 0) {
    const diskPath = findAntigravityPluginOnDisk(agentDir, dataDir);
    return {
      installed: false,
      availableOnDisk: Boolean(diskPath),
      pluginPath: diskPath,
      dataDir,
    };
  }
  return { installed: true, availableOnDisk: true, pluginPath: candidates[0], dataDir };
}

interface SavedPluginMountState {
  packageEntries: unknown[];
  extensionEntries: unknown[];
  pluginPath: string;
  disabledAt: number;
}

const PLUGIN_MOUNT_FILE = 'plugin-mount.json';
const BUILTIN_EXCLUSION_RULE = '!extensions/antigravity/**';

function readSavedPluginMount(dataDir: string): SavedPluginMountState | null {
  try {
    const file = path.join(dataDir, PLUGIN_MOUNT_FILE);
    if (!fs.existsSync(file)) return null;
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isRecord(raw)) return null;
    return {
      packageEntries: Array.isArray(raw.packageEntries) ? raw.packageEntries : [],
      extensionEntries: Array.isArray(raw.extensionEntries) ? raw.extensionEntries : [],
      pluginPath: typeof raw.pluginPath === 'string' ? raw.pluginPath : '',
      disabledAt: typeof raw.disabledAt === 'number' ? raw.disabledAt : 0,
    };
  } catch {
    return null;
  }
}

function findAntigravityPluginOnDisk(agentDir: string, dataDir: string): string {
  const candidates: string[] = [];
  const saved = readSavedPluginMount(dataDir);
  if (saved?.pluginPath) candidates.push(saved.pluginPath);
  if (saved) {
    for (const pkgRaw of saved.packageEntries) {
      const rawStr =
        typeof pkgRaw === 'string'
          ? pkgRaw
          : isRecord(pkgRaw) && typeof pkgRaw.source === 'string'
            ? pkgRaw.source
            : '';
      if (!rawStr) continue;
      const root = resolveSettingsEntryPath(rawStr, agentDir);
      if (root) candidates.push(path.join(root, 'extensions', 'antigravity'));
    }
  }
  candidates.push(
    path.join(agentDir, 'extensions', 'antigravity'),
    path.resolve(agentDir, '..', 'pi-plugins', 'extensions', 'antigravity'),
  );
  for (const dir of candidates) {
    if (dir && isFileSync(path.join(dir, 'index.ts'))) {
      return path.resolve(dir);
    }
  }
  return '';
}

function packageEntryPointsToAntigravity(pkgRaw: unknown, agentDir: string): boolean {
  if (typeof pkgRaw === 'string') {
    const trimmed = pkgRaw.trim();
    if (!trimmed || trimmed.startsWith('!')) return false;
    const root = resolveSettingsEntryPath(trimmed, agentDir);
    if (!root) return false;
    return Boolean(
      candidateDirFromExtensionPath(root) ||
        isFileSync(path.join(root, 'extensions', 'antigravity', 'index.ts')),
    );
  }
  if (!isRecord(pkgRaw)) return false;
  const source = typeof pkgRaw.source === 'string' ? pkgRaw.source.trim() : '';
  const pkgRoot = source ? resolveSettingsEntryPath(source, agentDir) : null;
  if (pkgRoot && isFileSync(path.join(pkgRoot, 'extensions', 'antigravity', 'index.ts'))) {
    return true;
  }
  if (Array.isArray(pkgRaw.extensions)) {
    for (const entry of pkgRaw.extensions) {
      const rawStr =
        typeof entry === 'string'
          ? entry
          : isRecord(entry) && typeof entry.path === 'string'
            ? entry.path
            : '';
      const trimmed = rawStr.trim();
      if (!trimmed || trimmed.startsWith('!')) continue;
      for (const base of pkgRoot ? [pkgRoot, agentDir] : [agentDir]) {
        const resolved = resolveSettingsEntryPath(trimmed, base);
        if (resolved && candidateDirFromExtensionPath(resolved)) return true;
      }
    }
  }
  return false;
}

function extensionEntryPointsToAntigravity(entry: unknown, agentDir: string): boolean {
  const rawStr =
    typeof entry === 'string'
      ? entry
      : isRecord(entry) && typeof entry.path === 'string'
        ? entry.path
        : '';
  const trimmed = rawStr.trim();
  if (!trimmed || trimmed.startsWith('!')) return false;
  const resolved = resolveSettingsEntryPath(trimmed, agentDir);
  return Boolean(resolved && candidateDirFromExtensionPath(resolved));
}

function sameNormalizedPath(a: string, b: string): boolean {
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}

/** 一键启用或停用 Antigravity 插件（通过读写 <agentDir>/settings.json 优雅热插拔，保留全部账号与配置） */
export async function setAntigravityEnabled(
  enabled: boolean,
): Promise<AntigravityToggleResult> {
  const agentDir = resolvePiAgentDir();
  const dataDir = path.join(agentDir, 'antigravity');
  const settingsPath = path.join(agentDir, 'settings.json');
  const current = readAgentSettings(agentDir) ?? {};
  const nextSettings: Record<string, unknown> = { ...current };

  if (!enabled) {
    disposeAntigravityBridge();
    const plugin = detectAntigravityPlugin();
    const packages = Array.isArray(nextSettings.packages) ? [...nextSettings.packages] : [];
    const extensions = Array.isArray(nextSettings.extensions) ? [...nextSettings.extensions] : [];

    const removedPackages: unknown[] = [];
    const keptPackages: unknown[] = [];
    for (const entry of packages) {
      if (packageEntryPointsToAntigravity(entry, agentDir)) {
        removedPackages.push(entry);
      } else {
        keptPackages.push(entry);
      }
    }
    const removedExtensions: unknown[] = [];
    const keptExtensions: unknown[] = [];
    for (const entry of extensions) {
      if (extensionEntryPointsToAntigravity(entry, agentDir)) {
        removedExtensions.push(entry);
      } else {
        keptExtensions.push(entry);
      }
    }

    if (Array.isArray(nextSettings.packages)) {
      nextSettings.packages = keptPackages;
    }
    if (Array.isArray(nextSettings.extensions)) {
      nextSettings.extensions = keptExtensions;
    }

    // 若插件直接存放在 <agentDir>/extensions/antigravity，额外追加排除规则以确保真正卸载
    const builtinExtDir = path.join(agentDir, 'extensions', 'antigravity');
    if (isFileSync(path.join(builtinExtDir, 'index.ts'))) {
      const existingExclude = Array.isArray(nextSettings.exclude) ? [...nextSettings.exclude] : [];
      const hasRule = existingExclude.some(
        (item) => typeof item === 'string' && normalizeRelPath(item.replace(/^!/, '')) === 'extensions/antigravity/**',
      );
      if (!hasRule) existingExclude.push(BUILTIN_EXCLUSION_RULE);
      nextSettings.exclude = existingExclude;
    }

    const existingSaved = readSavedPluginMount(dataDir);
    const savedState: SavedPluginMountState = {
      packageEntries:
        removedPackages.length > 0 ? removedPackages : (existingSaved?.packageEntries ?? []),
      extensionEntries:
        removedExtensions.length > 0 ? removedExtensions : (existingSaved?.extensionEntries ?? []),
      pluginPath: plugin.pluginPath || existingSaved?.pluginPath || findAntigravityPluginOnDisk(agentDir, dataDir),
      disabledAt: Date.now(),
    };
    writeJsonAtomic(path.join(dataDir, PLUGIN_MOUNT_FILE), savedState);
    writeJsonAtomic(settingsPath, nextSettings);

    const state = await getAntigravityState();
    return { ok: true, enabled: false, state };
  }

  // enabled === true：恢复原有挂载或探测同级 ../pi-plugins
  const diskPath = findAntigravityPluginOnDisk(agentDir, dataDir);
  if (!diskPath) {
    const state = await getAntigravityState();
    return {
      ok: false,
      enabled: false,
      state,
      error: '未在磁盘找到 Antigravity 插件目录，无法启用',
    };
  }

  // 清除任何曾写入的 builtin 排除规则
  if (Array.isArray(nextSettings.exclude)) {
    nextSettings.exclude = nextSettings.exclude.filter(
      (item) =>
        !(typeof item === 'string' && normalizeRelPath(item.replace(/^!/, '')).startsWith('extensions/antigravity')),
    );
  }
  if (Array.isArray(nextSettings.extensions)) {
    nextSettings.extensions = nextSettings.extensions.filter(
      (item) =>
        !(
          typeof item === 'string' &&
          item.trim().startsWith('!') &&
          normalizeRelPath(item.trim().slice(1)).startsWith('extensions/antigravity')
        ),
    );
  }

  const builtinExtDir = path.join(agentDir, 'extensions', 'antigravity');
  const isBuiltinLocation = sameNormalizedPath(diskPath, builtinExtDir);
  if (!isBuiltinLocation) {
    const saved = readSavedPluginMount(dataDir);
    const packages = Array.isArray(nextSettings.packages) ? [...nextSettings.packages] : [];
    const extensions = Array.isArray(nextSettings.extensions) ? [...nextSettings.extensions] : [];

    const hasExistingPkg = packages.some((entry) => packageEntryPointsToAntigravity(entry, agentDir));
    const hasExistingExt = extensions.some((entry) => extensionEntryPointsToAntigravity(entry, agentDir));
    if (!hasExistingPkg && !hasExistingExt) {
      if (saved && saved.packageEntries.length > 0) {
        packages.push(...saved.packageEntries);
        nextSettings.packages = packages;
      } else if (saved && saved.extensionEntries.length > 0) {
        extensions.push(...saved.extensionEntries);
        nextSettings.extensions = extensions;
      } else {
        // 默认挂载到包含 extensions/antigravity 的包根目录（如 ..\pi-plugins）
        const pkgRoot =
          path.basename(path.dirname(diskPath)).toLowerCase() === 'extensions'
            ? path.dirname(path.dirname(diskPath))
            : diskPath;
        const rel = path.relative(agentDir, pkgRoot);
        packages.push(rel && !path.isAbsolute(rel) ? rel : pkgRoot);
        nextSettings.packages = packages;
      }
    }
  }

  writeJsonAtomic(settingsPath, nextSettings);
  const state = await getAntigravityState();
  return { ok: true, enabled: state.installed, state };
}

// ============================================================================
// 四、配置读写、路径解析与代理/隔离环境（与插件 100% 对齐）
// ============================================================================

const DEFAULT_AGY_CONFIG: Readonly<AgyRuntimeConfig> = Object.freeze({
  transport: 'acp',
  permissionMode: 'follow',
  agyBin: '',
  proxyUrl: '',
  timeoutMs: 600000,
  printTimeout: '2h',
  addDirs: [] as string[],
  modelsCacheTtlMs: 300000,
});

function normalizeProxyUrl(value: string | null | undefined): string | undefined {
  const cleaned = sanitizeArg(value ?? '').trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

function validateProxyUrlInput(raw: string): string {
  const cleaned = sanitizeArg(raw ?? '').trim();
  if (!cleaned) return '';
  if (cleaned.length > 2048) throw new Error('代理地址过长（上限 2048 字符）');
  if (/[\r\n\t]/.test(cleaned)) throw new Error('代理地址包含非法控制字符');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned)) {
    throw new Error('代理地址格式无效，需以 http:// 或 socks5:// 开头');
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('代理地址格式无效');
  }
  if (
    parsed.username.includes('***') ||
    parsed.password.includes('***') ||
    cleaned.includes('***')
  ) {
    throw new Error('代理地址包含脱敏占位符，请重新输入完整代理地址与密码');
  }
  const protocol = parsed.protocol.toLowerCase();
  if (!['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'].includes(protocol)) {
    throw new Error('不支持的代理协议，仅支持 http / https / socks');
  }
  if (!parsed.hostname) throw new Error('代理地址缺少主机名');
  return cleaned;
}

function normalizeConfig(raw: unknown): AgyRuntimeConfig {
  const input = isRecord(raw) ? raw : {};
  const transport: AgyTransportMode = input.transport === 'cli' ? 'cli' : 'acp';
  const permissionValues: AgyPermissionMode[] = [
    'follow',
    'skip',
    'auto',
    'accept-edits',
    'plan',
  ];
  const permissionMode = permissionValues.includes(input.permissionMode as AgyPermissionMode)
    ? (input.permissionMode as AgyPermissionMode)
    : DEFAULT_AGY_CONFIG.permissionMode;
  const agyBin =
    typeof input.agyBin === 'string' ? sanitizeArg(input.agyBin).trim() : DEFAULT_AGY_CONFIG.agyBin;
  const proxyUrl =
    typeof input.proxyUrl === 'string' ? sanitizeArg(input.proxyUrl).trim() : '';
  const timeoutMs =
    typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
      ? Math.floor(input.timeoutMs)
      : DEFAULT_AGY_CONFIG.timeoutMs;
  const printTimeout =
    typeof input.printTimeout === 'string' && input.printTimeout.trim().length > 0
      ? sanitizeArg(input.printTimeout).trim()
      : DEFAULT_AGY_CONFIG.printTimeout;
  const addDirs = Array.isArray(input.addDirs)
    ? input.addDirs
        .filter((item): item is string => typeof item === 'string')
        .map((item) => sanitizeArg(item).trim())
        .filter((item) => item.length > 0)
    : [];
  const modelsCacheTtlMs =
    typeof input.modelsCacheTtlMs === 'number' &&
    Number.isFinite(input.modelsCacheTtlMs) &&
    input.modelsCacheTtlMs >= 0
      ? Math.floor(input.modelsCacheTtlMs)
      : DEFAULT_AGY_CONFIG.modelsCacheTtlMs;
  return {
    transport,
    permissionMode,
    agyBin,
    proxyUrl,
    timeoutMs,
    printTimeout,
    addDirs,
    modelsCacheTtlMs,
  };
}

function resolveConfigPath(dataDir: string): string {
  return path.join(dataDir, 'config.json');
}

function loadConfig(dataDir: string): AgyRuntimeConfig {
  try {
    const text = fs.readFileSync(resolveConfigPath(dataDir), 'utf8');
    return normalizeConfig(JSON.parse(text) as unknown);
  } catch {
    return normalizeConfig(null);
  }
}

function saveConfig(dataDir: string, config: AgyRuntimeConfig): AgyRuntimeConfig {
  const normalized = normalizeConfig(config);
  writeJsonAtomic(resolveConfigPath(dataDir), normalized);
  return normalized;
}

function stripWrappingQuotes(value: string): string {
  const trimmed = sanitizeArg(value).trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

let resolveAgyBinCache: { key: string; value: string; at: number } | null = null;
const RESOLVE_AGY_BIN_CACHE_TTL_MS = 60_000;

/** 纯文件系统扫描 PATH 查找可执行文件，严禁拉起 where.exe 防止 Windows 闪黑窗 */
function findExecutableInPath(names: readonly string[]): string | null {
  const rawPath = process.env.PATH ?? process.env.Path ?? '';
  if (!rawPath) return null;
  for (const segment of rawPath.split(path.delimiter)) {
    const dir = stripWrappingQuotes(segment);
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          return full;
        }
      } catch {
        // 忽略单个不可访问目录
      }
    }
  }
  return null;
}

/** 解析 agy 可执行文件路径（纯文件系统扫描，零子进程、杜绝 Windows 弹黑窗） */
function resolveAgyBin(config?: Pick<AgyRuntimeConfig, 'agyBin'> | null): string {
  const envBin = stripWrappingQuotes(process.env.AGY_BIN ?? '');
  const configured = stripWrappingQuotes(config?.agyBin ?? '');
  const cacheKey = `${envBin}\u0000${configured}\u0000${process.env.PATH ?? ''}`;
  const now = Date.now();
  if (
    resolveAgyBinCache &&
    resolveAgyBinCache.key === cacheKey &&
    now - resolveAgyBinCache.at < RESOLVE_AGY_BIN_CACHE_TTL_MS
  ) {
    return resolveAgyBinCache.value;
  }

  let resolved = '';
  if (envBin.length > 0) {
    resolved = envBin;
  } else if (configured.length > 0) {
    resolved = configured;
  } else {
    const pathMatch = findExecutableInPath(
      process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy', 'agy.exe'],
    );
    if (pathMatch) {
      resolved = pathMatch;
    }

    if (!resolved) {
      const home = os.homedir();
      const candidates: string[] = [];
      if (process.platform === 'win32') {
        candidates.push(
          'D:\\aiwork\\antigravity\\agy.exe',
          path.join(home, '.local', 'bin', 'agy.exe'),
          path.join(home, '.local', 'bin', 'agy'),
        );
      } else {
        candidates.push(
          path.join(home, '.local', 'bin', 'agy'),
          path.join(home, '.local', 'bin', 'agy.exe'),
        );
      }
      for (const candidate of candidates) {
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            resolved = candidate;
            break;
          }
        } catch {
          // 忽略不可访问候选
        }
      }
    }
    if (!resolved) resolved = 'agy';
  }

  resolveAgyBinCache = { key: cacheKey, value: resolved, at: now };
  return resolved;
}

function sanitizeEnvObject(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const cleanKey = sanitizeArg(key);
    if (!cleanKey) continue;
    out[cleanKey] = sanitizeArg(String(value));
  }
  return out;
}

const PROXY_UPPER_KEYS = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'] as const;
const PROXY_LOWER_KEYS = ['https_proxy', 'http_proxy', 'all_proxy'] as const;
const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1'];

function keysMatchingUpper(env: NodeJS.ProcessEnv, upper: string): string[] {
  return Object.keys(env).filter((key) => key.toUpperCase() === upper);
}

function readUpperKeyValue(env: NodeJS.ProcessEnv, upper: string): string | undefined {
  const keys = keysMatchingUpper(env, upper);
  const first = keys.find((key) => key === upper) ?? keys[0];
  return first !== undefined ? env[first] : undefined;
}

function mergeNoProxy(existing: string | undefined): string {
  const items: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const trimmed = sanitizeArg(value).trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push(trimmed);
  };
  for (const part of sanitizeArg(existing ?? '').split(',')) add(part);
  for (const host of LOOPBACK_NO_PROXY) add(host);
  return items.join(',');
}

/** 代理环境变量合并（与插件 config.ts buildProxyEnv 完全一致） */
function buildProxyEnv(baseEnv: NodeJS.ProcessEnv, proxyUrl: string): NodeJS.ProcessEnv {
  const env = sanitizeEnvObject(baseEnv);
  const proxy = sanitizeArg(proxyUrl ?? '').trim();
  const existingNoProxy = readUpperKeyValue(env, 'NO_PROXY');
  const hadLowerNoProxy = env.no_proxy !== undefined;

  if (proxy.length > 0) {
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase();
      if (upper === 'HTTPS_PROXY' || upper === 'HTTP_PROXY' || upper === 'ALL_PROXY') {
        delete env[key];
      }
    }
    for (const key of PROXY_UPPER_KEYS) env[key] = proxy;
  } else if (process.platform === 'win32') {
    for (const upper of PROXY_UPPER_KEYS) {
      if (env[upper] !== undefined) continue;
      const value = readUpperKeyValue(env, upper);
      if (value !== undefined) env[upper] = value;
    }
  }

  const noProxy = mergeNoProxy(existingNoProxy);
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'NO_PROXY') delete env[key];
  }
  env.NO_PROXY = noProxy;

  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase();
      const canonical =
        upper === 'HTTPS_PROXY' ||
        upper === 'HTTP_PROXY' ||
        upper === 'ALL_PROXY' ||
        upper === 'NO_PROXY';
      if (canonical && key !== upper) delete env[key];
    }
  } else if (proxy.length > 0) {
    for (let i = 0; i < PROXY_UPPER_KEYS.length; i++) {
      env[PROXY_LOWER_KEYS[i]] = proxy;
    }
    env.no_proxy = noProxy;
  } else if (hadLowerNoProxy) {
    env.no_proxy = noProxy;
  }
  return env;
}

function refreshAgyUpdateCheckTimestamp(agyHomeDir: string): void {
  if (!agyHomeDir) return;
  try {
    const resolved = path.resolve(agyHomeDir);
    const baseName = path.basename(resolved);
    const parentName = path.basename(path.dirname(resolved));
    let appDir: string;
    if (baseName === 'antigravity-cli' && parentName === '.gemini') {
      appDir = resolved;
    } else if (baseName === '.gemini') {
      appDir = path.join(resolved, 'antigravity-cli');
    } else {
      appDir = path.join(resolved, '.gemini', 'antigravity-cli');
    }
    if (!fs.existsSync(appDir) || !fs.statSync(appDir).isDirectory()) return;
    const now = new Date();
    const targets = [
      path.join(appDir, 'last_check.timestamp'),
      path.join(appDir, 'updater', 'last_check.timestamp'),
    ];
    for (const file of targets) {
      try {
        const parent = path.dirname(file);
        if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) continue;
        fs.writeFileSync(file, '', { flag: 'a' });
        fs.utimesSync(file, now, now);
      } catch {
        // best-effort
      }
    }
  } catch {
    // best-effort
  }
}

// ============================================================================
// 五、账号池持久化（accounts.lock + 规范化）
// ============================================================================

const FAMILY_LIST: AgyModelFamily[] = ['gemini', 'claude'];
const FAILURE_KINDS: AgyFailureKind[] = [
  'tos_violation',
  'quota',
  'effort_unsupported',
  'network',
  'auth',
  'context_overflow',
  'other',
];

function accountsFilePath(dataDir: string): string {
  return path.join(dataDir, 'accounts.json');
}
function accountsLockPath(dataDir: string): string {
  return path.join(dataDir, 'accounts.lock');
}
function accountsRootDir(dataDir: string): string {
  return path.join(dataDir, 'accounts');
}

function createPrimaryAccount(now: number = Date.now()): AgyAccount {
  return {
    id: 'primary',
    alias: '本机主账号',
    isPrimary: true,
    enabled: true,
    authRequired: false,
    tosIsolated: false,
    createdAt: now,
    updatedAt: now,
    cooldowns: {},
  };
}

function normalizeCooldown(raw: unknown): AgyFamilyCooldown | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.until !== 'number' || !Number.isFinite(raw.until)) return undefined;
  return {
    until: raw.until,
    since: typeof raw.since === 'number' ? raw.since : raw.until,
    reason: typeof raw.reason === 'string' ? redactSensitiveText(raw.reason) : '配额冷却',
    consecutiveCount:
      typeof raw.consecutiveCount === 'number' && raw.consecutiveCount > 0
        ? Math.floor(raw.consecutiveCount)
        : 1,
  };
}

function normalizeQuotaSnapshot(raw: unknown): AgyQuotaSnapshot | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.buckets)) return undefined;
  const buckets = raw.buckets
    .filter(isRecord)
    .map((item): AgyQuotaBucket => {
      const family: AgyModelFamily = item.family === 'claude' ? 'claude' : 'gemini';
      const window: AgyQuotaWindow = item.window === '7d' ? '7d' : '5h';
      return {
        family,
        window,
        remainingPercent:
          typeof item.remainingPercent === 'number' && Number.isFinite(item.remainingPercent)
            ? Math.max(0, Math.min(100, item.remainingPercent))
            : 0,
        resetsAt: typeof item.resetsAt === 'string' ? item.resetsAt : null,
        ...(typeof item.label === 'string' ? { label: item.label } : {}),
      };
    });
  return {
    fetchedAt:
      typeof raw.fetchedAt === 'number' && Number.isFinite(raw.fetchedAt) ? raw.fetchedAt : 0,
    buckets,
    ok: raw.ok !== false,
    ...(typeof raw.error === 'string' ? { error: redactSensitiveText(raw.error).slice(0, 300) } : {}),
  };
}

function normalizeAccount(raw: unknown, now: number): AgyAccount | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) return null;
  const id = raw.id.trim();
  const isPrimary = id === 'primary';
  const cooldowns: Partial<Record<AgyModelFamily, AgyFamilyCooldown>> = {};
  if (isRecord(raw.cooldowns)) {
    for (const family of FAMILY_LIST) {
      const cooldown = normalizeCooldown(raw.cooldowns[family]);
      if (cooldown) cooldowns[family] = cooldown;
    }
  }
  const lastQuota = normalizeQuotaSnapshot(raw.lastQuota);
  const lastFailureKind = FAILURE_KINDS.includes(raw.lastFailureKind as AgyFailureKind)
    ? (raw.lastFailureKind as AgyFailureKind)
    : undefined;
  const account: AgyAccount = {
    id,
    alias:
      typeof raw.alias === 'string' && raw.alias.trim().length > 0
        ? raw.alias.trim()
        : isPrimary
          ? '本机主账号'
          : id,
    isPrimary,
    enabled: raw.enabled !== false,
    ...(isPrimary
      ? {}
      : {
          accountDir:
            typeof raw.accountDir === 'string' && raw.accountDir.length > 0
              ? raw.accountDir
              : undefined,
        }),
    ...(normalizeProxyUrl(typeof raw.proxyUrl === 'string' ? raw.proxyUrl : undefined)
      ? { proxyUrl: normalizeProxyUrl(raw.proxyUrl as string) }
      : {}),
    ...(typeof raw.email === 'string' && raw.email.length > 0 ? { email: raw.email } : {}),
    authRequired: raw.authRequired === true,
    tosIsolated: raw.tosIsolated === true || raw.tosQuarantined === true,
    ...(typeof raw.tosIsolatedAt === 'number' ? { tosIsolatedAt: raw.tosIsolatedAt } : {}),
    ...(typeof raw.tosIsolationReason === 'string'
      ? { tosIsolationReason: redactSensitiveText(raw.tosIsolationReason).slice(0, 300) }
      : {}),
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
    ...(typeof raw.lastUsedAt === 'number' ? { lastUsedAt: raw.lastUsedAt } : {}),
    ...(typeof raw.lastLoginAt === 'number' && Number.isFinite(raw.lastLoginAt)
      ? { lastLoginAt: raw.lastLoginAt }
      : {}),
    ...(typeof raw.lastError === 'string'
      ? { lastError: redactSensitiveText(raw.lastError).slice(0, 400) }
      : {}),
    ...(lastFailureKind ? { lastFailureKind } : {}),
    cooldowns,
    ...(lastQuota ? { lastQuota } : {}),
    ...(typeof raw.consecutiveQuotaErrors === 'number' && raw.consecutiveQuotaErrors > 0
      ? { consecutiveQuotaErrors: Math.floor(raw.consecutiveQuotaErrors) }
      : {}),
  };
  return account;
}

function normalizePool(raw: unknown): AgyPoolState {
  const now = Date.now();
  const obj = isRecord(raw) ? raw : {};
  const rawAccounts = Array.isArray(obj.accounts) ? obj.accounts : [];
  const accounts: AgyAccount[] = [];
  const seen = new Set<string>();
  for (const item of rawAccounts) {
    const account = normalizeAccount(item, now);
    if (!account || seen.has(account.id)) continue;
    if (account.id === 'primary') account.isPrimary = true;
    seen.add(account.id);
    accounts.push(account);
  }
  if (!seen.has('primary')) {
    accounts.unshift(createPrimaryAccount(now));
  }
  accounts.sort(
    (a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.createdAt - b.createdAt,
  );
  const preferredByFamily: Partial<Record<AgyModelFamily, string>> = {};
  if (isRecord(obj.preferredByFamily)) {
    for (const family of FAMILY_LIST) {
      const id = obj.preferredByFamily[family];
      if (typeof id === 'string' && accounts.some((account) => account.id === id)) {
        preferredByFamily[family] = id;
      }
    }
  }
  return {
    version: 1,
    preferredByFamily,
    accounts,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : now,
  };
}

function readPoolUnlocked(dataDir: string): AgyPoolState {
  try {
    const text = fs.readFileSync(accountsFilePath(dataDir), 'utf8');
    return normalizePool(JSON.parse(text) as unknown);
  } catch {
    return normalizePool(null);
  }
}

function readPool(dataDir: string): AgyPoolState {
  return readPoolUnlocked(dataDir);
}

function mutatePool<T>(dataDir: string, mutator: (pool: AgyPoolState) => T): T {
  return withFileLockSync(
    accountsLockPath(dataDir),
    () => {
      const pool = readPoolUnlocked(dataDir);
      const result = mutator(pool);
      pool.updatedAt = Date.now();
      writeJsonAtomic(accountsFilePath(dataDir), pool);
      return result;
    },
    { staleMs: 10_000, timeoutMs: 15_000 },
  );
}

function resolveAccountIsolationDirs(
  account: AgyAccount,
  dataDir: string,
): { homeDir: string; geminiDir: string; appDataDir: string } {
  const isPrimary = account.isPrimary || account.id === 'primary';
  const homeDir = isPrimary
    ? os.homedir()
    : account.accountDir
      ? path.resolve(account.accountDir)
      : path.join(path.resolve(accountsRootDir(dataDir)), account.id);
  const geminiDir = path.join(homeDir, '.gemini');
  return {
    homeDir,
    geminiDir,
    appDataDir: path.join(geminiDir, 'antigravity-cli'),
  };
}

/** 账号级子进程环境变量构建（与插件 account-env.ts 100% 一致） */
function buildAccountEnv(
  account: AgyAccount,
  config: Pick<AgyRuntimeConfig, 'proxyUrl'>,
  dataDir: string,
): NodeJS.ProcessEnv {
  const effectiveProxy =
    normalizeProxyUrl(account.proxyUrl) ?? normalizeProxyUrl(config.proxyUrl) ?? '';
  if (account.isPrimary || account.id === 'primary') {
    const base = sanitizeEnvObject(process.env);
    return buildProxyEnv(base, effectiveProxy);
  }
  const dirs = resolveAccountIsolationDirs(account, dataDir);
  const base = sanitizeEnvObject(process.env);
  for (const key of Object.keys(base)) {
    const upper = key.toUpperCase();
    if (
      upper === 'HOME' ||
      upper === 'USERPROFILE' ||
      upper === 'HOMEDRIVE' ||
      upper === 'HOMEPATH' ||
      upper === 'GEMINI_CLI_HOME' ||
      upper.startsWith('ANTIGRAVITY_')
    ) {
      delete base[key];
    }
  }
  const parsed = path.parse(dirs.homeDir);
  const homeDrive = parsed.root ? parsed.root.replace(/[\\/]+$/, '') : '';
  const homePath = parsed.root ? dirs.homeDir.slice(parsed.root.length - 1) : dirs.homeDir;
  base.HOME = dirs.homeDir;
  base.USERPROFILE = dirs.homeDir;
  if (homeDrive) base.HOMEDRIVE = homeDrive;
  base.HOMEPATH = homePath || '\\';
  base.GEMINI_CLI_HOME = dirs.geminiDir;
  base.ANTIGRAVITY_GEMINI_DIR = dirs.geminiDir;
  base.ANTIGRAVITY_APP_DATA_DIR = dirs.appDataDir;
  base.SSH_CONNECTION = '127.0.0.1 0 127.0.0.1 0';
  return buildProxyEnv(base, effectiveProxy);
}

// ============================================================================
// 六、模型目录解析与折叠（与插件 model-catalog.ts 100% 对齐）
// ============================================================================

const AGY_EFFORT_ORDER: readonly AgyEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

interface AgyRawModelEntry {
  slug: string;
  name: string;
}

/** 实测 agy 1.5.20 的 20 个原始 slug（离线/首次启动兜底，折叠为 8 个基础模型） */
const FALLBACK_RAW_MODELS: readonly AgyRawModelEntry[] = Object.freeze([
  { slug: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { slug: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { slug: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { slug: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  { slug: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { slug: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { slug: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  { slug: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { slug: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
  { slug: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
  { slug: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  { slug: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { slug: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { slug: 'gemini-pro-orchestrator-argon', name: 'Orchestrator (Argon)' },
  { slug: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { slug: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { slug: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { slug: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { slug: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { slug: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
]);

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;
const EFFORT_LABEL_RE = /\s*\((low|medium|high|xhigh|max)\)\s*$/i;
const MODEL_CATALOG_FILE = 'model-catalog.json';

function effortIndex(effort: AgyEffort): number {
  return AGY_EFFORT_ORDER.indexOf(effort);
}

function sortEfforts(efforts: Iterable<AgyEffort>): AgyEffort[] {
  return Array.from(new Set(efforts)).sort((a, b) => effortIndex(a) - effortIndex(b));
}

function detectModelFamily(idOrSlug: string): AgyModelFamily {
  return /claude/i.test(idOrSlug) ? 'claude' : 'gemini';
}

function parseAgyModelsOutput(stdout: string): AgyRawModelEntry[] {
  const entries: AgyRawModelEntry[] = [];
  const seen = new Set<string>();
  const lines = sanitizeArg(stdout).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(fetching|loading|available models|models|error|warning|hint|usage)\b/i.test(line)) {
      continue;
    }
    if (line.startsWith('{') || line.startsWith('[') || line.startsWith('---')) continue;
    let slug = '';
    let name = '';
    if (line.includes('\t')) {
      const parts = line
        .split('\t')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (parts.length < 2) continue;
      slug = parts[0];
      name = parts.slice(1).join(' ').trim();
    } else {
      const match =
        line.match(/^([a-z0-9][a-z0-9._-]*)\s{2,}(.+)$/) ??
        line.match(/^([a-z0-9][a-z0-9._-]*)\s+(.+)$/);
      if (!match) continue;
      slug = match[1];
      name = match[2].trim();
    }
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(slug)) continue;
    if (!name || /\.\.\.$/.test(name)) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    entries.push({ slug, name });
  }
  return entries;
}

function foldRawModels(rawEntries: readonly AgyRawModelEntry[]): AgyFoldedModel[] {
  interface Accumulator {
    id: string;
    names: string[];
    effortToSlug: Partial<Record<AgyEffort, string>>;
    rawSlugs: string[];
  }
  const groups = new Map<string, Accumulator>();

  for (const raw of rawEntries) {
    const slug = sanitizeArg(raw.slug).trim();
    const displayName = sanitizeArg(raw.name).trim() || slug;
    if (!slug) continue;
    const suffixMatch = slug.match(EFFORT_SUFFIX_RE);
    const baseId = suffixMatch ? slug.slice(0, -suffixMatch[0].length) : slug;
    if (!baseId) continue;

    let group = groups.get(baseId);
    if (!group) {
      group = { id: baseId, names: [], effortToSlug: {}, rawSlugs: [] };
      groups.set(baseId, group);
    }
    if (!group.rawSlugs.includes(slug)) group.rawSlugs.push(slug);

    const cleanedName = suffixMatch
      ? displayName.replace(EFFORT_LABEL_RE, '').trim()
      : displayName;
    if (cleanedName && !group.names.includes(cleanedName)) group.names.push(cleanedName);
    if (suffixMatch) {
      const effort = suffixMatch[1].toLowerCase() as AgyEffort;
      group.effortToSlug[effort] = slug;
    }
  }

  const models: AgyFoldedModel[] = [];
  for (const group of groups.values()) {
    const supportedEfforts = sortEfforts(Object.keys(group.effortToSlug) as AgyEffort[]);
    const family = detectModelFamily(group.id);
    const defaultEffort: AgyEffort = supportedEfforts.includes('high')
      ? 'high'
      : supportedEfforts.length > 0
        ? supportedEfforts[supportedEfforts.length - 1]
        : 'high';
    models.push({
      id: group.id,
      name: group.names[0] ?? group.id,
      family,
      reasoning: true,
      contextWindow: family === 'claude' ? 200000 : 1048576,
      maxTokens: 65536,
      supportedEfforts,
      defaultEffort,
      effortToSlug: group.effortToSlug,
      rawSlugs: group.rawSlugs,
    });
  }
  return models;
}

function normalizeCachedModel(raw: unknown): AgyFoldedModel | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null;
  if (typeof raw.name !== 'string' || raw.name.length === 0) return null;
  const family: AgyModelFamily = raw.family === 'claude' ? 'claude' : 'gemini';
  if (!Array.isArray(raw.supportedEfforts)) return null;
  const supportedEfforts = sortEfforts(
    raw.supportedEfforts.filter(
      (item): item is AgyEffort =>
        typeof item === 'string' && (AGY_EFFORT_ORDER as readonly string[]).includes(item),
    ),
  );
  if (!isRecord(raw.effortToSlug)) return null;
  const effortToSlug: Partial<Record<AgyEffort, string>> = {};
  for (const effort of AGY_EFFORT_ORDER) {
    const slug = raw.effortToSlug[effort];
    if (typeof slug === 'string' && slug.length > 0) effortToSlug[effort] = slug;
  }
  const rawSlugs = Array.isArray(raw.rawSlugs)
    ? raw.rawSlugs.filter((item): item is string => typeof item === 'string')
    : [];
  const defaultEffort =
    typeof raw.defaultEffort === 'string' &&
    (AGY_EFFORT_ORDER as readonly string[]).includes(raw.defaultEffort)
      ? (raw.defaultEffort as AgyEffort)
      : supportedEfforts.includes('high')
        ? 'high'
        : supportedEfforts[supportedEfforts.length - 1] ?? 'high';
  return {
    id: raw.id,
    name: raw.name,
    family,
    reasoning: raw.reasoning !== false,
    contextWindow:
      typeof raw.contextWindow === 'number' && raw.contextWindow > 0
        ? raw.contextWindow
        : family === 'claude'
          ? 200000
          : 1048576,
    maxTokens: typeof raw.maxTokens === 'number' && raw.maxTokens > 0 ? raw.maxTokens : 65536,
    supportedEfforts,
    defaultEffort,
    effortToSlug,
    rawSlugs: rawSlugs.length > 0 ? rawSlugs : Object.values(effortToSlug).filter(Boolean),
  };
}

function loadCachedCatalog(dataDir: string): AgyModelCatalog | null {
  const file = path.join(dataDir, MODEL_CATALOG_FILE);
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isRecord(parsed) || !Array.isArray(parsed.models)) return null;
    const models = parsed.models
      .map(normalizeCachedModel)
      .filter((item): item is AgyFoldedModel => item !== null);
    if (models.length === 0) return null;
    const fetchedAt =
      typeof parsed.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)
        ? parsed.fetchedAt
        : 0;
    return {
      models,
      fetchedAt,
      source: 'cache',
      agyVersion: typeof parsed.agyVersion === 'string' ? parsed.agyVersion : undefined,
    };
  } catch {
    return null;
  }
}

function saveCachedCatalog(dataDir: string, catalog: AgyModelCatalog): void {
  writeJsonAtomic(path.join(dataDir, MODEL_CATALOG_FILE), catalog);
}

function createFallbackCatalog(): AgyModelCatalog {
  return {
    models: foldRawModels(FALLBACK_RAW_MODELS),
    fetchedAt: 0,
    source: 'fallback',
  };
}

// ============================================================================
// 七、配额解析与子进程执行
// ============================================================================

const QUOTA_TIMEOUT_MS = 30_000;
const ISO_TIME_RE =
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/;

function detectFamilyFromLine(line: string): AgyModelFamily | null {
  if (/claude/i.test(line)) return 'claude';
  if (/gemini/i.test(line)) return 'gemini';
  if (/\bgpt\b|\bcodex\b/i.test(line)) return 'claude';
  return null;
}

function detectWindowFromLine(line: string): AgyQuotaWindow | null {
  const lower = line.toLowerCase();
  if (/five[\s-]*hour|5[\s-]*h(?:our|ours)?\b|5\s*小时|五小时/.test(lower)) return '5h';
  if (/weekly|7[\s-]*d(?:ay|ays)?\b|week|7\s*天|七天|周/.test(lower)) return '7d';
  return null;
}

function normalizeResetsAt(line: string): string | null {
  const match = line.match(ISO_TIME_RE);
  if (!match) return null;
  return match[0].replace(' ', 'T');
}

function parseUsageOutput(text: string): AgyQuotaBucket[] {
  const buckets = new Map<string, AgyQuotaBucket>();
  let currentFamily: AgyModelFamily | null = null;
  const lines = sanitizeArg(text).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[-=_\s]+$/.test(line) || /^#/.test(line)) continue;

    const lineFamily = detectFamilyFromLine(line);
    const percentMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!percentMatch) {
      if (lineFamily && !/\d/.test(line.replace(/\s+/g, ''))) currentFamily = lineFamily;
      continue;
    }
    const family = lineFamily ?? currentFamily;
    if (!family) continue;
    const window = detectWindowFromLine(line);
    if (!window) continue;
    const parsedPercent = Number.parseFloat(percentMatch[1]);
    if (!Number.isFinite(parsedPercent)) continue;
    const remainingPercent = Math.max(0, Math.min(100, parsedPercent));
    const resetsAt = normalizeResetsAt(line);
    let label: string | undefined;
    if (line.includes('\t')) {
      const parts = line
        .split('\t')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (parts.length >= 2) label = parts[1];
    } else {
      const labelMatch = line.match(
        /((?:weekly|five[\s-]*hour)[A-Za-z\s-]*|(?:5\s*小时|7\s*天|每周)[\u4e00-\u9fff\s]*)/i,
      );
      if (labelMatch) label = labelMatch[1].trim();
    }
    const bucket: AgyQuotaBucket = {
      family,
      window,
      remainingPercent,
      resetsAt,
      ...(label ? { label } : {}),
    };
    buckets.set(`${family}::${window}`, bucket);
  }
  return Array.from(buckets.values());
}

function isUnknownUsageSubcommand(text: string): boolean {
  const normalized = sanitizeArg(text ?? '');
  return /unknown\s+(?:command|subcommand)|usage\s+of\s+agy|unrecognized\s+(?:command|subcommand)|invalid\s+(?:command|subcommand)/i.test(
    normalized,
  );
}

function summarizeErrorOutput(stdout: string, stderr: string, code: number | null): string {
  const combined = redactSensitiveText(`${stderr}\n${stdout}`.replace(/\0/g, '').trim());
  const tail = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-2)
    .join(' | ')
    .slice(0, 300);
  return tail || `agy usage 退出码 ${code ?? 'unknown'}`;
}

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: 'timeout' | 'spawn';
  message?: string;
}

function runAgyCommand(
  agyBin: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve) => {
    if (timeoutMs <= 0) {
      resolve({ code: null, stdout: '', stderr: '', error: 'timeout' });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(agyBin, [...args], {
        env,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        code: null,
        stdout: '',
        stderr: '',
        error: 'spawn',
        message: safeErrorMessage(err),
      });
      return;
    }

    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      finish({ code: null, stdout, stderr, error: 'timeout' });
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      finish({ code: null, stdout, stderr, error: 'spawn', message: err.message });
    });
    child.on('close', (code) => {
      finish({ code, stdout, stderr });
    });
  });
}

function safeUpdateQuotaSnapshot(
  dataDir: string,
  accountId: string,
  snapshot: AgyQuotaSnapshot,
): void {
  try {
    mutatePool(dataDir, (pool) => {
      const account = pool.accounts.find((item) => item.id === accountId);
      if (!account) return;
      account.lastQuota = snapshot;
      account.updatedAt = Date.now();
    });
  } catch {
    // 账号池写入失败不覆盖本次查询结果/错误
  }
}

async function refreshOneAccountQuota(
  account: AgyAccount,
  config: AgyRuntimeConfig,
  dataDir: string,
  agyBin: string,
): Promise<{ ok: boolean; error?: string }> {
  const env = buildAccountEnv(account, config, dataDir);
  const deadline = Date.now() + QUOTA_TIMEOUT_MS;
  const remaining = () => Math.max(500, deadline - Date.now());

  const handleExecError = (result: CommandResult): { ok: false; error: string } => {
    if (result.error === 'timeout') {
      const message = `查询超时（${Math.round(QUOTA_TIMEOUT_MS / 1000)} 秒）`;
      safeUpdateQuotaSnapshot(dataDir, account.id, {
        fetchedAt: Date.now(),
        buckets: [],
        ok: false,
        error: message,
      });
      return { ok: false, error: message };
    }
    const message = redactSensitiveText(
      `无法启动 agy：${result.message ?? '未知错误'}`,
    ).slice(0, 300);
    safeUpdateQuotaSnapshot(dataDir, account.id, {
      fetchedAt: Date.now(),
      buckets: [],
      ok: false,
      error: message,
    });
    return { ok: false, error: message };
  };

  let result = await runAgyCommand(agyBin, ['usage'], env, remaining());
  if (result.error) return handleExecError(result);
  if (result.code !== 0 && isUnknownUsageSubcommand(`${result.stdout}\n${result.stderr}`)) {
    result = await runAgyCommand(agyBin, ['-p', sanitizeArg('/usage')], env, remaining());
    if (result.error) return handleExecError(result);
  }

  const buckets = parseUsageOutput(result.stdout);
  if (buckets.length === 0) {
    const reason = summarizeErrorOutput(result.stdout, result.stderr, result.code);
    safeUpdateQuotaSnapshot(dataDir, account.id, {
      fetchedAt: Date.now(),
      buckets: [],
      ok: false,
      error: reason,
    });
    return { ok: false, error: reason };
  }
  safeUpdateQuotaSnapshot(dataDir, account.id, {
    fetchedAt: Date.now(),
    buckets,
    ok: true,
  });
  return { ok: true };
}

// ============================================================================
// 八、agy 版本探测（零 spawnSync，进程期一次性异步缓存，彻底杜绝轮询弹黑窗）
// ============================================================================

const agyVersionCache = new Map<string, string>();
const agyVersionInflight = new Map<string, Promise<string>>();

function probeAgyVersionAsync(agyBin: string): Promise<string> {
  if (!agyBin) return Promise.resolve('');
  const cached = agyVersionCache.get(agyBin);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = agyVersionInflight.get(agyBin);
  if (existing) return existing;

  const task = new Promise<string>((resolve) => {
    let settled = false;
    let output = '';
    let child: ChildProcess | null = null;
    const finish = (ver: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      agyVersionCache.set(agyBin, ver);
      agyVersionInflight.delete(agyBin);
      resolve(ver);
    };
    const timer = setTimeout(() => {
      killProcessTree(child);
      finish('');
    }, 4000);
    timer.unref?.();
    try {
      child = spawn(agyBin, ['--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      });
    } catch {
      finish('');
      return;
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      output += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      output += `\n${chunk}`;
    });
    child.on('error', () => finish(''));
    child.on('close', () => {
      const match = output.match(/(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)/);
      finish(match ? match[1] : '');
    });
  });

  agyVersionInflight.set(agyBin, task);
  return task;
}

/** 读取缓存中的 agy 版本号（绝不在状态轮询中执行同步 spawnSync） */
function getAgyVersion(agyBin: string, fallbackVersion?: string): string {
  if (!agyBin) return fallbackVersion ?? '';
  const cached = agyVersionCache.get(agyBin);
  if (cached) return cached;
  if (fallbackVersion) {
    agyVersionCache.set(agyBin, fallbackVersion);
    return fallbackVersion;
  }
  if (cached === undefined) {
    // 整个应用生命周期仅后台异步探测一次，杜绝定时轮询反复拉进程
    void probeAgyVersionAsync(agyBin);
  }
  return '';
}

// ============================================================================
// 九、登录会话管理
// ============================================================================

interface ActiveLoginSession {
  accountId: string;
  child: ChildProcess;
  status: AntigravityLoginStatus;
  authUrl: string | null;
  message?: string;
  email?: string | null;
  buffer: string;
  promptSeen: boolean;
  awaitingTimer: NodeJS.Timeout | null;
  timeoutTimer: NodeJS.Timeout | null;
  settled: boolean;
  startedAt: number;
  onEvent: (event: AntigravityLoginEvent) => void;
  homeDir: string;
  dataDir: string;
}

const activeLogins = new Map<string, ActiveLoginSession>();

const PROMPT_CODE_RE =
  /paste.*authorization\s*code|enter.*code|authorization\s*code|callback\s*url/i;

function extractAuthUrl(text: string): string | null {
  // 严格只匹配 https:// 授权链接，绝不被本地 http://127.0.0.1 回调地址锁死
  const matches = text.match(/https:\/\/[^\s"'<>]+/gi) ?? [];
  const cleaned = matches
    .map((url) => url.replace(/[).,;]+$/g, ''))
    .filter((url) => {
      if (url.length <= 8) return false;
      try {
        return new URL(url).protocol === 'https:';
      } catch {
        return false;
      }
    });
  if (cleaned.length === 0) return null;
  return (
    cleaned.find((url) => /accounts\.google\.com/i.test(url)) ??
    cleaned.find((url) => /oauth|auth|login|signin|consent|challenge/i.test(url)) ??
    cleaned[0]
  );
}

function extractEmail(text: string): string | null {
  const match = text.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  return match ? match[1] : null;
}

function summarizeLoginTail(text: string): string {
  const cleaned = redactSensitiveText(
    (text || '').replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]').replace(/\0/g, '').trim(),
  );
  return cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-2)
    .join(' | ')
    .slice(0, 400);
}

function emitLoginEvent(session: ActiveLoginSession, event: AntigravityLoginEvent): void {
  if (event.authUrl !== undefined) session.authUrl = event.authUrl;
  if (event.message !== undefined) session.message = event.message;
  if (event.email !== undefined) session.email = event.email;
  session.status = event.status;
  try {
    session.onEvent({ ...event });
  } catch {
    // 推送回调异常不影响登录流程
  }
}

function clearLoginTimers(session: ActiveLoginSession): void {
  if (session.awaitingTimer) {
    clearTimeout(session.awaitingTimer);
    session.awaitingTimer = null;
  }
  if (session.timeoutTimer) {
    clearTimeout(session.timeoutTimer);
    session.timeoutTimer = null;
  }
}

function scanLoginChunk(session: ActiveLoginSession, chunk: string): void {
  if (session.settled) return;
  session.buffer = (session.buffer + chunk).slice(-32768);

  if (!session.authUrl) {
    const found = extractAuthUrl(
      session.buffer.length > 4000 ? session.buffer.slice(-4000) : session.buffer,
    );
    if (found) {
      session.authUrl = found;
      if (session.status === 'awaiting_code') {
        emitLoginEvent(session, {
          accountId: session.accountId,
          status: 'awaiting_code',
          authUrl: found,
          message: '已捕获 Google 授权链接，请在浏览器完成授权后粘贴授权码或回调 URL',
        });
      } else {
        emitLoginEvent(session, {
          accountId: session.accountId,
          status: session.status,
          authUrl: found,
          message: '已捕获 Google 授权链接，等待浏览器授权完成…',
        });
      }
      if (session.promptSeen) {
        enterAwaitingCode(session);
      } else if (!session.awaitingTimer) {
        // 若 1.2s 内已捕获 URL 但未见粘贴授权码提示，也自动进入 awaiting_code
        session.awaitingTimer = setTimeout(() => {
          session.awaitingTimer = null;
          if (!session.settled) enterAwaitingCode(session);
        }, 1200);
      }
    }
  }

  if (!session.promptSeen && PROMPT_CODE_RE.test(session.buffer)) {
    session.promptSeen = true;
    enterAwaitingCode(session);
  }
}

function enterAwaitingCode(session: ActiveLoginSession): void {
  if (session.settled) return;
  if (session.awaitingTimer) {
    clearTimeout(session.awaitingTimer);
    session.awaitingTimer = null;
  }
  if (session.status === 'awaiting_code' || session.status === 'completing') return;
  emitLoginEvent(session, {
    accountId: session.accountId,
    status: 'awaiting_code',
    authUrl: session.authUrl,
    message: session.authUrl
      ? '请在浏览器完成 Google 授权，然后粘贴授权码或回调 URL'
      : '请在浏览器打开授权链接，然后粘贴授权码或回调 URL',
  });
}

function finalizeLoginBuffer(session: ActiveLoginSession): void {
  const full = session.buffer;
  if (!session.authUrl) {
    const found = extractAuthUrl(full);
    if (found) session.authUrl = found;
  }
  const email = extractEmail(full);
  if (email) session.email = email;
}

function handleLoginClose(session: ActiveLoginSession, code: number | null): void {
  if (session.settled) return;
  finalizeLoginBuffer(session);
  const email = session.email ?? null;
  const success = code === 0;
  const authUrl = session.authUrl;

  clearLoginTimers(session);
  session.settled = true;
  activeLogins.delete(session.accountId);

  if (success) {
    try {
      mutatePool(session.dataDir, (pool) => {
        const stored = pool.accounts.find((item) => item.id === session.accountId);
        if (!stored) return;
        stored.authRequired = false;
        stored.tosIsolated = false;
        delete stored.tosIsolatedAt;
        delete stored.tosIsolationReason;
        delete stored.lastError;
        delete stored.lastFailureKind;
        delete stored.consecutiveQuotaErrors;
        if (email) stored.email = email;
        stored.lastLoginAt = Date.now();
        stored.updatedAt = stored.lastLoginAt;
      });
      refreshAgyUpdateCheckTimestamp(session.homeDir);
    } catch {
      // 账号池写入失败不覆盖登录成功结果
    }
    emitLoginEvent(session, {
      accountId: session.accountId,
      status: 'success',
      authUrl,
      email,
      message: '登录成功，账号凭据已更新',
    });
  } else {
    const tail = summarizeLoginTail(session.buffer);
    emitLoginEvent(session, {
      accountId: session.accountId,
      status: 'error',
      authUrl,
      email: null,
      message: tail || `登录失败（退出码 ${code ?? 'unknown'}）`,
    });
  }
}

function stopLoginSession(session: ActiveLoginSession, emitCancelled: boolean): void {
  if (session.settled) return;
  clearLoginTimers(session);
  session.settled = true;
  activeLogins.delete(session.accountId);
  killProcessTree(session.child);
  if (emitCancelled) {
    emitLoginEvent(session, {
      accountId: session.accountId,
      status: 'cancelled',
      authUrl: session.authUrl,
      message: '已取消登录',
    });
  }
}

function getActiveLoginSnapshot(): AntigravityActiveLogin | null {
  let latest: ActiveLoginSession | null = null;
  for (const session of activeLogins.values()) {
    if (session.settled) continue;
    if (!latest || session.startedAt > latest.startedAt) latest = session;
  }
  if (!latest) return null;
  return {
    accountId: latest.accountId,
    status: latest.status,
    authUrl: latest.authUrl,
    ...(latest.message ? { message: redactSensitiveText(latest.message) } : {}),
    ...(latest.email ? { email: latest.email } : {}),
  };
}

// ============================================================================
// 十、对外核心 API
// ============================================================================

/** 将内部账号转为可安全传给渲染层的形态（代理认证信息与错误摘要脱敏） */
function toPublicAccount(account: AgyAccount): AgyAccount {
  const publicAccount: AgyAccount = {
    id: account.id,
    alias: account.alias,
    isPrimary: account.isPrimary,
    enabled: account.enabled,
    authRequired: account.authRequired,
    tosIsolated: account.tosIsolated,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    cooldowns: account.cooldowns,
    ...(account.accountDir ? { accountDir: account.accountDir } : {}),
    ...(account.proxyUrl ? { proxyUrl: redactProxyUrl(account.proxyUrl) } : {}),
    ...(account.email ? { email: account.email } : {}),
    ...(typeof account.tosIsolatedAt === 'number' ? { tosIsolatedAt: account.tosIsolatedAt } : {}),
    ...(account.tosIsolationReason
      ? { tosIsolationReason: redactSensitiveText(account.tosIsolationReason) }
      : {}),
    ...(typeof account.lastUsedAt === 'number' ? { lastUsedAt: account.lastUsedAt } : {}),
    ...(account.lastError ? { lastError: redactSensitiveText(account.lastError) } : {}),
    ...(account.lastFailureKind ? { lastFailureKind: account.lastFailureKind } : {}),
    ...(account.lastQuota ? { lastQuota: account.lastQuota } : {}),
    ...(typeof account.consecutiveQuotaErrors === 'number'
      ? { consecutiveQuotaErrors: account.consecutiveQuotaErrors }
      : {}),
  };
  return publicAccount;
}

function makeDefaultPublicConfig(): AntigravityPublicConfig {
  return {
    transport: 'acp',
    permissionMode: 'follow',
    proxyUrl: '',
    timeoutMs: DEFAULT_AGY_CONFIG.timeoutMs,
  };
}

/** 读取完整 Antigravity 状态（未安装时返回零污染空状态） */
export async function getAntigravityState(): Promise<AntigravityState> {
  const plugin = detectAntigravityPlugin();
  const dataDir = plugin.dataDir;
  if (!plugin.installed) {
    return {
      installed: false,
      availableOnDisk: plugin.availableOnDisk,
      pluginPath: plugin.pluginPath,
      dataDir,
      agyBin: '',
      agyVersion: '',
      config: makeDefaultPublicConfig(),
      accounts: [],
      preferredByFamily: {},
      catalog: {
        models: [],
        fetchedAt: 0,
        source: 'fallback',
      },
      activeLogin: null,
    };
  }

  const config = loadConfig(dataDir);
  const pool = readPool(dataDir);
  const agyBin = resolveAgyBin(config);
  const cachedCatalog = loadCachedCatalog(dataDir);
  const catalog = cachedCatalog ?? createFallbackCatalog();
  const agyVersion = getAgyVersion(agyBin, catalog.agyVersion);

  return {
    installed: true,
    availableOnDisk: true,
    pluginPath: plugin.pluginPath,
    dataDir,
    agyBin,
    agyVersion,
    config: {
      transport: config.transport,
      permissionMode: config.permissionMode,
      proxyUrl: redactProxyUrl(config.proxyUrl),
      timeoutMs: config.timeoutMs,
    },
    accounts: pool.accounts.map(toPublicAccount),
    preferredByFamily: pool.preferredByFamily,
    catalog,
    activeLogin: getActiveLoginSnapshot(),
  };
}

function ensurePluginInstalled(): AntigravityPluginInfo {
  const plugin = detectAntigravityPlugin();
  if (!plugin.installed) {
    throw new Error('未检测到 Antigravity 插件，已跳过操作');
  }
  return plugin;
}

/** 校验并原子写入 config.json */
export async function updateAntigravityConfig(
  patch: AntigravityConfigPatch,
): Promise<AntigravityState> {
  const plugin = ensurePluginInstalled();
  const current = loadConfig(plugin.dataDir);
  const next: AgyRuntimeConfig = { ...current };

  if (patch?.transport !== undefined) {
    if (patch.transport !== 'acp' && patch.transport !== 'cli') {
      throw new Error('无效的传输模式，仅支持 acp 或 cli');
    }
    next.transport = patch.transport;
  }
  if (patch?.permissionMode !== undefined) {
    const allowed: AgyPermissionMode[] = ['follow', 'skip', 'auto', 'accept-edits', 'plan'];
    if (!allowed.includes(patch.permissionMode)) {
      throw new Error('无效的权限策略');
    }
    next.permissionMode = patch.permissionMode;
  }
  if (patch?.proxyUrl !== undefined) {
    next.proxyUrl = validateProxyUrlInput(patch.proxyUrl);
  }

  saveConfig(plugin.dataDir, next);
  return getAntigravityState();
}

/** 新增备用隔离账号（带 accounts.lock 写入并创建 .gemini/antigravity-cli 隔离目录） */
export async function addAntigravityAccount(opts: {
  alias: string;
  proxyUrl?: string;
}): Promise<AntigravityAddAccountResult> {
  const plugin = ensurePluginInstalled();
  const dataDir = plugin.dataDir;
  const aliasInput = sanitizeArg(opts?.alias ?? '').trim();
  if (!aliasInput) throw new Error('账号别名不能为空');
  const proxyInput =
    opts?.proxyUrl !== undefined && opts.proxyUrl.trim().length > 0
      ? validateProxyUrlInput(opts.proxyUrl)
      : undefined;

  const created = mutatePool(dataDir, (pool) => {
    const aliasKey = aliasInput.toLowerCase();
    if (
      pool.accounts.some((item) => item.alias.trim().toLowerCase() === aliasKey)
    ) {
      throw new Error(`账号别名「${aliasInput}」已存在，请更换其他别名`);
    }
    const now = Date.now();
    let id = '';
    do {
      id = `acc_${now}_${crypto.randomBytes(2).toString('hex')}`;
    } while (pool.accounts.some((item) => item.id === id));
    const accountDir = path.join(accountsRootDir(dataDir), id);
    fs.mkdirSync(path.join(accountDir, '.gemini', 'antigravity-cli'), { recursive: true });
    const account: AgyAccount = {
      id,
      alias: aliasInput,
      isPrimary: false,
      enabled: true,
      accountDir,
      ...(proxyInput ? { proxyUrl: proxyInput } : {}),
      authRequired: true,
      tosIsolated: false,
      createdAt: now,
      updatedAt: now,
      cooldowns: {},
    };
    pool.accounts.push(account);
    return account;
  });

  const state = await getAntigravityState();
  const publicAccount = state.accounts.find((item) => item.id === created.id) ?? toPublicAccount(created);
  return { account: publicAccount, state };
}

/** 带锁更新账号信息（别名 / 启停 / 代理） */
export async function updateAntigravityAccount(
  opts: AntigravityAccountPatch,
): Promise<AntigravityState> {
  const plugin = ensurePluginInstalled();
  const dataDir = plugin.dataDir;
  const id = sanitizeArg(opts?.id ?? '').trim();
  if (!id) throw new Error('缺少账号 ID');

  let proxyValue: string | undefined | null | undefined;
  if (opts.clearProxy) {
    proxyValue = null;
  } else if (opts.proxyUrl !== undefined) {
    const trimmed = opts.proxyUrl.trim();
    proxyValue = trimmed.length > 0 ? validateProxyUrlInput(trimmed) : null;
  }

  mutatePool(dataDir, (pool) => {
    const account = pool.accounts.find((item) => item.id === id);
    if (!account) throw new Error(`未找到 Antigravity 账号：${id}`);
    if (opts.alias !== undefined) {
      const nextAlias = sanitizeArg(opts.alias).trim();
      if (!nextAlias) throw new Error('账号别名不能为空');
      const aliasKey = nextAlias.toLowerCase();
      if (
        pool.accounts.some(
          (item) => item.id !== account.id && item.alias.trim().toLowerCase() === aliasKey,
        )
      ) {
        throw new Error(`账号别名「${nextAlias}」已存在，请更换其他别名`);
      }
      account.alias = nextAlias;
    }
    if (opts.enabled !== undefined) {
      const nextEnabled = Boolean(opts.enabled);
      if (!nextEnabled && account.enabled) {
        const hasOtherHealthyAccount = pool.accounts.some(
          (item) =>
            item.id !== account.id &&
            item.enabled &&
            !item.authRequired &&
            !item.tosIsolated,
        );
        if (!hasOtherHealthyAccount) {
          throw new Error('至少需保留 1 个已登录且未隔离的可用账号，无法停用该账号');
        }
      }
      account.enabled = nextEnabled;
    }
    if (proxyValue !== undefined) {
      if (proxyValue === null) {
        delete account.proxyUrl;
      } else {
        account.proxyUrl = proxyValue;
      }
    }
    account.updatedAt = Date.now();
  });

  return getAntigravityState();
}

/** 严格 realpathSync 越界校验后安全清理隔离目录 */
function safeRemoveIsolationDir(dataDir: string, accountId: string, accountDir?: string): void {
  if (!accountId || accountId === '.' || accountId === '..' || /[\\/]/.test(accountId)) return;
  const rootCandidate = accountsRootDir(dataDir);
  if (!fs.existsSync(rootCandidate)) return;
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(rootCandidate);
  } catch {
    return;
  }
  const targets = new Set<string>([path.resolve(path.join(rootCandidate, accountId))]);
  if (accountDir && accountDir.trim()) {
    targets.add(path.resolve(accountDir));
  }
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      const realTarget = fs.realpathSync(target);
      const rel = path.relative(realRoot, realTarget);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      fs.rmSync(realTarget, { recursive: true, force: true });
    } catch {
      // 隔离目录清理失败（文件占用等）不影响已移除的账号记录
    }
  }
}

/** 禁止删除 primary；带锁移除账号并安全清理隔离目录 */
export async function removeAntigravityAccount(accountId: string): Promise<AntigravityState> {
  const plugin = ensurePluginInstalled();
  const dataDir = plugin.dataDir;
  const id = sanitizeArg(accountId ?? '').trim();
  if (!id) throw new Error('缺少账号 ID');
  if (id === 'primary') throw new Error('内置主账号 primary 禁止删除');

  const removed = mutatePool(dataDir, (pool) => {
    const index = pool.accounts.findIndex((item) => item.id === id);
    if (index < 0) throw new Error(`未找到 Antigravity 账号：${id}`);
    const [account] = pool.accounts.splice(index, 1);
    for (const family of FAMILY_LIST) {
      if (pool.preferredByFamily[family] === id) {
        delete pool.preferredByFamily[family];
      }
    }
    return account;
  });

  safeRemoveIsolationDir(dataDir, id, removed?.accountDir);
  return getAntigravityState();
}

/** 带锁设置或取消（null）模型族首选账号 */
export async function setAntigravityPreferred(
  family: AgyModelFamily,
  accountId: string | null,
): Promise<AntigravityState> {
  const plugin = ensurePluginInstalled();
  if (family !== 'gemini' && family !== 'claude') {
    throw new Error('无效的模型族，仅支持 gemini 或 claude');
  }
  const id = sanitizeArg(accountId ?? '').trim();
  mutatePool(plugin.dataDir, (pool) => {
    if (!id) {
      delete pool.preferredByFamily[family];
      return;
    }
    if (!pool.accounts.some((account) => account.id === id)) {
      throw new Error(`未找到 Antigravity 账号：${id}`);
    }
    pool.preferredByFamily[family] = id;
  });
  return getAntigravityState();
}

/** 带锁清除冷却、连续配额错误、TOS 隔离与 lastError（不传 id 表示全部账号） */
export async function clearAntigravityCooldown(accountId?: string): Promise<AntigravityState> {
  const plugin = ensurePluginInstalled();
  const id = sanitizeArg(accountId ?? '').trim();
  mutatePool(plugin.dataDir, (pool) => {
    const targets = id
      ? pool.accounts.filter((account) => account.id === id)
      : pool.accounts;
    if (id && targets.length === 0) {
      throw new Error(`未找到 Antigravity 账号：${id}`);
    }
    const now = Date.now();
    for (const account of targets) {
      account.cooldowns = {};
      delete account.consecutiveQuotaErrors;
      account.tosIsolated = false;
      delete account.tosIsolatedAt;
      delete account.tosIsolationReason;
      delete account.lastError;
      delete account.lastFailureKind;
      account.updatedAt = now;
    }
  });
  return getAntigravityState();
}

/** 刷新指定账号或全部已启用账号配额（优先 agy usage，未知子命令回退 agy -p /usage） */
export async function refreshAntigravityQuota(
  accountId?: string,
): Promise<AntigravityQuotaResult> {
  const plugin = detectAntigravityPlugin();
  if (!plugin.installed) {
    return { ok: false, state: await getAntigravityState(), results: [] };
  }
  const dataDir = plugin.dataDir;
  const config = loadConfig(dataDir);
  const pool = readPool(dataDir);
  const agyBin = resolveAgyBin(config);

  let targets: AgyAccount[];
  const targetId = sanitizeArg(accountId ?? '').trim();
  if (targetId) {
    const account = pool.accounts.find((item) => item.id === targetId);
    if (!account) {
      return {
        ok: false,
        state: await getAntigravityState(),
        results: [{ accountId: targetId, ok: false, error: `未找到 Antigravity 账号：${targetId}` }],
      };
    }
    targets = [account];
  } else {
    targets = pool.accounts.filter((account) => account.enabled);
  }

  const results: AntigravityQuotaAccountResult[] = [];
  for (const account of targets) {
    try {
      const outcome = await refreshOneAccountQuota(account, config, dataDir, agyBin);
      results.push({
        accountId: account.id,
        ok: outcome.ok,
        ...(outcome.error ? { error: outcome.error } : {}),
      });
    } catch (err) {
      results.push({
        accountId: account.id,
        ok: false,
        error: safeErrorMessage(err),
      });
    }
  }

  const state = await getAntigravityState();
  const ok = results.length > 0 && results.every((item) => item.ok);
  return { ok, state, results };
}

/** 调用官方 agy models 刷新并原子写入 model-catalog.json */
export async function refreshAntigravityModels(): Promise<AntigravityState> {
  const plugin = ensurePluginInstalled();
  const dataDir = plugin.dataDir;
  const config = loadConfig(dataDir);
  const pool = readPool(dataDir);
  const agyBin = resolveAgyBin(config);
  const primary = pool.accounts.find((account) => account.isPrimary) ?? pool.accounts[0];
  const env = primary
    ? buildAccountEnv(primary, config, dataDir)
    : buildProxyEnv(sanitizeEnvObject(process.env), config.proxyUrl);

  const result = await runAgyCommand(agyBin, ['models'], env, 20_000);
  if (result.error === 'timeout') {
    throw new Error('刷新 Antigravity 模型超时（20 秒）');
  }
  if (result.error === 'spawn') {
    throw new Error(
      redactSensitiveText(`启动 agy models 失败：${result.message ?? '未知错误'}`),
    );
  }
  const rawEntries = parseAgyModelsOutput(result.stdout);
  if (rawEntries.length === 0) {
    const detail = summarizeErrorOutput(result.stdout, result.stderr, result.code);
    throw new Error(
      `agy models 未返回可用模型（退出码 ${result.code ?? 'unknown'}）${detail ? `：${detail}` : ''}`,
    );
  }
  const folded = foldRawModels(rawEntries);
  if (folded.length === 0) {
    throw new Error('agy models 输出无法折叠为可用模型');
  }
  const version =
    getAgyVersion(agyBin, loadCachedCatalog(dataDir)?.agyVersion) ||
    (await probeAgyVersionAsync(agyBin));
  saveCachedCatalog(dataDir, {
    models: folded,
    fetchedAt: Date.now(),
    source: 'live',
    ...(version ? { agyVersion: version } : {}),
  });
  return getAntigravityState();
}

/** 启动可视化 OAuth 官方登录会话（不阻塞等待进程结束，通过 onEvent 推送状态） */
export async function startAntigravityLogin(
  accountId: string,
  onEvent: (event: AntigravityLoginEvent) => void,
): Promise<AntigravityLoginStartResult> {
  const plugin = detectAntigravityPlugin();
  const id = sanitizeArg(accountId ?? '').trim();
  if (!plugin.installed) {
    const state = await getAntigravityState();
    return { ok: false, accountId: id, state, error: '未检测到 Antigravity 插件' };
  }
  const dataDir = plugin.dataDir;
  const pool = readPool(dataDir);
  const account = pool.accounts.find((item) => item.id === id);
  if (!account) {
    const state = await getAntigravityState();
    return { ok: false, accountId: id, state, error: `未找到 Antigravity 账号：${id}` };
  }

  // 若已有同账号登录进程先清理
  const existing = activeLogins.get(id);
  if (existing) stopLoginSession(existing, false);

  const config = loadConfig(dataDir);
  const dirs = resolveAccountIsolationDirs(account, dataDir);
  try {
    fs.mkdirSync(dirs.homeDir, { recursive: true });
    fs.mkdirSync(dirs.geminiDir, { recursive: true });
    fs.mkdirSync(dirs.appDataDir, { recursive: true });
  } catch {
    // 目录创建失败时仍继续启动，由 agy 给出明确错误
  }
  refreshAgyUpdateCheckTimestamp(dirs.homeDir);

  const env = buildAccountEnv(account, config, dataDir);
  const agyBin = resolveAgyBin(config);
  const isPrimary = account.isPrimary || account.id === 'primary';
  const args = isPrimary
    ? ['acp', '--login']
    : [
        'acp',
        '--login',
        '--gemini-dir',
        sanitizeArg(dirs.geminiDir),
        '--app-data-dir',
        sanitizeArg(dirs.appDataDir),
      ];

  let child: ChildProcess;
  try {
    child = spawn(agyBin, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
  } catch (err) {
    const state = await getAntigravityState();
    return {
      ok: false,
      accountId: id,
      state,
      error: `启动 agy acp --login 失败：${safeErrorMessage(err)}`,
    };
  }

  const session: ActiveLoginSession = {
    accountId: id,
    child,
    status: 'starting',
    authUrl: null,
    buffer: '',
    promptSeen: false,
    awaitingTimer: null,
    timeoutTimer: null,
    settled: false,
    startedAt: Date.now(),
    onEvent,
    homeDir: dirs.homeDir,
    dataDir,
  };
  activeLogins.set(id, session);

  emitLoginEvent(session, {
    accountId: id,
    status: 'starting',
    message: '正在启动官方 agy 登录进程…',
  });

  const timeoutMs = config.timeoutMs > 0 ? config.timeoutMs : 600_000;
  session.timeoutTimer = setTimeout(() => {
    if (session.settled) return;
    clearLoginTimers(session);
    session.settled = true;
    activeLogins.delete(id);
    killProcessTree(child);
    emitLoginEvent(session, {
      accountId: id,
      status: 'error',
      authUrl: session.authUrl,
      message: `登录超时（${Math.round(timeoutMs / 1000)} 秒）`,
    });
  }, timeoutMs);

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdin?.on('error', () => {
    // 进程提前退出可能导致 stdin EPIPE，由 close/error 事件统一收口
  });
  child.stdout?.on('data', (chunk: string) => scanLoginChunk(session, String(chunk)));
  child.stderr?.on('data', (chunk: string) => scanLoginChunk(session, String(chunk)));
  child.on('error', (err) => {
    if (session.settled) return;
    clearLoginTimers(session);
    session.settled = true;
    activeLogins.delete(id);
    emitLoginEvent(session, {
      accountId: id,
      status: 'error',
      authUrl: session.authUrl,
      message: `启动 agy acp --login 失败：${safeErrorMessage(err)}`,
    });
  });
  child.on('close', (code) => handleLoginClose(session, code));

  const state = await getAntigravityState();
  return { ok: true, accountId: id, state };
}

/** 提交用户粘贴的授权码或回调 URL（绝不记录/回传明文授权码） */
export async function submitAntigravityLoginCode(
  accountId: string,
  rawCode: string,
): Promise<{ ok: boolean; error?: string }> {
  const id = sanitizeArg(accountId ?? '').trim();
  const session = activeLogins.get(id);
  if (!session || session.settled) {
    return { ok: false, error: '当前账号没有进行中的登录会话' };
  }
  const clean = sanitizeArg(rawCode ?? '').trim();
  if (!clean) return { ok: false, error: '请先粘贴授权码或回调 URL' };

  try {
    const stdin = session.child.stdin;
    if (!stdin || stdin.destroyed) {
      return { ok: false, error: '登录进程输入通道不可用' };
    }
    stdin.write(`${clean}\n`);
    stdin.end();
  } catch (err) {
    return {
      ok: false,
      error: `写入授权码失败：${safeErrorMessage(err)}`,
    };
  }

  emitLoginEvent(session, {
    accountId: id,
    status: 'completing',
    authUrl: session.authUrl,
    message: '授权码已提交，正在完成登录…',
  });
  return { ok: true };
}

/** 取消指定账号的进行中登录会话（终止进程树并推送 cancelled） */
export async function cancelAntigravityLogin(
  accountId: string,
): Promise<{ ok: boolean }> {
  const id = sanitizeArg(accountId ?? '').trim();
  const session = activeLogins.get(id);
  if (!session) return { ok: false };
  stopLoginSession(session, true);
  return { ok: true };
}

/** Electron before-quit 时彻底清理全部在途登录子进程 */
export function disposeAntigravityBridge(): void {
  for (const session of Array.from(activeLogins.values())) {
    try {
      clearLoginTimers(session);
      session.settled = true;
      killProcessTree(session.child);
    } catch {
      // 退出阶段忽略清理异常
    }
  }
  activeLogins.clear();
}
