/**
 * ============================================================
 * 【模块说明】Pi 原生账号凭证、内核一键更新与工作区附件服务（electron/updaterAndAuth.ts）
 * 【核心原则：100% 纯原生 · 零私有配置库】
 *   1. 模型凭证管理：直接读写 Pi 官方 `<agent-dir>/auth.json` 与 `<agent-dir>/models.json`，
 *      并与系统环境变量、官方 `pi auth login/logout` 命令行 100% 双向互通。
 *      向前端返回状态时对所有 API Key 严格打码脱敏（如 `sk-•••9a2f`），绝不泄露明文密钥。
 *   2. Pi 内核检测与一键更新：自动识别本机安装的 `@earendil-works/pi-coding-agent` 版本，
 *      对比 npm 官方源最新稳定版，一键调用官方 `pi update --all`（含 npm 全局覆盖兜底）无感升级。
 *   3. 原生文件/图片附件与 `@` 工作区检索：
 *      - 图片转为 Pi RPC 原生要求的纯 Base64 `image` 载荷；
 *      - 代码/文档仅提取路径、体积与极短预览摘要（绝不硬塞几十 KB 文本污染上下文，交由 Pi 原生 `read` 工具按需精读）；
 *      - BFS 广度优先异步扫描工作区文件，自动过滤构建产物目录，支撑 `@` 秒级模糊补全。
 * ============================================================
 */
import { execFile, execFileSync, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  buildPiChildEnv,
  buildWinCmdVerbatimArgs,
  detectPiVersion,
  invalidatePiLaunchSpecCache,
  resolveNpmLaunchSpec,
  resolvePiAgentDir,
  resolvePiLaunchSpec,
} from './piRpcBridge';
import { isBuiltinPiProvider } from './modelCatalogSync';
import {
  ALL_BUILTIN_TOOL_GROUPS,
  type BuiltinToolGroupId,
  normalizeSessionLoadout,
  type SessionLoadout,
} from './skillsLibrary';

// ============================================================================
// 与 src/types/pi.ts 严格一字不差对齐的共享数据结构（保持 electron 独立 rootDir 编译）
// ============================================================================

/** 单个模型提供商的原生鉴权就绪状态 */
export interface ProviderAuthStatus {
  providerId: string;
  configured: boolean;
  source?: 'auth_json_key' | 'auth_json_oauth' | 'env' | 'local_models_json' | 'none';
  maskedKey?: string;
}

/** Pi 内核版本与在线更新检查结果 */
export interface PiUpdateStatus {
  installed: boolean;
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  agentDir: string;
  piBinaryPath: string;
  checkedAt: number;
  error?: string;
}

/** 执行一键更新 Pi 后的运行结果与终端输出日志 */
export interface PiUpdateRunResult {
  success: boolean;
  output: string;
  newVersion: string;
}

/** Pi Shell 外壳客户端自身的 GitHub 更新检测状态 */
export interface ShellUpdateStatus {
  currentVersion: string;
  repoSlug: string;
  mode: 'git' | 'release' | 'unconfigured';
  latestVersionOrCommit?: string;
  hasUpdate: boolean;
  releaseUrl?: string;
  checkedAt: number;
  message?: string;
}

/** 执行一键更新 Pi Shell 外壳后的运行结果 */
export interface ShellUpdateRunResult {
  success: boolean;
  output: string;
  needRelaunch?: boolean;
  releaseUrl?: string;
}

/** 输入框待发送的图片或本地文件附件对象 */
export interface ComposerAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  filePath?: string;
  relativePath?: string;
  sizeBytes: number;
  mimeType: string;
  base64Data?: string;
  textPreview?: string;
}

// ============================================================================
// 内部常量：官方环境变量映射表、附件类型表与扫描忽略目录
// ============================================================================

/**
 * Pi v1.9.1 官方 docs/providers.md 与 docs/subscriptions.md 定义的环境变量映射表
 * 用于探测用户通过系统环境变量配置的免落盘密钥
 */
const PROVIDER_ENV_VARS: Record<string, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
  openai: ['OPENAI_API_KEY'],
  google: ['GEMINI_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  'github-copilot': ['COPILOT_GITHUB_TOKEN'],
  'kimi-coding': ['KIMI_API_KEY'],
  'zai-coding-cn': ['ZAI_CODING_CN_API_KEY'],
  zai: ['ZAI_API_KEY'],
  'qwen-token-plan-individual-cn': ['QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY'],
  'qwen-token-plan-individual': ['QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY'],
  'qwen-token-plan-cn': ['QWEN_TOKEN_PLAN_TEAM_CN_API_KEY'],
  'qwen-token-plan': ['QWEN_TOKEN_PLAN_TEAM_API_KEY'],
  xai: ['XAI_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  'minimax-cn': ['MINIMAX_CN_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  'moonshotai-cn': ['MOONSHOT_API_KEY'],
  moonshotai: ['MOONSHOT_API_KEY'],
  moonshot: ['MOONSHOT_API_KEY'],
  groq: ['GROQ_API_KEY'],
  mistral: ['MISTRAL_API_KEY'],
  radius: ['RADIUS_API_KEY'],
  azure: ['AZURE_OPENAI_API_KEY'],
  nvidia: ['NVIDIA_API_KEY'],
  cerebras: ['CEREBRAS_API_KEY'],
  together: ['TOGETHER_API_KEY'],
  fireworks: ['FIREWORKS_API_KEY'],
  baseten: ['BASETEN_API_KEY'],
  huggingface: ['HF_TOKEN'],
  opencode: ['OPENCODE_API_KEY'],
  'opencode-go': ['OPENCODE_API_KEY'],
  'vercel-ai-gateway': ['AI_GATEWAY_API_KEY'],
  xiaomi: ['XIAOMI_API_KEY'],
  'xiaomi-token-plan-cn': ['XIAOMI_TOKEN_PLAN_CN_API_KEY'],
  'xiaomi-token-plan-ams': ['XIAOMI_TOKEN_PLAN_AMS_API_KEY'],
  'xiaomi-token-plan-sgp': ['XIAOMI_TOKEN_PLAN_SGP_API_KEY'],
};

/** Pi 多模态消息原生支持的光栅图片扩展名与对应 MIME 类型 */
const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** 常见代码与文档文件 MIME 类型映射 */
const FILE_MIME_BY_EXT: Record<string, string> = {
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
  '.yml': 'text/yaml',
  '.yaml': 'text/yaml',
  '.toml': 'application/toml',
  '.py': 'text/x-python',
  '.go': 'text/x-go',
  '.rs': 'text/x-rust',
  '.java': 'text/x-java-source',
  '.c': 'text/x-c',
  '.cpp': 'text/x-c++',
  '.h': 'text/x-c',
  '.cs': 'text/x-csharp',
  '.sql': 'application/sql',
  '.sh': 'text/x-shellscript',
  '.bat': 'text/x-bat',
  '.ps1': 'text/x-powershell',
  '.pdf': 'application/pdf',
};

/** `@` 工作区文件检索时自动跳过的大型依赖、构建产物与缓存目录 */
const IGNORED_WORKSPACE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'release',
  '.next',
  '.nuxt',
  '.turbo',
  'build-cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'out',
  'npm-cache',
  'npm-global',
  'electron-cache',
]);

// ============================================================================
// 工具辅助函数（脱敏、JSON 安全读写、子进程异步执行、ANSI 清理）
// ============================================================================

/**
 * 按需延迟获取 Electron 主进程模块
 * 说明：这样即使在纯 Node.js（如自动化自测 `node -e`）中直接 require 本模块也绝不会报错崩溃
 */
function getElectronModule(): typeof import('electron') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('electron');
    if (mod && typeof mod === 'object' && ('shell' in mod || 'dialog' in mod)) {
      return mod as typeof import('electron');
    }
  } catch {
    // 非 Electron 运行环境
  }
  return null;
}

/**
 * 对敏感 API Key 做安全头尾保留中间打码（例如 `sk-•••9a2f`），绝不向前端暴露明文
 */
export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  // Pi 支持 `!command` 动态密钥命令，仅提示类型而不泄露完整命令参数
  if (trimmed.startsWith('!')) {
    return '!••• (命令动态解析)';
  }
  if (trimmed.length <= 4) {
    return '••••';
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}•••${trimmed.slice(-2)}`;
  }
  const prefix = trimmed.startsWith('sk-') ? 'sk-' : trimmed.slice(0, 3);
  const suffix = trimmed.slice(-4);
  return `${prefix}•••${suffix}`;
}

/** 清理终端输出中的 ANSI 颜色控制符，便于在桌面 UI 日志框中清爽展示 */
function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

/** 安全读取 JSON 对象文件（不存在、为空或磁盘 JSON 损坏时返回 `{}`，绝不击穿主进程启动） */
function readJsonObjectSafe(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 容错：避免单文件损坏导致应用启动崩溃
  }
  return {};
}

/** 以 UTF-8 标准缩进原子写入 JSON 对象文件（防同毫秒撞名与 Windows 杀软短锁泄漏） */
function writeJsonObjectAtomic(filePath: string, data: Record<string, unknown>): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const content = JSON.stringify(data, null, 2) + '\n';
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tempPath, content, 'utf8');
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // 忽略清理失败
    }
    // Windows 偶发 EPERM/EBUSY 时直接原地覆写兜底
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EBUSY') {
      fs.writeFileSync(filePath, content, 'utf8');
      return;
    }
    throw err;
  }
}

/** 异步运行外部命令并捕获 stdout / stderr（自带超时保护与可选工作目录） */
function execCommandAsync(
  command: string,
  args: string[],
  options: {
    timeoutMs?: number;
    useShell?: boolean;
    agentDir?: string;
    cwd?: string;
    extraEnv?: Record<string, string>;
  } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  const { timeoutMs = 8000, useShell = false, agentDir, cwd, extraEnv } = options;
  const childEnv: NodeJS.ProcessEnv = {
    ...buildPiChildEnv(agentDir),
    ...(extraEnv || {}),
  };
  return new Promise((resolve) => {
    const isWinCmd =
      process.platform === 'win32' && (useShell || /\.(?:cmd|bat)$/i.test(command));
    const execBin = isWinCmd ? process.env.ComSpec || 'cmd.exe' : command;
    const execArgs = isWinCmd ? buildWinCmdVerbatimArgs(command, args) : args;
    execFile(
      execBin,
      execArgs,
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        shell: false,
        windowsVerbatimArguments: isWinCmd,
        cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
        env: childEnv,
      },
      (err, stdout, stderr) => {
        const exitCode =
          err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
            ? ((err as unknown as { code: number }).code)
            : err
              ? 1
              : 0;
        resolve({
          code: exitCode,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : err ? err.message : '',
        });
      }
    );
  });
}

// ============================================================================
// 一、原生 Provider 凭证读写与状态探测
// ============================================================================

/**
 * 读取 `<agent-dir>/auth.json`、`<agent-dir>/models.json` 与进程环境变量，
 * 汇总当前所有已配置模型提供商的就绪状态与脱敏摘要。
 */
export async function getProviderStatuses(): Promise<Record<string, ProviderAuthStatus>> {
  const agentDir = resolvePiAgentDir();
  const statuses: Record<string, ProviderAuthStatus> = {};

  // 1. 最低优先级：检查当前进程环境变量中的官方 API Key
  for (const [providerId, envNames] of Object.entries(PROVIDER_ENV_VARS)) {
    for (const envName of envNames) {
      const val = process.env[envName];
      if (typeof val === 'string' && val.trim().length > 0) {
        statuses[providerId] = {
          providerId,
          configured: true,
          source: 'env',
          maskedKey: maskApiKey(val),
        };
        break;
      }
    }
  }

  // 2. 中等优先级：检查 `<agent-dir>/models.json` 中配置的本地兼容端点（如 Ollama / llama.cpp）
  const modelsPath = path.join(agentDir, 'models.json');
  try {
    const modelsDoc = readJsonObjectSafe(modelsPath);
    const providersNode = modelsDoc.providers;
    if (providersNode && typeof providersNode === 'object' && !Array.isArray(providersNode)) {
      for (const [providerId, rawCfg] of Object.entries(providersNode as Record<string, unknown>)) {
        if (!rawCfg || typeof rawCfg !== 'object') continue;
        const cfg = rawCfg as {
          baseUrl?: unknown;
          apiKey?: unknown;
          models?: unknown;
        };
        const hasModels = Array.isArray(cfg.models) && cfg.models.length > 0;
        const hasApiKey = typeof cfg.apiKey === 'string' && cfg.apiKey.trim().length > 0;
        // 仅当该条目显式携带 apiKey、或是本地免 Key 提供商（如 ollama / 非内置自定义端点）时才视为认证来源；
        // 若内置厂商仅在 models.json 追加了自定义模型 ID（无 apiKey），不应在密钥被移除后误判为“已就绪”
        const isBuiltin = await isBuiltinPiProvider(providerId);
        const providesLocalAuth = hasApiKey || providerId === 'ollama' || (!isBuiltin && hasModels);
        if (providesLocalAuth) {
          const rawApiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
          const baseUrlText = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.trim() : '';
          // 若 apiKey 不是本地占位词 'ollama'，一律按敏感密钥脱敏；若是本地端点则展示 Base URL
          const displayHint =
            rawApiKey && rawApiKey.toLowerCase() !== 'ollama' && rawApiKey !== providerId
              ? maskApiKey(rawApiKey)
              : baseUrlText || undefined;

          statuses[providerId] = {
            providerId,
            configured: true,
            source: 'local_models_json',
            maskedKey: displayHint,
          };
        }
      }
    }
  } catch {
    // 忽略格式异常的自定义 models.json，不阻断主界面加载
  }

  // 3. 最高优先级：检查 Pi 官方 `<agent-dir>/auth.json` 存储的 API Key 或 OAuth 令牌
  const authPath = path.join(agentDir, 'auth.json');
  try {
    const authDoc = readJsonObjectSafe(authPath);
    for (const [providerId, rawCred] of Object.entries(authDoc)) {
      if (!rawCred) continue;
      if (typeof rawCred === 'string' && rawCred.trim()) {
        statuses[providerId] = {
          providerId,
          configured: true,
          source: 'auth_json_key',
          maskedKey: maskApiKey(rawCred),
        };
        continue;
      }
      if (typeof rawCred === 'object' && !Array.isArray(rawCred)) {
        const cred = rawCred as Record<string, unknown>;
        if (cred.type === 'api_key' || typeof cred.key === 'string') {
          const keyStr = typeof cred.key === 'string' ? cred.key.trim() : '';
          if (keyStr) {
            statuses[providerId] = {
              providerId,
              configured: true,
              source: 'auth_json_key',
              maskedKey: maskApiKey(keyStr),
            };
          }
        } else if (Object.keys(cred).length > 0) {
          // OAuth 订阅登录凭证（绝不向前端回传任何 access/refresh token 明文）
          statuses[providerId] = {
            providerId,
            configured: true,
            source: 'auth_json_oauth',
          };
        }
      }
    }
  } catch {
    // 忽略异常 auth.json
  }

  // 兼容旧版 Pi Shell 可能写入的 legacy `moonshot` 键名，平滑映射到 Pi 原生 `moonshotai-cn`
  if (statuses.moonshot?.configured && !statuses['moonshotai-cn']?.configured) {
    statuses['moonshotai-cn'] = {
      ...statuses.moonshot,
      providerId: 'moonshotai-cn',
    };
  }

  return statuses;
}

/**
 * 将指定提供商的 API Key 按 Pi 官方原生格式写入 `<agent-dir>/auth.json`
 * 严格保留其他已配置提供商的数据不丢失。
 */
export async function saveProviderApiKey(
  providerId: string,
  apiKey: string
): Promise<{ success: boolean; error?: string }> {
  const cleanId = (providerId || '').trim();
  const cleanKey = (apiKey || '').trim();
  if (!cleanId) {
    return { success: false, error: '提供商标识（providerId）不能为空' };
  }
  if (!cleanKey) {
    return { success: false, error: '请输入有效的 API Key' };
  }

  try {
    const agentDir = resolvePiAgentDir();
    const authPath = path.join(agentDir, 'auth.json');
    const authDoc = readJsonObjectSafe(authPath);

    // 若用户原本在 auth.json 为该提供商配置过附加 env 字段（如 Cloudflare Account ID），予以保留
    const prevEntry = authDoc[cleanId];
    const preservedEnv =
      prevEntry &&
      typeof prevEntry === 'object' &&
      !Array.isArray(prevEntry) &&
      (prevEntry as Record<string, unknown>).env &&
      typeof (prevEntry as Record<string, unknown>).env === 'object'
        ? { env: (prevEntry as Record<string, unknown>).env }
        : {};

    authDoc[cleanId] = {
      type: 'api_key',
      key: cleanKey,
      ...preservedEnv,
    };
    // 保存新版原生 moonshotai-cn 时自动清理旧版残留的 moonshot 键名
    if (cleanId === 'moonshotai-cn' && 'moonshot' in authDoc) {
      delete authDoc.moonshot;
    }

    writeJsonObjectAtomic(authPath, authDoc);
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: `写入原生 auth.json 失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * 移除指定提供商的原生认证配置：
 * 1. 清理 `<agent-dir>/auth.json` 中的对应键；
 * 2. 若 `<agent-dir>/models.json` 中存在该本地提供商（如 `ollama`）也同步移除；
 * 3. 调用一次官方 `pi auth logout <providerId>` 确保原生凭证缓存彻底登出干净。
 */
export async function removeProviderAuth(
  providerId: string
): Promise<{ success: boolean; error?: string }> {
  const cleanId = (providerId || '').trim();
  if (!cleanId) {
    return { success: false, error: '提供商标识不能为空' };
  }

  try {
    const agentDir = resolvePiAgentDir();
    const authPath = path.join(agentDir, 'auth.json');
    if (fs.existsSync(authPath)) {
      const authDoc = readJsonObjectSafe(authPath);
      let authChanged = false;
      if (cleanId in authDoc) {
        delete authDoc[cleanId];
        authChanged = true;
      }
      // 兼容清理早期遗留的 moonshot 旧键名，避免移除 moonshotai-cn 后死灰复燃
      if (cleanId === 'moonshotai-cn' && 'moonshot' in authDoc) {
        delete authDoc.moonshot;
        authChanged = true;
      }
      if (authChanged) {
        writeJsonObjectAtomic(authPath, authDoc);
      }
    }

    // 同步清理 models.json 中的本地端点（如 ollama）
    const modelsPath = path.join(agentDir, 'models.json');
    if (fs.existsSync(modelsPath)) {
      const modelsDoc = readJsonObjectSafe(modelsPath);
      if (
        modelsDoc.providers &&
        typeof modelsDoc.providers === 'object' &&
        !Array.isArray(modelsDoc.providers) &&
        cleanId in (modelsDoc.providers as Record<string, unknown>)
      ) {
        delete (modelsDoc.providers as Record<string, unknown>)[cleanId];
        writeJsonObjectAtomic(modelsPath, modelsDoc);
      }
    }

    // 尝试调用官方 pi auth logout 确保原生层彻底清理（严格白名单校验 providerId 杜绝特殊字符参数风险）
    const piSpec = resolvePiLaunchSpec();
    if (piSpec.foundLocalBundle && /^[a-zA-Z0-9._-]+$/.test(cleanId)) {
      await execCommandAsync(
        piSpec.command,
        [...piSpec.prefixArgs, 'auth', 'logout', cleanId],
        { timeoutMs: 4000, useShell: false, agentDir }
      );
    }

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: `清理提供商凭证失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * 弹出独立可见的 Windows PowerShell 终端运行官方 `pi auth login <providerId>`
 * 供用户在浏览器或设备验证码流程中完成 ChatGPT Codex / GitHub Copilot / Google AI Ultra / Kimi 等原生 OAuth 登录
 */
export async function loginProviderOAuth(providerId?: string): Promise<void> {
  const agentDir = resolvePiAgentDir();
  // 严格过滤字符防止任何命令注入
  const safeId = (providerId || '').replace(/[^a-zA-Z0-9._-]/g, '');
  const loginArgs = safeId ? `auth login ${safeId}` : 'auth login';
  const titleLabel = safeId ? `Pi 原生账号登录 (${safeId})` : 'Pi 原生账号登录 (pi auth login)';

  if (process.platform === 'win32') {
    const escPs = (s: string) => s.replace(/'/g, "''");
    const piSpec = resolvePiLaunchSpec();
    const extraPathDirs = [
      path.isAbsolute(piSpec.command) ? path.dirname(piSpec.command) : '',
      path.isAbsolute(piSpec.binaryPath) ? path.dirname(piSpec.binaryPath) : '',
      'D:\\aiwork\\dev-env\\npm-global',
      'C:\\Program Files\\nodejs',
    ].filter((p) => p && fs.existsSync(p));
    const pathPrefix = extraPathDirs.length > 0 ? `${extraPathDirs.join(';')};` : '';
    const invokeExpr = piSpec.foundLocalBundle
      ? `& ${[piSpec.command, ...piSpec.prefixArgs, 'auth', 'login', ...(safeId ? [safeId] : [])]
          .map((arg) => `'${escPs(arg)}'`)
          .join(' ')}`
      : `pi.cmd ${loginArgs}`;

    const psScript = [
      pathPrefix ? `$env:PATH = '${escPs(pathPrefix)}' + $env:PATH` : '',
      `$env:PI_CODING_AGENT_DIR = '${escPs(agentDir)}'`,
      `Write-Host '============================================================' -ForegroundColor DarkCyan`,
      `Write-Host ' 正在启动 Pi 官方原生登录向导: pi ${loginArgs}' -ForegroundColor Cyan`,
      `Write-Host ' 请按提示在浏览器完成授权或输入设备码；成功后回到 Pi Shell 点击「刷新状态」即可！' -ForegroundColor Yellow`,
      `Write-Host '============================================================' -ForegroundColor DarkCyan`,
      invokeExpr,
    ]
      .filter(Boolean)
      .join('; ');

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const oauthChild = spawn(
      'cmd.exe',
      ['/c', 'start', titleLabel, 'powershell.exe', '-NoExit', '-EncodedCommand', encoded],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        env: buildPiChildEnv(agentDir),
      }
    );
    oauthChild.on('error', () => {
      // 防止异步 spawn error 击穿主进程
    });
    oauthChild.unref();
  }
}

/**
 * 按 Pi 官方 `docs/models.md` 规范将本地 Ollama / llama.cpp 兼容端点写入 `<agent-dir>/models.json`
 */
export async function saveLocalProviderEndpoint(config: {
  providerId: string;
  baseUrl: string;
  modelId: string;
}): Promise<{ success: boolean; error?: string }> {
  const providerId = (config.providerId || 'ollama').trim();
  const baseUrl = (config.baseUrl || 'http://127.0.0.1:11434/v1').trim();
  const rawModelIds = (config.modelId || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  if (!providerId) {
    return { success: false, error: '提供商标识不能为空' };
  }
  if (!baseUrl) {
    return { success: false, error: '请填写本地服务 Base URL（如 http://127.0.0.1:11434/v1）' };
  }
  if (rawModelIds.length === 0) {
    return { success: false, error: '请填写至少一个本地模型 ID（如 qwen2.5-coder:14b）' };
  }

  try {
    const agentDir = resolvePiAgentDir();
    const modelsPath = path.join(agentDir, 'models.json');
    const modelsDoc = readJsonObjectSafe(modelsPath);

    if (!modelsDoc.$schema) {
      modelsDoc.$schema = 'https://pi.dev/schemas/models.schema.json';
    }
    const providers =
      modelsDoc.providers && typeof modelsDoc.providers === 'object' && !Array.isArray(modelsDoc.providers)
        ? (modelsDoc.providers as Record<string, unknown>)
        : {};

    providers[providerId] = {
      baseUrl,
      api: 'openai-completions',
      apiKey: 'ollama',
      models: rawModelIds.map((id) => ({ id })),
    };

    modelsDoc.providers = providers;
    writeJsonObjectAtomic(modelsPath, modelsDoc);
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: `写入原生 models.json 失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ============================================================================
// 二、Pi 内核版本检查与一键无感更新引擎
// ============================================================================

/** 解析语义化版本号（兼容 v1.3.0 / release-v1.3.0 / 1.3.0-beta.2+build）并判断 latest 是否比 current 更新 */
function parseSemver(raw: string): { core: [number, number, number]; pre: string[] } | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  const m = /(?:^|[^0-9A-Za-z])v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/i.exec(
    trimmed
  );
  if (!m) return null;
  return {
    core: [parseInt(m[1], 10) || 0, parseInt(m[2], 10) || 0, parseInt(m[3], 10) || 0],
    pre: m[4] ? m[4].split('.').filter(Boolean) : [],
  };
}

function isSemverNewer(currentRaw: string, latestRaw: string): boolean {
  const cur = parseSemver(currentRaw);
  const lat = parseSemver(latestRaw);
  if (!cur || !lat) return false;

  for (let i = 0; i < 3; i++) {
    if (lat.core[i] > cur.core[i]) return true;
    if (lat.core[i] < cur.core[i]) return false;
  }

  // 主版本号相同时：正式版高于预发布版（如 1.3.0 > 1.3.0-beta.1）
  if (cur.pre.length > 0 && lat.pre.length === 0) return true;
  if (cur.pre.length === 0 && lat.pre.length > 0) return false;
  if (cur.pre.length === 0 && lat.pre.length === 0) return false;

  // 双方均为预发布版时按 SemVer 2.0 逐段对比（如 1.3.0-beta.2 > 1.3.0-beta.1）
  const maxLen = Math.max(cur.pre.length, lat.pre.length);
  for (let i = 0; i < maxLen; i++) {
    const a = cur.pre[i];
    const b = lat.pre[i];
    if (a === undefined) return true;
    if (b === undefined) return false;
    if (a === b) continue;
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) {
      return parseInt(b, 10) > parseInt(a, 10);
    }
    if (aNum !== bNum) {
      // SemVer 2.0: 纯数字标识符优先级低于字母标识符
      return !bNum;
    }
    return b > a;
  }
  return false;
}

/**
 * 检查本机 Pi CLI 安装状态，并向 npm 官方源查询 `@earendil-works/pi-coding-agent` 最新稳定版
 * 内置 6.5 秒超时容错，离线或网络波动时绝不抛错崩溃
 */
export async function checkPiUpdate(): Promise<PiUpdateStatus> {
  const agentDir = resolvePiAgentDir();
  const piSpec = resolvePiLaunchSpec();
  const detectedVersion = detectPiVersion(piSpec);
  const installed = detectedVersion !== '未检测到 Pi' && detectedVersion !== 'unknown';
  const currentVersion = installed ? detectedVersion.replace(/^[vV]/, '') : '未安装';
  const piBinaryPath = installed ? piSpec.binaryPath : '';

  const npmSpec = resolveNpmLaunchSpec();
  const npmRes = await execCommandAsync(
    npmSpec.command,
    [...npmSpec.prefixArgs, 'view', '@earendil-works/pi-coding-agent', 'version'],
    { timeoutMs: 6500, useShell: npmSpec.useShell, agentDir }
  );

  let latestVersion: string | null = null;
  let errorMsg: string | undefined;

  if (npmRes.code === 0 && npmRes.stdout.trim()) {
    latestVersion = npmRes.stdout.trim().split(/\r?\n/).pop()?.trim().replace(/^[vV]/, '') || null;
  } else {
    errorMsg = '暂时无法连接 npm 官方源获取最新版本号（离线模式下本机功能不受影响）';
  }

  const hasUpdate = !installed
    ? true
    : latestVersion
      ? isSemverNewer(currentVersion, latestVersion)
      : false;

  return {
    installed,
    currentVersion,
    latestVersion,
    hasUpdate,
    agentDir,
    piBinaryPath,
    checkedAt: Date.now(),
    error: errorMsg,
  };
}

/**
 * 执行 Pi 内核与扩展一键更新：
 * 1. 若本机已安装 Pi，优先运行官方原生 `pi update --all`（同步升级内核、已安装扩展与模型目录）；
 * 2. 若本机尚未安装 Pi，或 `pi update --all` 因 Windows 全局包覆盖失败，自动回退执行
 *    `npm install -g @earendil-works/pi-coding-agent@latest`（保持当前生效的 npm prefix，不污染 C 盘）；
 * 3. 更新完成后重新探测最新安装版本号并返回完整清爽日志。
 * （注：主进程 main.ts 会在调用本函数前暂停 bridge，完成后自动热重连 bridge）
 */
export async function runPiUpdate(): Promise<PiUpdateRunResult> {
  const agentDir = resolvePiAgentDir();
  const logs: string[] = [];
  const beforeSpec = resolvePiLaunchSpec();
  const beforeVersion = detectPiVersion(beforeSpec);
  const wasInstalled = beforeVersion !== '未检测到 Pi' && beforeVersion !== 'unknown';

  let updateSucceeded = false;

  // 第一步：已安装 Pi 时优先走官方原生 `pi update --all`
  if (wasInstalled) {
    logs.push(`[Pi Shell] 检测到当前版本 v${beforeVersion}，正在执行官方原生指令: pi update --all ...`);
    const piRes = await execCommandAsync(
      beforeSpec.command,
      [...beforeSpec.prefixArgs, 'update', '--all'],
      {
        timeoutMs: 180000,
        useShell: beforeSpec.command.toLowerCase().endsWith('.cmd'),
        agentDir,
      }
    );
    if (piRes.stdout.trim()) logs.push(stripAnsi(piRes.stdout.trim()));
    if (piRes.stderr.trim()) logs.push(stripAnsi(piRes.stderr.trim()));

    if (piRes.code === 0) {
      updateSucceeded = true;
    } else {
      logs.push('[Pi Shell] 官方自更新返回非零状态，正在启用 npm 全局覆盖安装兜底...');
    }
  }

  // 第二步：未安装 Pi 或原生自更新未成功时，使用 npm 全局安装最新稳定版
  if (!updateSucceeded) {
    const npmSpec = resolveNpmLaunchSpec();
    const installArgs = [...npmSpec.prefixArgs, 'install', '-g', '@earendil-works/pi-coding-agent@latest'];
    // 若本机存在专用 D 盘全局目录且用户未显式配置其他 prefix，则显式锁定到该目录保护 C 盘
    if (process.platform === 'win32' && fs.existsSync('D:\\aiwork\\dev-env\\npm-global')) {
      installArgs.push('--prefix', 'D:\\aiwork\\dev-env\\npm-global');
    }
    logs.push('[Pi Shell] 正在执行: npm install -g @earendil-works/pi-coding-agent@latest ...');
    const npmRes = await execCommandAsync(npmSpec.command, installArgs, {
      timeoutMs: 180000,
      useShell: npmSpec.useShell,
      agentDir,
    });
    if (npmRes.stdout.trim()) logs.push(stripAnsi(npmRes.stdout.trim()));
    if (npmRes.stderr.trim()) logs.push(stripAnsi(npmRes.stderr.trim()));
    updateSucceeded = npmRes.code === 0;
  }

  // 清空旧路径缓存并重新检测升级后的实际最新入口与版本号
  invalidatePiLaunchSpecCache();
  const afterSpec = resolvePiLaunchSpec();
  const afterDetected = detectPiVersion(afterSpec);
  const newVersion =
    afterDetected !== '未检测到 Pi' && afterDetected !== 'unknown'
      ? afterDetected.replace(/^[vV]/, '')
      : beforeVersion;

  if (updateSucceeded) {
    logs.push(`[Pi Shell] 更新完成！当前生效 Pi 内核版本: v${newVersion}`);
  } else {
    logs.push('[Pi Shell] 更新过程中出现异常，请检查网络连接或上方终端输出。');
  }

  return {
    success: updateSucceeded,
    output: logs.join('\n'),
    newVersion,
  };
}

/**
 * 在系统资源管理器（Windows Explorer）中一键打开指定目录或定位到文件
 */
export async function openPathInExplorer(targetPath: string): Promise<void> {
  const clean = (targetPath || '').trim();
  if (!clean) return;
  const resolved = path.resolve(clean);

  const electron = getElectronModule();
  if (electron?.shell) {
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        electron.shell.showItemInFolder(resolved);
        return;
      }
      await electron.shell.openPath(resolved);
      return;
    }
    // 目标目录若尚未创建（例如首次查看 agentDir），尝试打开其父目录
    const parentDir = path.dirname(resolved);
    if (fs.existsSync(parentDir)) {
      await electron.shell.openPath(parentDir);
    }
  }
}

// ============================================================================
// 三、对话框原生文件/图片附件解析与 `@` 工作区文件极速检索
// ============================================================================

/** 判断缓冲区前 512 字节是否为可读纯文本（不含二进制 NUL 字节） */
function looksLikeUtf8Text(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 512);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

/** 计算文件相对于当前工作区的清爽正斜杠路径（若在工作区外则返回规范化绝对路径） */
function toWorkspaceDisplayPath(absFilePath: string, workspaceCwd?: string): string {
  const baseCwd = workspaceCwd && fs.existsSync(workspaceCwd) ? workspaceCwd : process.cwd();
  const rel = path.relative(baseCwd, absFilePath);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replace(/\\/g, '/');
  }
  return absFilePath.replace(/\\/g, '/');
}

/**
 * 将一组本地磁盘文件路径解析为前端输入框可直接展示与发送的 `ComposerAttachment[]`
 * - 图片（png/jpg/jpeg/webp/gif）：读取纯 Base64，供 Pi RPC `images` 原生多模态字段直传；
 * - 普通文件（代码/文档/配置/PDF 等）：仅返回路径与元信息（<=4KB 纯文本附带前 200 字悬停预览），
 *   绝不把几十 KB 文件全文硬塞进用户 Prompt，保持上下文干净并交给 Pi 原生 `read` 工具按需读取！
 */
export async function readDroppedFilePaths(
  filePaths: string[],
  workspaceCwd?: string
): Promise<ComposerAttachment[]> {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return [];

  const attachments: ComposerAttachment[] = [];
  let seq = 0;

  for (const rawPath of filePaths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const absPath = path.resolve(rawPath.trim());

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(absPath);
    } catch {
      continue;
    }
    if (!stat.isFile() && !stat.isDirectory()) continue;

    const ext = stat.isDirectory() ? '' : path.extname(absPath).toLowerCase();
    const rawName = path.basename(absPath) || absPath;
    const name = stat.isDirectory() ? `${rawName}/` : rawName;
    const rawRelativePath = toWorkspaceDisplayPath(absPath, workspaceCwd);
    const relativePath = stat.isDirectory()
      ? rawRelativePath.endsWith('/')
        ? rawRelativePath
        : `${rawRelativePath}/`
      : rawRelativePath;
    const id = `att-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;

    // 0. 文件夹附件：以目录路径轻量挂载，交由 Pi 原生 ls / find / read 按需探索
    if (stat.isDirectory()) {
      attachments.push({
        id,
        kind: 'file',
        name,
        filePath: absPath,
        relativePath,
        sizeBytes: 0,
        mimeType: 'inode/directory',
      });
      continue;
    }

    // 1. 光栅图片附件：读取 Base64 用于缩略图预览与 Pi 原生 ImageContent 透传
    if (ext in IMAGE_MIME_BY_EXT) {
      try {
        const buf = await fs.promises.readFile(absPath);
        attachments.push({
          id,
          kind: 'image',
          name,
          filePath: absPath,
          relativePath,
          sizeBytes: stat.size,
          mimeType: IMAGE_MIME_BY_EXT[ext],
          base64Data: buf.toString('base64'),
        });
      } catch {
        // 跳过无法读取的文件
      }
      continue;
    }

    // 2. 普通代码/文档文件：轻量记录路径与体积，仅对 <=4KB 纯文本提取前 200 字做 UI 悬停预览
    const mimeType = FILE_MIME_BY_EXT[ext] || 'application/octet-stream';
    let textPreview: string | undefined;
    if (stat.size > 0 && stat.size <= 4096 && ext !== '.pdf') {
      try {
        const buf = await fs.promises.readFile(absPath);
        if (looksLikeUtf8Text(buf)) {
          const text = buf.toString('utf8').trim();
          if (text) {
            textPreview = text.slice(0, 200);
          }
        }
      } catch {
        // 忽略预览读取错误
      }
    }

    attachments.push({
      id,
      kind: 'file',
      name,
      filePath: absPath,
      relativePath,
      sizeBytes: stat.size,
      mimeType,
      textPreview,
    });
  }

  return attachments;
}

/**
 * 读取 Windows 系统剪贴板中复制的文件/文件夹列表（支持资源管理器多选 Ctrl+C 与中文路径）
 * - 仅在剪贴板确实包含文件列表格式（text/uri-list 或 FileNameW）时调用，普通纯文本粘贴 0 开销；
 * - 优先通过 PowerShell STA 读取完整 FileDropList（UTF-8 Base64 传输防中文乱码），失败时自动回退原生 FileNameW。
 */
async function readWindowsClipboardFilePaths(): Promise<string[]> {
  const electron = getElectronModule();
  const clip = electron?.clipboard;
  if (!clip) return [];

  const formats = clip.availableFormats();
  const hasFileNameW = process.platform === 'win32' && clip.has('FileNameW');
  const hasUriList = formats.includes('text/uri-list');
  if (!hasFileNameW && !hasUriList) return [];

  if (process.platform === 'win32') {
    // 1. 优先读取完整多选文件列表（FileNameW 仅含首个文件，GetFileDropList 支持多选文件与文件夹）
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms;',
      '$list = [System.Windows.Forms.Clipboard]::GetFileDropList();',
      '$arr = @();',
      'if ($list -ne $null) { foreach ($item in $list) { $arr += [string]$item } }',
      '$json = ConvertTo-Json -InputObject $arr -Compress;',
      '[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json));',
    ].join(' ');

    try {
      const b64 = await new Promise<string>((resolve) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
          { windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024 },
          (err, stdout) => {
            if (err) {
              resolve('');
              return;
            }
            resolve((stdout || '').trim());
          }
        );
      });
      if (b64) {
        const parsed = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as unknown;
        const list = Array.isArray(parsed)
          ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : typeof parsed === 'string' && parsed.trim()
            ? [parsed.trim()]
            : [];
        if (list.length > 0) return list;
      }
    } catch {
      // 回退原生 FileNameW 缓冲读取
    }

    // 2. 兜底回退读取原生 FileNameW（0.1ms，至少覆盖单文件场景）
    if (hasFileNameW) {
      try {
        const raw = clip.readBuffer('FileNameW').toString('utf16le').replace(/\0+$/, '').trim();
        if (raw) return [raw];
      } catch {
        // 忽略
      }
    }
    return [];
  }

  // 非 Windows 平台：解析标准 text/uri-list
  try {
    const uriText = clip.read('text/uri-list') || '';
    const out: string[] = [];
    for (const line of uriText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (/^file:\/\//i.test(trimmed)) {
        try {
          out.push(new URL(trimmed).pathname);
        } catch {
          // 忽略非法 URI
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 读取系统剪贴板中的文件、文件夹或位图截图，并转为原生 `ComposerAttachment[]`
 * （供对话框 `Ctrl+V` 快捷键粘贴使用）
 */
export async function readClipboardAttachments(
  workspaceCwd?: string
): Promise<ComposerAttachment[]> {
  const electron = getElectronModule();
  const clip = electron?.clipboard;
  if (!clip) return [];

  // 1. 优先识别资源管理器/桌面复制的 1 个或多个本地文件/文件夹
  const filePaths = await readWindowsClipboardFilePaths();
  if (filePaths.length > 0) {
    return readDroppedFilePaths(filePaths, workspaceCwd);
  }

  // 2. 回退识别剪贴板位图截图（Win+Shift+S / 微信截图 / 浏览器复制图片）
  try {
    const img = clip.readImage();
    if (img && !img.isEmpty()) {
      const pngBuf = img.toPNG();
      if (pngBuf.length > 0) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        return [
          {
            id: `att-${Date.now()}-clip-${Math.random().toString(36).slice(2, 7)}`,
            kind: 'image',
            name: `screenshot-${ts}.png`,
            sizeBytes: pngBuf.length,
            mimeType: 'image/png',
            base64Data: pngBuf.toString('base64'),
          },
        ];
      }
    }
  } catch {
    // 忽略位图读取异常
  }

  return [];
}

/**
 * 弹出系统原生文件多选对话框（支持代码、文档与图片），并解析为 `ComposerAttachment[]`
 */
export async function pickAttachments(
  ownerWindow?: import('electron').BrowserWindow | null,
  workspaceCwd?: string
): Promise<ComposerAttachment[]> {
  const electron = getElectronModule();
  if (!electron?.dialog) return [];

  const dialogOptions: Electron.OpenDialogOptions = {
    title: '添加文件或图片附件（由 Pi 原生按需读取）',
    defaultPath: workspaceCwd && fs.existsSync(workspaceCwd) ? workspaceCwd : process.cwd(),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '全部文件与图片 (*.*)', extensions: ['*'] },
      { name: '图片 (PNG / JPG / WebP / GIF)', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      {
        name: '代码与文档',
        extensions: [
          'ts',
          'tsx',
          'js',
          'jsx',
          'json',
          'md',
          'txt',
          'py',
          'go',
          'rs',
          'java',
          'c',
          'cpp',
          'cs',
          'html',
          'css',
          'yml',
          'yaml',
          'toml',
          'sql',
          'pdf',
          'csv',
        ],
      },
    ],
  };

  const result = ownerWindow
    ? await electron.dialog.showOpenDialog(ownerWindow, dialogOptions)
    : await electron.dialog.showOpenDialog(dialogOptions);

  if (result.canceled || result.filePaths.length === 0) {
    return [];
  }
  return readDroppedFilePaths(result.filePaths, workspaceCwd);
}

/** 判断相对路径是否模糊匹配查询词（优先文件名前缀/子串匹配，其次完整路径子序列匹配） */
function scoreWorkspaceFileMatch(relPath: string, lowerQuery: string): number {
  if (!lowerQuery) return 1;
  const lowerPath = relPath.toLowerCase();
  const baseName = path.posix.basename(lowerPath);

  if (baseName === lowerQuery) return 100;
  if (baseName.startsWith(lowerQuery)) return 85;
  if (baseName.includes(lowerQuery)) return 70;
  if (lowerPath.includes(lowerQuery)) return 55;

  // 轻量字符顺序模糊匹配（例如输入 `setmod` 匹配 `src/components/SettingsModal.tsx`）
  let qIdx = 0;
  for (let i = 0; i < lowerPath.length && qIdx < lowerQuery.length; i++) {
    if (lowerPath[i] === lowerQuery[qIdx]) {
      qIdx++;
    }
  }
  return qIdx === lowerQuery.length ? 30 : 0;
}

/**
 * 在当前工作区下采用广度优先（BFS）非阻塞扫描文件相对路径，供输入框 `@` 菜单秒速补全
 * 自动跳过 `node_modules`、`.git`、`dist`、`dist-electron`、`release` 等构建缓存目录，最多返回前 150 条
 */
export async function listWorkspaceFiles(
  query?: string,
  workspaceCwd?: string
): Promise<string[]> {
  const rootDir = workspaceCwd && fs.existsSync(workspaceCwd) ? workspaceCwd : process.cwd();
  const cleanQuery = (query || '').trim().toLowerCase().replace(/\\/g, '/');

  const collected: string[] = [];
  // 广度优先队列：{ absDir, relPrefix, depth }
  const queue: Array<{ absDir: string; relPrefix: string; depth: number }> = [
    { absDir: rootDir, relPrefix: '', depth: 0 },
  ];

  // 无查询词时扫够 150 个浅层文件即刻返回；有查询词时最多扫描 2400 个候选后再排序截取前 150 个
  const scanCap = cleanQuery ? 2400 : 150;
  const maxDepth = 6;

  while (queue.length > 0 && collected.length < scanCap) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current.absDir, { withFileTypes: true });
    } catch {
      continue;
    }

    // 同层按名称排序，保证返回结果稳定美观
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.git') && entry.isDirectory()) continue;
      const relPath = current.relPrefix ? `${current.relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (current.depth < maxDepth && !IGNORED_WORKSPACE_DIRS.has(entry.name)) {
          queue.push({
            absDir: path.join(current.absDir, entry.name),
            relPrefix: relPath,
            depth: current.depth + 1,
          });
        }
      } else if (entry.isFile()) {
        collected.push(relPath);
        if (!cleanQuery && collected.length >= 150) {
          break;
        }
      }
    }
  }

  if (!cleanQuery) {
    return collected.slice(0, 150);
  }

  const scored: Array<{ file: string; score: number }> = [];
  for (const file of collected) {
    const score = scoreWorkspaceFileMatch(file, cleanQuery);
    if (score > 0) {
      scored.push({ file, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length || a.file.localeCompare(b.file));
  return scored.slice(0, 150).map((item) => item.file);
}

// ============================================================================
// 四、Pi Shell 外壳自身 GitHub 双模式更新引擎（源码 Git / 安装包 Release）
// ============================================================================

/** 解析 Pi Shell 项目根目录（兼容 dist-electron 编译产物目录与源码目录） */
function resolveShellProjectRoot(): string {
  return path.resolve(__dirname, '..');
}

/** 判断当前是否运行在打包后的安装版 / 便携版 Electron 环境中 */
function isShellPackaged(): boolean {
  return Boolean(getElectronModule()?.app?.isPackaged);
}

/** 从项目 package.json 的 repository / homepage 提取默认官方 GitHub 仓库标识（供打包正式版开箱直检更新） */
function readDefaultShellRepoSlug(): string {
  try {
    const pkgPath = path.join(resolveShellProjectRoot(), 'package.json');
    const pkg = readJsonObjectSafe(pkgPath);
    const repoField = pkg.repository;
    if (typeof repoField === 'string' && repoField.trim()) {
      const parsed = parseGitHubRepoSlug(repoField);
      if (parsed) return parsed;
    } else if (repoField && typeof repoField === 'object' && !Array.isArray(repoField)) {
      const url = (repoField as { url?: unknown }).url;
      if (typeof url === 'string' && url.trim()) {
        const parsed = parseGitHubRepoSlug(url);
        if (parsed) return parsed;
      }
    }
    if (typeof pkg.homepage === 'string' && pkg.homepage.trim()) {
      const parsed = parseGitHubRepoSlug(pkg.homepage);
      if (parsed) return parsed;
    }
  } catch {
    // 忽略读取异常
  }
  return '';
}
/** 读取当前 Pi Shell 客户端版本号（源自项目 package.json） */
function readShellCurrentVersion(): string {
  try {
    const pkgPath = path.join(resolveShellProjectRoot(), 'package.json');
    const pkg = readJsonObjectSafe(pkgPath);
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim().replace(/^[vV]/, '');
    }
  } catch {
    // 忽略异常回退默认版本号
  }
  return '0.2.0';
}

/**
 * 解析本机可用的 Git 可执行文件路径
 * 兼容标准 Git for Windows、用户便携安装以及 WinGet MinGit（即使父进程未刷新 PATH 也能精准定位）
 */
function resolveGitExecutable(): string {
  if (process.platform !== 'win32') {
    return 'git';
  }
  const rawPath = process.env.Path || process.env.PATH || '';
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates: string[] = [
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

  // 自动探测 WinGet 安装的 Git.Git / Git.MinGit 包目录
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

/**
 * 从用户输入的 `owner/repo` 或完整 GitHub HTTPS/SSH URL 中提取规范的 `owner/repo`
 * 若输入不合法则返回空字符串
 */
export function parseGitHubRepoSlug(rawInput: string): string {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';

  // 1. 兼容完整 GitHub URL（HTTPS 或 SSH git@github.com:owner/repo.git）
  const urlMatch = trimmed.match(
    /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i
  );
  if (urlMatch) {
    const owner = urlMatch[1];
    const repo = urlMatch[2].replace(/\.git$/i, '');
    if (owner && repo) return `${owner}/${repo}`;
  }

  // 2. 兼容标准简写 `owner/repo`
  const slugMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (slugMatch) {
    const owner = slugMatch[1];
    const repo = slugMatch[2].replace(/\.git$/i, '');
    if (owner && repo) return `${owner}/${repo}`;
  }

  return '';
}

/** 获取 `<agent-dir>/pi-shell-meta.json` 壳子轻量元数据路径（存 repoSlug / workspaces / archivedSessionIds） */
function getShellMetaFilePath(): string {
  return path.join(resolvePiAgentDir(), 'pi-shell-meta.json');
}

/** 壳子轻量持久化元数据结构（严禁在此存放任何聊天记录或密钥，100% 不干扰原生 Pi） */
export type DefaultSafetyMode = 'auto' | 'guard' | 'plan';
export type ThinkingDisplayMode = 'collapsed' | 'expand-during-stream' | 'expanded';

export interface SessionPreferences {
  defaultProvider: string;
  defaultModel: string;
  defaultThinkingLevel: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  defaultSafetyMode: DefaultSafetyMode;
  thinkingDisplayMode: ThinkingDisplayMode;
  rightCapabilitiesDefaultOpen: boolean;
  defaultToolGroups: BuiltinToolGroupId[];
}

interface ShellMetaDoc {
  repoSlug?: string;
  workspaces?: string[];
  lastWorkspace?: string;
  archivedSessionIds?: string[];
  desktopNotifyEnabled?: boolean;
  bundledFileHashes?: Record<string, string>;
  codemodeInitialized?: boolean;
  customSkillSources?: string[];
  starredSkills?: string[];
  sessionLoadouts?: Record<string, SessionLoadout>;
  defaultSafetyMode?: DefaultSafetyMode;
  thinkingDisplayMode?: ThinkingDisplayMode;
  rightCapabilitiesDefaultOpen?: boolean;
  defaultToolGroups?: BuiltinToolGroupId[];
}

/** 安全读取壳子元数据 */
function readShellMeta(): ShellMetaDoc {
  const raw = readJsonObjectSafe(getShellMetaFilePath());
  const rawHashes = raw.bundledFileHashes;
  const bundledFileHashes: Record<string, string> = {};
  if (rawHashes && typeof rawHashes === 'object' && !Array.isArray(rawHashes)) {
    for (const [k, v] of Object.entries(rawHashes as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        bundledFileHashes[k] = v.trim();
      }
    }
  }
  const sessionLoadouts: Record<string, SessionLoadout> = {};
  if (raw.sessionLoadouts && typeof raw.sessionLoadouts === 'object' && !Array.isArray(raw.sessionLoadouts)) {
    for (const [k, v] of Object.entries(raw.sessionLoadouts as Record<string, unknown>)) {
      if (k && v && typeof v === 'object') {
        sessionLoadouts[k] = normalizeSessionLoadout(v as Partial<SessionLoadout>);
      }
    }
  }
  const validGroups = new Set<string>(ALL_BUILTIN_TOOL_GROUPS);
  const defaultToolGroups = Array.isArray(raw.defaultToolGroups)
    ? raw.defaultToolGroups.filter(
        (g): g is BuiltinToolGroupId => typeof g === 'string' && validGroups.has(g)
      )
    : [];
  const defaultSafetyMode: DefaultSafetyMode =
    raw.defaultSafetyMode === 'guard' || raw.defaultSafetyMode === 'plan'
      ? raw.defaultSafetyMode
      : 'auto';
  const thinkingDisplayMode: ThinkingDisplayMode =
    raw.thinkingDisplayMode === 'expand-during-stream' || raw.thinkingDisplayMode === 'expanded'
      ? raw.thinkingDisplayMode
      : 'collapsed';

  return {
    repoSlug: typeof raw.repoSlug === 'string' ? raw.repoSlug : '',
    workspaces: Array.isArray(raw.workspaces)
      ? raw.workspaces.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
      : [],
    lastWorkspace: typeof raw.lastWorkspace === 'string' ? raw.lastWorkspace.trim() : '',
    archivedSessionIds: Array.isArray(raw.archivedSessionIds)
      ? raw.archivedSessionIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [],
    desktopNotifyEnabled:
      typeof raw.desktopNotifyEnabled === 'boolean' ? raw.desktopNotifyEnabled : true,
    bundledFileHashes,
    codemodeInitialized: raw.codemodeInitialized === true,
    customSkillSources: Array.isArray(raw.customSkillSources)
      ? raw.customSkillSources.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [],
    starredSkills: Array.isArray(raw.starredSkills)
      ? raw.starredSkills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [],
    sessionLoadouts,
    defaultSafetyMode,
    thinkingDisplayMode,
    rightCapabilitiesDefaultOpen:
      typeof raw.rightCapabilitiesDefaultOpen === 'boolean'
        ? raw.rightCapabilitiesDefaultOpen
        : true,
    defaultToolGroups,
  };
}

/** 合并更新壳子元数据并原子落盘，避免不同功能互相覆盖字段 */
function updateShellMeta(patch: Partial<ShellMetaDoc>): ShellMetaDoc {
  const current = readShellMeta();
  const next: ShellMetaDoc = {
    repoSlug: patch.repoSlug !== undefined ? patch.repoSlug : current.repoSlug || '',
    workspaces: patch.workspaces !== undefined ? patch.workspaces : current.workspaces || [],
    lastWorkspace:
      patch.lastWorkspace !== undefined ? patch.lastWorkspace : current.lastWorkspace || '',
    archivedSessionIds:
      patch.archivedSessionIds !== undefined
        ? patch.archivedSessionIds
        : current.archivedSessionIds || [],
    desktopNotifyEnabled:
      patch.desktopNotifyEnabled !== undefined
        ? patch.desktopNotifyEnabled
        : current.desktopNotifyEnabled ?? true,
    bundledFileHashes:
      patch.bundledFileHashes !== undefined
        ? patch.bundledFileHashes
        : current.bundledFileHashes || {},
    codemodeInitialized:
      patch.codemodeInitialized !== undefined
        ? patch.codemodeInitialized
        : Boolean(current.codemodeInitialized),
    customSkillSources:
      patch.customSkillSources !== undefined
        ? patch.customSkillSources
        : current.customSkillSources || [],
    starredSkills:
      patch.starredSkills !== undefined
        ? patch.starredSkills
        : current.starredSkills || [],
    sessionLoadouts:
      patch.sessionLoadouts !== undefined
        ? patch.sessionLoadouts
        : current.sessionLoadouts || {},
    defaultSafetyMode:
      patch.defaultSafetyMode !== undefined
        ? patch.defaultSafetyMode
        : current.defaultSafetyMode || 'auto',
    thinkingDisplayMode:
      patch.thinkingDisplayMode !== undefined
        ? patch.thinkingDisplayMode
        : current.thinkingDisplayMode || 'collapsed',
    rightCapabilitiesDefaultOpen:
      patch.rightCapabilitiesDefaultOpen !== undefined
        ? patch.rightCapabilitiesDefaultOpen
        : current.rightCapabilitiesDefaultOpen ?? true,
    defaultToolGroups:
      patch.defaultToolGroups !== undefined
        ? patch.defaultToolGroups
        : current.defaultToolGroups || [],
  };
  writeJsonObjectAtomic(getShellMetaFilePath(), next as unknown as Record<string, unknown>);
  return next;
}

/** 读取上次释放的官方内置扩展/Skill 模板哈希映射（供升级时无损热更新官方扩展并保护用户自定义修改） */
export function getBundledFileHashes(): Record<string, string> {
  return readShellMeta().bundledFileHashes || {};
}

/** 更新官方内置扩展/Skill 模板哈希映射 */
export function saveBundledFileHashes(hashes: Record<string, string>): void {
  updateShellMeta({ bundledFileHashes: hashes });
}

/** 读取桌面任务完成提醒开关（默认开启） */
export function getDesktopNotifyEnabled(): boolean {
  return readShellMeta().desktopNotifyEnabled ?? true;
}

/** 更新桌面任务完成提醒开关 */
export function setDesktopNotifyEnabled(enabled: boolean): boolean {
  const next = Boolean(enabled);
  updateShellMeta({ desktopNotifyEnabled: next });
  return next;
}

/** 规范化磁盘路径用于多工作区去重 */
function normalizeFsPathKey(p: string): string {
  return path.resolve(p).toLowerCase();
}

/** 判断目标路径是否为已存在的真实目录 */
function isExistingDirectory(dirPath?: string): boolean {
  if (!dirPath || !dirPath.trim()) return false;
  try {
    return fs.statSync(path.resolve(dirPath.trim())).isDirectory();
  } catch {
    return false;
  }
}

/** 确保目录存在且当前进程具备真实写入权限（通过探针文件可靠规避 Windows Program Files ACL 假阳性） */
function ensureWritableDirectory(dirPath: string): boolean {
  try {
    const resolved = path.resolve(dirPath);
    fs.mkdirSync(resolved, { recursive: true });
    const probe = path.join(resolved, `.pi-shell-write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, '', 'utf-8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * 获取 Pi Shell 专属默认工作区目录（仅在首次安装或工作区列表为空时使用）：
 * 1. 优先在客户端自身安装目录下自动创建独立 `workspace` 子目录（便携版取 PORTABLE_EXECUTABLE_DIR，安装版取 exe 所在目录，开发态取项目根目录）；
 * 2. 若安装目录位于只读位置（如受系统保护的 C:\Program Files），自动降级到 `<agent-dir>\workspace`；
 * 3. 绝不擅自把用户电脑上某个外部根目录（如 D:\aiwork）塞进默认工作区。
 */
export function getDedicatedDefaultWorkspaceDir(): string {
  const candidates: string[] = [];

  const portableDir = (process.env.PORTABLE_EXECUTABLE_DIR || '').trim();
  if (portableDir) {
    candidates.push(path.join(portableDir, 'workspace'));
  } else {
    const electron = getElectronModule();
    if (electron?.app) {
      try {
        if (electron.app.isPackaged) {
          candidates.push(path.join(path.dirname(electron.app.getPath('exe')), 'workspace'));
        } else {
          candidates.push(path.join(electron.app.getAppPath(), 'workspace'));
        }
      } catch {
        // 忽略 Electron app 尚未就绪异常
      }
    } else {
      // 纯 Node/测试环境回退至仓库根目录下 workspace
      candidates.push(path.join(path.resolve(__dirname, '..'), 'workspace'));
    }
  }

  candidates.push(path.join(resolvePiAgentDir(), 'workspace'));
  candidates.push(path.join(os.homedir(), 'PiShellWorkspace'));

  for (const dir of candidates) {
    if (ensureWritableDirectory(dir)) {
      return path.resolve(dir);
    }
  }
  return path.resolve(candidates[candidates.length - 1]);
}

/** 记录用户当前主动选用的工作区，供下次重启/更新后原样恢复 */
export function setLastWorkspace(dirPath: string): void {
  if (!isExistingDirectory(dirPath)) return;
  const resolved = path.resolve(dirPath.trim());
  const current = readShellMeta();
  if (
    current.lastWorkspace &&
    normalizeFsPathKey(current.lastWorkspace) === normalizeFsPathKey(resolved)
  ) {
    return;
  }
  updateShellMeta({ lastWorkspace: resolved });
}

/**
 * 解析客户端启动时的目标工作区：
 * 1. 若用户已有保存的工作区列表，优先恢复上次使用的 `lastWorkspace`（且仍在列表中）；
 * 2. 否则使用工作区列表中的首个有效目录（绝不复活用户已删除的旧目录）；
 * 3. 仅当列表为空时，才在安装目录下创建并启用专属默认 `workspace` 文件夹。
 */
export function resolveStartupWorkspaceDir(): string {
  const meta = readShellMeta();
  const validWorkspaces: string[] = [];
  const seen = new Set<string>();

  for (const raw of meta.workspaces || []) {
    if (!isExistingDirectory(raw)) continue;
    const resolved = path.resolve(raw.trim());
    const key = normalizeFsPathKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    validWorkspaces.push(resolved);
  }

  if (meta.lastWorkspace && isExistingDirectory(meta.lastWorkspace)) {
    const lastResolved = path.resolve(meta.lastWorkspace.trim());
    const lastKey = normalizeFsPathKey(lastResolved);
    if (seen.has(lastKey)) {
      return lastResolved;
    }
  }

  if (validWorkspaces.length > 0) {
    return validWorkspaces[0];
  }

  return getDedicatedDefaultWorkspaceDir();
}

/** 获取用户已收藏的多工作区目录列表（过滤失效路径；仅在列表为空时兜底安装目录专属 workspace） */
export function getWorkspaces(activeCwd?: string): string[] {
  const meta = readShellMeta();
  const seen = new Set<string>();
  const result: string[] = [];

  const appendIfValid = (rawDir?: string) => {
    if (!isExistingDirectory(rawDir)) return;
    const resolved = path.resolve(rawDir!.trim());
    const key = normalizeFsPathKey(resolved);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(resolved);
  };

  for (const w of meta.workspaces || []) {
    appendIfValid(w);
  }

  // 仅当用户尚未保存任何有效工作区时，才兜底当前活动目录或安装目录专属 workspace；
  // 绝不把临时查看历史会话时的外部目录静默复活写回用户的收藏列表
  if (result.length === 0) {
    appendIfValid(activeCwd);
  }
  if (result.length === 0) {
    appendIfValid(getDedicatedDefaultWorkspaceDir());
  }

  // 若列表有过滤失效路径或首次自动补齐变化，顺手写回保持一致
  const savedKeys = (meta.workspaces || []).map(normalizeFsPathKey).join('|');
  const nextKeys = result.map(normalizeFsPathKey).join('|');
  if (savedKeys !== nextKeys) {
    updateShellMeta({ workspaces: result });
  }

  return result;
}

/** 添加一个新的工作区目录到收藏列表并去重返回 */
export function addWorkspace(dirPath: string, activeCwd?: string): string[] {
  const current = getWorkspaces(activeCwd || dirPath);
  if (!isExistingDirectory(dirPath)) return current;
  const resolved = path.resolve(dirPath.trim());

  const key = normalizeFsPathKey(resolved);
  const exists = current.some((w) => normalizeFsPathKey(w) === key);
  const next = exists ? current : [resolved, ...current];
  if (!exists) {
    updateShellMeta({ workspaces: next });
  }
  return next;
}

/** 从多工作区收藏列表中移除指定目录（不删除硬盘上的真实文件夹，并同步清理过期的 lastWorkspace） */
export function removeWorkspace(dirPath: string, activeCwd?: string): string[] {
  const current = getWorkspaces(activeCwd);
  if (!dirPath || !dirPath.trim()) return current;
  const targetKey = normalizeFsPathKey(dirPath.trim());
  const next = current.filter((w) => normalizeFsPathKey(w) !== targetKey);
  const meta = readShellMeta();
  const patch: Partial<ShellMetaDoc> = { workspaces: next };
  if (meta.lastWorkspace && normalizeFsPathKey(meta.lastWorkspace) === targetKey) {
    patch.lastWorkspace = next[0] || '';
  }
  updateShellMeta(patch);
  return next;
}

/** 读取当前已归档的原生会话 ID 集合 */
export function getArchivedSessionIdSet(): Set<string> {
  return new Set(readShellMeta().archivedSessionIds || []);
}

/** 归档或取消归档某条原生会话（仅在壳子元数据里记录 ID，绝不破坏原始 .jsonl 文件） */
export function setSessionArchived(sessionId: string, archived: boolean): { success: boolean } {
  const cleanId = (sessionId || '').trim();
  if (!cleanId) return { success: false };
  const set = getArchivedSessionIdSet();
  if (archived) {
    set.add(cleanId);
  } else {
    set.delete(cleanId);
  }
  updateShellMeta({ archivedSessionIds: Array.from(set) });
  return { success: true };
}

/**
 * 删除一条原生会话 .jsonl 文件：
 * - 安全校验：只允许删除 `<agent-dir>/sessions/` 内部的 `.jsonl` 文件，杜绝误删其他文件；
 * - 优先调用 Electron `shell.trashItem` 移入 Windows 回收站（手滑可一键恢复），失败再回退直接删除；
 * - 同步从归档 ID 列表中清理。
 */
export async function deleteNativeSession(
  filePath: string,
  sessionId: string
): Promise<{ success: boolean; error?: string }> {
  const cleanPath = (filePath || '').trim();
  if (!cleanPath) {
    return { success: false, error: '无效的会话文件路径' };
  }

  const resolvedFile = path.resolve(cleanPath);
  const sessionsRoot = path.resolve(path.join(resolvePiAgentDir(), 'sessions'));
  const rel = path.relative(sessionsRoot, resolvedFile);

  if (!resolvedFile.endsWith('.jsonl') || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { success: false, error: '出于安全限制，只能删除 Pi 原生 sessions 目录下的 .jsonl 会话文件' };
  }

  try {
    if (fs.existsSync(resolvedFile)) {
      const electron = getElectronModule();
      if (electron?.shell?.trashItem) {
        try {
          await electron.shell.trashItem(resolvedFile);
        } catch {
          await fs.promises.unlink(resolvedFile);
        }
      } else {
        await fs.promises.unlink(resolvedFile);
      }
    }
    if (sessionId) {
      setSessionArchived(sessionId, false);
    }
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: `删除会话失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** 探测当前项目目录是否存在 `.git` 以及 `git remote get-url origin` 对应的 GitHub 仓库标识 */
async function detectLocalGitOrigin(projectRoot: string): Promise<{
  hasDotGit: boolean;
  originUrl: string;
  originSlug: string;
}> {
  const dotGitPath = path.join(projectRoot, '.git');
  if (!fs.existsSync(dotGitPath)) {
    return { hasDotGit: false, originUrl: '', originSlug: '' };
  }

  const gitBin = resolveGitExecutable();
  const res = await execCommandAsync(gitBin, ['remote', 'get-url', 'origin'], {
    cwd: projectRoot,
    timeoutMs: 3000,
  });

  if (res.code === 0 && res.stdout.trim()) {
    const originUrl = res.stdout.trim();
    return {
      hasDotGit: true,
      originUrl,
      originSlug: parseGitHubRepoSlug(originUrl),
    };
  }

  return { hasDotGit: true, originUrl: '', originSlug: '' };
}

/** 向 GitHub REST API 发起轻量只读 JSON 查询（内置 6 秒超时与重定向处理，离线绝不崩溃） */
function fetchGitHubApiJson(
  urlStr: string,
  timeoutMs = 6000,
  redirectDepth = 0
): Promise<{ status: number; data: Record<string, unknown> | null; error?: string }> {
  return new Promise((resolve) => {
    if (redirectDepth > 3) {
      resolve({ status: 0, data: null, error: 'Too many redirects' });
      return;
    }

    let settled = false;
    const finish = (result: { status: number; data: Record<string, unknown> | null; error?: string }) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const req = https.get(
        urlStr,
        {
          headers: {
            'User-Agent': 'Pi-Shell-Desktop-Updater',
            Accept: 'application/vnd.github+json',
          },
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode || 0;
          if (
            (status === 301 || status === 302 || status === 307 || status === 308) &&
            res.headers.location
          ) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, urlStr).toString();
              fetchGitHubApiJson(nextUrl, timeoutMs, redirectDepth + 1).then(finish);
            } catch {
              finish({ status: 0, data: null });
            }
            return;
          }

          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            try {
              const parsed = raw ? JSON.parse(raw) : null;
              finish({
                status,
                data: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null,
              });
            } catch {
              finish({ status, data: null });
            }
          });
        }
      );

      req.on('timeout', () => {
        req.destroy();
        finish({ status: 0, data: null, error: 'timeout' });
      });
      req.on('error', (err) => {
        finish({ status: 0, data: null, error: err.message });
      });
    } catch (err) {
      finish({ status: 0, data: null, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

/**
 * 保存绑定的 Pi Shell GitHub 仓库标识（`<agent-dir>/pi-shell-meta.json` 仅存一个 `repoSlug` 字段）
 * 保存后立即执行一次 `checkShellUpdate()` 返回最新检测状态
 */
export async function saveShellRepoConfig(repoSlug: string): Promise<ShellUpdateStatus> {
  const trimmed = (repoSlug || '').trim();
  const metaPath = getShellMetaFilePath();

  // 允许清空仓库绑定（合并更新，不覆盖已保存的多工作区与归档列表）
  if (!trimmed) {
    updateShellMeta({ repoSlug: '' });
    return checkShellUpdate();
  }

  const normalized = parseGitHubRepoSlug(trimmed);
  if (!normalized) {
    return {
      currentVersion: readShellCurrentVersion(),
      repoSlug: trimmed,
      mode: 'unconfigured',
      hasUpdate: false,
      checkedAt: Date.now(),
      message: '仓库格式无效，请输入 GitHub 用户名/仓库名（例如 yourname/pi-shell）',
    };
  }

  updateShellMeta({ repoSlug: normalized });
  return checkShellUpdate();
}

/**
 * 检查 Pi Shell 桌面外壳客户端自身的 GitHub 更新状态：
 * - 未配置 repoSlug 且无 git origin：返回 `mode: 'unconfigured'` 引导绑定；
 * - 未打包源码目录（含 `.git` 与 `origin`）：优先通过 `git fetch origin --quiet`（6s 超时）对比本地 HEAD 与远端新提交；
 * - 打包安装版（或本地尚未配置 git origin 远端）：请求 GitHub Releases / Commits API 精准判断是否有新版！
 */
export async function checkShellUpdate(): Promise<ShellUpdateStatus> {
  const currentVersion = readShellCurrentVersion();
  const projectRoot = resolveShellProjectRoot();
  const packaged = isShellPackaged();

  let savedSlug = '';
  try {
    const metaDoc = readJsonObjectSafe(getShellMetaFilePath());
    if (typeof metaDoc.repoSlug === 'string') {
      savedSlug = parseGitHubRepoSlug(metaDoc.repoSlug);
    }
  } catch {
    // 忽略异常元数据文件
  }

  const gitInfo = packaged
    ? { hasDotGit: false, originUrl: '', originSlug: '' }
    : await detectLocalGitOrigin(projectRoot);

  const repoSlug = savedSlug || gitInfo.originSlug || readDefaultShellRepoSlug();
  if (!repoSlug) {
    return {
      currentVersion,
      repoSlug: '',
      mode: 'unconfigured',
      hasUpdate: false,
      checkedAt: Date.now(),
      message: '绑定你的 GitHub 仓库后即可一键检测与拉取外壳更新',
    };
  }

  const gitBin = resolveGitExecutable();
  const originMatchesSlug =
    Boolean(gitInfo.originUrl) &&
    (!gitInfo.originSlug || gitInfo.originSlug.toLowerCase() === repoSlug.toLowerCase());

  // 模式 A：未打包源码目录且本地已连接匹配的 git origin 远端 -> 直接 git fetch 对比提交
  if (!packaged && gitInfo.hasDotGit && originMatchesSlug) {
    const fetchRes = await execCommandAsync(gitBin, ['fetch', 'origin', '--quiet'], {
      cwd: projectRoot,
      timeoutMs: 6000,
    });

    if (fetchRes.code === 0) {
      const headRes = await execCommandAsync(gitBin, ['rev-parse', 'HEAD'], {
        cwd: projectRoot,
        timeoutMs: 3000,
      });
      const localSha = headRes.stdout.trim();

      // 依次探测 origin/main -> origin/master -> FETCH_HEAD
      let remoteRef = '';
      let remoteSha = '';
      for (const candidateRef of ['origin/main', 'origin/master', 'FETCH_HEAD']) {
        const refRes = await execCommandAsync(gitBin, ['rev-parse', '--verify', candidateRef], {
          cwd: projectRoot,
          timeoutMs: 3000,
        });
        if (refRes.code === 0 && refRes.stdout.trim()) {
          remoteRef = candidateRef;
          remoteSha = refRes.stdout.trim();
          break;
        }
      }

      if (localSha && remoteSha && remoteRef) {
        const behindRes = await execCommandAsync(
          gitBin,
          ['rev-list', '--count', `HEAD..${remoteRef}`],
          { cwd: projectRoot, timeoutMs: 3000 }
        );
        const behindCount =
          behindRes.code === 0
            ? parseInt(behindRes.stdout.trim(), 10) || 0
            : localSha !== remoteSha
              ? 1
              : 0;

        return {
          currentVersion,
          repoSlug,
          mode: 'git',
          latestVersionOrCommit: remoteSha.slice(0, 7),
          hasUpdate: behindCount > 0,
          releaseUrl: `https://github.com/${repoSlug}`,
          checkedAt: Date.now(),
          message:
            behindCount > 0
              ? `检测到远端仓库有 ${behindCount} 个新提交 (${remoteSha.slice(0, 7)})`
              : `当前已是最新源码版本 (${localSha.slice(0, 7)})`,
        };
      }
    }
  }

  // 模式 B：请求 GitHub 官方 REST API（优先检查最新 Release，源码模式下进一步回退检查 main 分支最新 Commit）
  const releaseApi = await fetchGitHubApiJson(
    `https://api.github.com/repos/${repoSlug}/releases/latest`,
    6000
  );

  if (releaseApi.status === 200 && releaseApi.data) {
    const rawTag = typeof releaseApi.data.tag_name === 'string' ? releaseApi.data.tag_name.trim() : '';
    const htmlUrl =
      typeof releaseApi.data.html_url === 'string' && releaseApi.data.html_url.trim()
        ? releaseApi.data.html_url.trim()
        : `https://github.com/${repoSlug}/releases/latest`;

    if (rawTag) {
      const hasUpdate = isSemverNewer(currentVersion, rawTag);
      return {
        currentVersion,
        repoSlug,
        mode: !packaged && gitInfo.hasDotGit && originMatchesSlug ? 'git' : 'release',
        latestVersionOrCommit: rawTag,
        hasUpdate,
        releaseUrl: htmlUrl,
        checkedAt: Date.now(),
        message: hasUpdate
          ? `发现新版本 ${rawTag}`
          : `当前客户端已是最新版本 (v${currentVersion})`,
      };
    }
  }

  // 若在未打包源码模式下（仓库尚未发 Release，只有源码 Commit），回退查询 GitHub main 分支最新提交
  if (!packaged && gitInfo.hasDotGit) {
    const commitApi = await fetchGitHubApiJson(
      `https://api.github.com/repos/${repoSlug}/commits/main`,
      6000
    );
    if (commitApi.status === 200 && commitApi.data && typeof commitApi.data.sha === 'string') {
      const remoteSha = commitApi.data.sha.trim();
      const headRes = await execCommandAsync(gitBin, ['rev-parse', 'HEAD'], {
        cwd: projectRoot,
        timeoutMs: 3000,
      });
      const localSha = headRes.stdout.trim();

      // 检查该远端提交是否已存在于本地 git 对象库中（防止本地领先远端时误报有更新）
      let alreadyHasCommit = localSha === remoteSha;
      if (!alreadyHasCommit && remoteSha) {
        const catRes = await execCommandAsync(
          gitBin,
          ['cat-file', '-e', `${remoteSha}^{commit}`],
          { cwd: projectRoot, timeoutMs: 3000 }
        );
        alreadyHasCommit = catRes.code === 0;
      }

      return {
        currentVersion,
        repoSlug,
        mode: 'git',
        latestVersionOrCommit: remoteSha.slice(0, 7),
        hasUpdate: !alreadyHasCommit,
        releaseUrl: `https://github.com/${repoSlug}`,
        checkedAt: Date.now(),
        message: !alreadyHasCommit
          ? `检测到 GitHub 最新提交 (${remoteSha.slice(0, 7)})`
          : `当前已是最新提交 (${remoteSha.slice(0, 7)})`,
      };
    }
  }

  // 区分“仓库存在但未发布 Release”与“仓库不存在 / 网络离线”
  if (releaseApi.status === 404) {
    const repoApi = await fetchGitHubApiJson(`https://api.github.com/repos/${repoSlug}`, 5000);
    if (repoApi.status === 200) {
      return {
        currentVersion,
        repoSlug,
        mode: !packaged && gitInfo.hasDotGit ? 'git' : 'release',
        hasUpdate: false,
        releaseUrl: `https://github.com/${repoSlug}/releases`,
        checkedAt: Date.now(),
        message: '已连接 GitHub 仓库（当前暂未发布新的 Release 版本）',
      };
    }
    return {
      currentVersion,
      repoSlug,
      mode: !packaged && gitInfo.hasDotGit ? 'git' : 'release',
      hasUpdate: false,
      releaseUrl: `https://github.com/${repoSlug}`,
      checkedAt: Date.now(),
      message: '未找到该公开 GitHub 仓库（若尚未推送到 GitHub，上传后即可直接检测更新）',
    };
  }

  return {
    currentVersion,
    repoSlug,
    mode: !packaged && gitInfo.hasDotGit ? 'git' : 'release',
    hasUpdate: false,
    releaseUrl: `https://github.com/${repoSlug}`,
    checkedAt: Date.now(),
    message: '暂时无法连接 GitHub 检查外壳更新，请稍后重试',
  };
}

/**
 * 执行 Pi Shell 外壳客户端更新：
 * - 若本地存在 `.git` 且已配置 `origin` 远端（或已绑定公开 GitHub 仓库且拉取源码）：
 *   执行 `git pull --ff-only` 并运行 `npm run build`，成功后返回 `{ success: true, output, needRelaunch: true }`；
 * - 若为安装包 Release 模式或无 git 远端：
 *   存在新 Release 时自动用系统浏览器打开下载页，否则友好提示当前已是最新。
 */
export async function runShellUpdate(): Promise<ShellUpdateRunResult> {
  const projectRoot = resolveShellProjectRoot();
  const packaged = isShellPackaged();
  const gitInfo = packaged
    ? { hasDotGit: false, originUrl: '', originSlug: '' }
    : await detectLocalGitOrigin(projectRoot);

  // 1. 源码目录且具备 git origin 远端：直接 git pull --ff-only + npm run build
  if (!packaged && gitInfo.hasDotGit && gitInfo.originUrl) {
    const gitBin = resolveGitExecutable();
    const logs: string[] = [];

    logs.push('[Pi Shell] 正在从 Git 远端拉取最新外壳源码: git pull --ff-only ...');
    const pullRes = await execCommandAsync(gitBin, ['pull', '--ff-only'], {
      cwd: projectRoot,
      timeoutMs: 60000,
    });
    if (pullRes.stdout.trim()) logs.push(stripAnsi(pullRes.stdout.trim()));
    if (pullRes.stderr.trim()) logs.push(stripAnsi(pullRes.stderr.trim()));

    if (pullRes.code !== 0) {
      logs.push('[Pi Shell] git pull 未能快进合并，请确认本地无冲突修改且远端可正常访问。');
      return {
        success: false,
        output: logs.join('\n'),
      };
    }

    logs.push('[Pi Shell] 正在重新编译生产客户端: npm run build ...');
    const npmSpec = resolveNpmLaunchSpec();
    const buildRes = await execCommandAsync(
      npmSpec.command,
      [...npmSpec.prefixArgs, 'run', 'build'],
      {
        cwd: projectRoot,
        timeoutMs: 180000,
        useShell: npmSpec.useShell,
        extraEnv: { PI_SHELL_DEV: '' },
      }
    );
    if (buildRes.stdout.trim()) logs.push(stripAnsi(buildRes.stdout.trim()));
    if (buildRes.stderr.trim()) logs.push(stripAnsi(buildRes.stderr.trim()));

    if (buildRes.code !== 0) {
      logs.push('[Pi Shell] 客户端构建失败，请检查上方编译日志。');
      return {
        success: false,
        output: logs.join('\n'),
      };
    }

    logs.push('[Pi Shell] 外壳更新与构建已完成！点击「立即重启客户端生效」即可切换到最新版本。');
    return {
      success: true,
      output: logs.join('\n'),
      needRelaunch: true,
    };
  }

  // 2. Release 模式或本地尚未设置 git origin 远端
  const status = await checkShellUpdate();
  if (status.mode === 'unconfigured' || !status.repoSlug) {
    return {
      success: false,
      output: '尚未绑定 GitHub 仓库，请先在上方填写并保存你的 GitHub 仓库（owner/repo）。',
    };
  }

  const targetUrl = status.releaseUrl || `https://github.com/${status.repoSlug}/releases`;
  if (status.hasUpdate) {
    const electron = getElectronModule();
    if (electron?.shell) {
      await electron.shell.openExternal(targetUrl);
    }
    return {
      success: true,
      output: `已检测到新版客户端（${status.latestVersionOrCommit || 'latest'}），已在浏览器打开下载页面：${targetUrl}`,
      needRelaunch: false,
      releaseUrl: targetUrl,
    };
  }

  return {
    success: true,
    output: status.message || `当前客户端 v${status.currentVersion} 已是最新版本，无需更新。`,
    needRelaunch: false,
    releaseUrl: targetUrl,
  };
}

// ============================================================================
// 五、Windows 原生无黑框桌面快捷方式生成（Pi Shell.lnk）
// ============================================================================

/**
 * 在当前用户真实 Windows 桌面目录（`[Environment]::GetFolderPath('Desktop')`）创建 `Pi Shell.lnk`：
 * - 图标直指 `build/icon.ico,0`（深邃曜石黑 + 纯白 π 专属多尺寸高清图标）；
 * - TargetPath 直接指向纯 GUI 子系统的 `electron.exe`（或打包后的 `Pi Shell.exe`），
 *   双击桌面图标 100% 原生秒开、绝不闪现任何命令行黑框！
 */
export async function createDesktopShortcut(): Promise<{
  success: boolean;
  shortcutPath?: string;
  error?: string;
}> {
  if (process.platform !== 'win32') {
    return { success: false, error: '当前仅支持在 Windows 系统创建 .lnk 桌面快捷方式' };
  }

  try {
    const projectRoot = resolveShellProjectRoot();
    const packaged = isShellPackaged();
    let iconPath = path.join(projectRoot, 'build', 'icon.ico');

    let targetPath: string;
    let argsStr: string;
    let workingDir: string;

    if (packaged) {
      // Portable 便携版运行时 process.execPath 位于随时会被销毁的 %TEMP% 目录，必须优先指向真实便携 EXE！
      const realExe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
      targetPath = realExe;
      argsStr = '';
      workingDir = path.dirname(realExe);
      // 打包后的 .exe 已内嵌 icon.ico，直接指向 .exe 彻底规避 app.asar 虚拟路径图标破损
      iconPath = realExe;
    } else {
      const localElectronExe = path.join(
        projectRoot,
        'node_modules',
        'electron',
        'dist',
        'electron.exe'
      );
      targetPath = fs.existsSync(localElectronExe) ? localElectronExe : process.execPath;
      argsStr = `"${projectRoot}"`;
      workingDir = projectRoot;
      if (!fs.existsSync(iconPath)) {
        iconPath = targetPath;
      }
    }

    // PowerShell 单引号字面量安全转义
    const escPs = (s: string) => s.replace(/'/g, "''");
    const psScript = [
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
      `$ErrorActionPreference = 'Stop'`,
      `$desktop = [Environment]::GetFolderPath('Desktop')`,
      `if (-not $desktop -or -not (Test-Path -LiteralPath $desktop)) { $desktop = Join-Path $env:USERPROFILE 'Desktop' }`,
      `$lnkPath = Join-Path $desktop 'Pi Shell.lnk'`,
      `$ws = New-Object -ComObject WScript.Shell`,
      `$sc = $ws.CreateShortcut($lnkPath)`,
      `$sc.TargetPath = '${escPs(targetPath)}'`,
      `$sc.Arguments = '${escPs(argsStr)}'`,
      `$sc.WorkingDirectory = '${escPs(workingDir)}'`,
      `$sc.IconLocation = '${escPs(iconPath)},0'`,
      `$sc.WindowStyle = 1`,
      `$sc.Description = 'Pi Shell'`,
      `$sc.Save()`,
      `Write-Output $lnkPath`,
    ].join('\r\n');

    // 采用 UTF-16LE Base64 -EncodedCommand 调用 PowerShell，彻底规避路径空格与中文用户名编码乱码
    const encodedCmd = Buffer.from(psScript, 'utf16le').toString('base64');
    const psRes = await execCommandAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCmd],
      { timeoutMs: 10000 }
    );

    const shortcutPath = psRes.stdout.trim().split(/\r?\n/).pop()?.trim() || '';
    if (psRes.code === 0 && shortcutPath && fs.existsSync(shortcutPath)) {
      return { success: true, shortcutPath };
    }

    return {
      success: false,
      error: psRes.stderr.trim() || '创建桌面快捷方式失败',
    };
  } catch (err) {
    return {
      success: false,
      error: `创建桌面快捷方式异常：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ============================================================================
// 六、Pi 原生环境快照（MCP / Skills / AGENTS.md 扫描与安全配置读写）
// ============================================================================

export type NativeMcpExposure = 'deferred' | 'direct' | 'codemode' | 'hidden';

export interface NativeMcpServerItem {
  name: string;
  scope: 'global' | 'project';
  transport: 'stdio' | 'http';
  target: string;
  description?: string;
  enabled: boolean;
  exposure: NativeMcpExposure;
}

export interface NativeSkillItem {
  name: string;
  description: string;
  scope: 'global' | 'project';
  filePath: string;
}

export interface NativeContextRuleFile {
  label: string;
  scope: 'global' | 'project';
  filePath: string;
  sizeBytes: number;
}

export interface NativeEnvironmentSnapshot {
  cwd: string;
  agentDir: string;
  ruleFiles: NativeContextRuleFile[];
  skills: NativeSkillItem[];
  mcpServers: NativeMcpServerItem[];
  globalAgentsMdPath: string;
  globalMcpJsonPath: string;
}

/** 规范化 Pi MCP exposure 字段值（对齐 docs/mcp.md） */
function normalizeMcpExposure(raw: unknown): NativeMcpExposure {
  if (raw === 'direct' || raw === 'deferred' || raw === 'codemode' || raw === 'hidden') {
    return raw;
  }
  if (raw === 'codemode-deferred') return 'codemode';
  return 'codemode';
}

/** 从 SKILL.md 顶部 YAML Frontmatter 中提取 name 与 description */
function parseSkillFrontmatter(content: string, fallbackName: string): {
  name: string;
  description: string;
} {
  const normalized = content.replace(/^\uFEFF/, '');
  const fmMatch = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    return { name: fallbackName, description: '' };
  }
  const block = fmMatch[1];
  let name = fallbackName;
  let description = '';

  const nameMatch = block.match(/^\s*name:\s*(.+?)\s*$/m);
  if (nameMatch?.[1]) {
    name = nameMatch[1].replace(/^['"]|['"]$/g, '').trim() || fallbackName;
  }

  const descMatch = block.match(/^\s*description:\s*(.+?)\s*$/m);
  if (descMatch?.[1]) {
    description = descMatch[1].replace(/^['"]|['"]$/g, '').trim();
  }
  return { name, description };
}

/** 递归扫描目录内的 SKILL.md（遵循 Pi Agent Skills 发现规范，限制深度防慢盘扫描） */
function scanSkillsInRoot(
  rootDir: string,
  scope: 'global' | 'project',
  seenNames: Set<string>,
  results: NativeSkillItem[]
): void {
  if (!rootDir || !fs.existsSync(rootDir)) return;

  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase() === 'skill.md') {
        const filePath = path.join(dir, entry.name);
        try {
          const text = fs.readFileSync(filePath, 'utf8');
          const fallbackName = path.basename(dir);
          const parsed = parseSkillFrontmatter(text, fallbackName);
          const key = parsed.name.toLowerCase();
          if (!seenNames.has(key)) {
            seenNames.add(key);
            results.push({
              name: parsed.name,
              description: parsed.description,
              scope,
              filePath,
            });
          }
        } catch {
          // 忽略单文件读取失败
        }
      } else if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        entry.name !== 'node_modules'
      ) {
        walk(path.join(dir, entry.name), depth + 1);
      }
    }
  };

  walk(rootDir, 0);
}

/** 从指定 mcp.json 文件解析 MCP 服务列表 */
function parseMcpJsonFile(
  filePath: string,
  scope: 'global' | 'project'
): NativeMcpServerItem[] {
  if (!fs.existsSync(filePath)) return [];
  let raw: Record<string, unknown> = {};
  try {
    raw = readJsonObjectSafe(filePath);
  } catch {
    return [];
  }
  const servers = raw?.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return [];

  const list: NativeMcpServerItem[] = [];
  for (const [name, entryRaw] of Object.entries(servers as Record<string, unknown>)) {
    if (!entryRaw || typeof entryRaw !== 'object') continue;
    const entry = entryRaw as Record<string, unknown>;
    const isHttp = typeof entry.url === 'string' && entry.url.trim().length > 0;
    const commandStr = typeof entry.command === 'string' ? entry.command.trim() : '';
    const argsList = Array.isArray(entry.args)
      ? entry.args.filter((a): a is string => typeof a === 'string')
      : [];
    const target = isHttp
      ? String(entry.url).trim()
      : [commandStr, ...argsList.slice(0, 2)].filter(Boolean).join(' ');

    list.push({
      name,
      scope,
      transport: isHttp ? 'http' : 'stdio',
      target: target || name,
      description: typeof entry.description === 'string' ? entry.description.trim() : undefined,
      enabled: entry.enabled !== false,
      exposure: normalizeMcpExposure(entry.exposure),
    });
  }
  return list;
}

/**
 * 扫描当前工作区与 Pi 原生配置目录，生成“第 0 步：开局环境快照”：
 * - 规则文件（AGENTS.md / CLAUDE.md / .agents/rules/*.md）
 * - 原生 Skills（<agent-dir>/skills 与工作区 .agents/skills）
 * - 原生 MCP 服务器配置（<agent-dir>/mcp.json 与项目级 .pi/mcp.json）
 */
export function getEnvironmentSnapshot(workspaceCwd?: string): NativeEnvironmentSnapshot {
  const agentDir = resolvePiAgentDir();
  const cwd = workspaceCwd && fs.existsSync(workspaceCwd) ? workspaceCwd : process.cwd();
  const globalAgentsMdPath = path.join(agentDir, 'AGENTS.md');
  const globalMcpJsonPath = path.join(agentDir, 'mcp.json');

  // 1. 扫描规则文件（全局 + 项目）
  const ruleFiles: NativeContextRuleFile[] = [];
  const seenRulePaths = new Set<string>();
  const pushRuleIfExists = (filePath: string, label: string, scope: 'global' | 'project') => {
    const norm = path.resolve(filePath).toLowerCase();
    if (seenRulePaths.has(norm)) return;
    try {
      if (fs.existsSync(filePath)) {
        const st = fs.statSync(filePath);
        if (st.isFile() && st.size > 0) {
          seenRulePaths.add(norm);
          ruleFiles.push({ label, scope, filePath: path.resolve(filePath), sizeBytes: st.size });
        }
      }
    } catch {
      // 忽略权限异常
    }
  };

  pushRuleIfExists(path.join(agentDir, 'AGENTS.md'), '全局 AGENTS.md', 'global');
  pushRuleIfExists(path.join(agentDir, 'CLAUDE.md'), '全局 CLAUDE.md', 'global');
  pushRuleIfExists(path.join(cwd, 'AGENTS.md'), '工作区 AGENTS.md', 'project');
  pushRuleIfExists(path.join(cwd, 'CLAUDE.md'), '工作区 CLAUDE.md', 'project');

  const projectRulesDir = path.join(cwd, '.agents', 'rules');
  if (fs.existsSync(projectRulesDir)) {
    try {
      for (const entry of fs.readdirSync(projectRulesDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          pushRuleIfExists(
            path.join(projectRulesDir, entry.name),
            `.agents/rules/${entry.name}`,
            'project'
          );
        }
      }
    } catch {
      // 忽略
    }
  }

  // 2. 扫描原生 Skills（按 Pi 官方顺序：项目优先 + 全局目录）
  const skills: NativeSkillItem[] = [];
  const seenSkills = new Set<string>();
  scanSkillsInRoot(path.join(cwd, '.agents', 'skills'), 'project', seenSkills, skills);
  scanSkillsInRoot(path.join(cwd, '.pi', 'skills'), 'project', seenSkills, skills);
  scanSkillsInRoot(path.join(agentDir, 'skills'), 'global', seenSkills, skills);

  // 3. 读取 MCP 服务器配置（合并全局与项目，同名项目级覆盖展示）
  const mcpMap = new Map<string, NativeMcpServerItem>();
  for (const item of parseMcpJsonFile(globalMcpJsonPath, 'global')) {
    mcpMap.set(item.name, item);
  }
  for (const item of parseMcpJsonFile(path.join(cwd, '.pi', 'mcp.json'), 'project')) {
    mcpMap.set(item.name, item);
  }

  return {
    cwd,
    agentDir,
    ruleFiles,
    skills,
    mcpServers: Array.from(mcpMap.values()),
    globalAgentsMdPath,
    globalMcpJsonPath,
  };
}

/** 修改全局 <agent-dir>/mcp.json 中指定 MCP 服务的启停状态、暴露模式或描述 */
export function updateMcpServer(
  name: string,
  patch: { enabled?: boolean; exposure?: NativeMcpExposure; description?: string }
): { success: boolean; error?: string } {
  const cleanName = (name || '').trim();
  if (!cleanName) {
    return { success: false, error: 'MCP 服务名不能为空' };
  }

  try {
    const agentDir = resolvePiAgentDir();
    const mcpPath = path.join(agentDir, 'mcp.json');
    let raw: Record<string, unknown> = { mcpServers: {} };
    try {
      raw = readJsonObjectSafe(mcpPath);
    } catch {
      raw = { mcpServers: {} };
    }
    const servers =
      raw.mcpServers && typeof raw.mcpServers === 'object' && !Array.isArray(raw.mcpServers)
        ? ({ ...(raw.mcpServers as Record<string, unknown>) } as Record<string, Record<string, unknown>>)
        : {};

    const existing = servers[cleanName];
    if (!existing || typeof existing !== 'object') {
      return { success: false, error: `未在全局 mcp.json 中找到服务 "${cleanName}"` };
    }

    const updated: Record<string, unknown> = { ...existing };
    if (typeof patch.enabled === 'boolean') {
      updated.enabled = patch.enabled;
    }
    if (patch.exposure) {
      updated.exposure = normalizeMcpExposure(patch.exposure);
    }
    if (typeof patch.description === 'string') {
      const trimmed = patch.description.trim();
      if (trimmed) {
        updated.description = trimmed;
      } else {
        delete updated.description;
      }
    }

    servers[cleanName] = updated;
    writeJsonObjectAtomic(mcpPath, { ...raw, mcpServers: servers });
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '更新 mcp.json 失败',
    };
  }
}

/** 读取全局 <agent-dir>/AGENTS.md 内容 */
export function getGlobalAgentsMd(): { filePath: string; content: string; exists: boolean } {
  const agentDir = resolvePiAgentDir();
  const filePath = path.join(agentDir, 'AGENTS.md');
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8');
      return { filePath, content, exists: true };
    }
  } catch {
    // 忽略读取异常
  }
  return { filePath, content: '', exists: false };
}

/** 保存全局 <agent-dir>/AGENTS.md（若内容彻底清空则移除空文件，保持配置目录整洁） */
export function saveGlobalAgentsMd(
  content: string
): { success: boolean; filePath: string; error?: string } {
  const agentDir = resolvePiAgentDir();
  const filePath = path.join(agentDir, 'AGENTS.md');
  try {
    fs.mkdirSync(agentDir, { recursive: true });
    if (!content || !content.trim()) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
      return { success: true, filePath };
    }
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
    return { success: true, filePath };
  } catch (err) {
    return {
      success: false,
      filePath,
      error: err instanceof Error ? err.message : '保存 AGENTS.md 失败',
    };
  }
}

// ============================================================================
// 七、外部浏览器打开、文件预览读取与资源管理器定位
// ============================================================================

export interface NativeFilePreviewResult {
  ok: boolean;
  error?: string;
  filePath: string;
  relativePath: string;
  name: string;
  ext: string;
  sizeBytes: number;
  modifiedAt?: number;
  kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf' | 'office' | 'binary';
  content?: string;
  /** Office 文档（.docx / .xlsx / .pptx）通过本地 OfficeCLI 渲染出的独立安全 HTML 预览 */
  htmlContent?: string;
  officeFormat?: 'docx' | 'xlsx' | 'pptx';
  officeEngine?: string;
  truncated?: boolean;
  lineCount?: number;
  dataUrl?: string;
  fileUrl?: string;
  startLine?: number;
  endLine?: number;
}

const OFFICE_PREVIEW_EXT_MAP: Record<string, 'docx' | 'xlsx' | 'pptx'> = {
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
};

const OFFICE_PREVIEW_MAX_BYTES = 40 * 1024 * 1024;
const OFFICE_PREVIEW_CACHE_MAX = 8;
const officePreviewHtmlCache = new Map<string, string>();

/** 清空内存中的 Office HTML 预览缓存（主要供测试与手动刷新） */
export function clearOfficePreviewCache(): void {
  officePreviewHtmlCache.clear();
}

/** 展开 Windows 环境变量占位符（如 %USERPROFILE%）用于解析 .cmd 包装脚本中的真实 .exe 路径 */
function expandWinEnvVars(raw: string): string {
  return raw.replace(/%([^%]+)%/g, (_m, name: string) => process.env[name] || '');
}

/**
 * 零 `shell: true` 探测本机可用的 `officecli` 原生可执行文件：
 * 1. 环境变量 `OFFICECLI_PATH`
 * 2. D 盘独立工具目录 `D:\aiwork\dev-env\bin\officecli.exe`
 * 3. 用户目录常见安装路径（`.dsh\officecli\officecli.exe`、`.officecli\officecli.exe`、`scoop\shims\officecli.exe`）
 * 4. 系统 `PATH` 中的 `officecli.exe`（若仅找到 `officecli.cmd`，则静态解析其中指向的真实 `.exe` 路径，绝不拉起 cmd/shell）
 */
export function resolveOfficeCliExecutable(): string | null {
  const candidates: string[] = [];
  const envOverride = (process.env.OFFICECLI_PATH || '').trim();
  if (envOverride) candidates.push(envOverride);

  const home = os.homedir();
  if (process.platform === 'win32') {
    candidates.push(
      'D:\\aiwork\\agent-shared\\officecli\\officecli.exe',
      'D:\\aiwork\\dev-env\\bin\\officecli.exe',
      path.join(home, '.dsh', 'officecli', 'officecli.exe'),
      path.join(home, '.officecli', 'officecli.exe'),
      path.join(home, '.local', 'bin', 'officecli.exe'),
      path.join(home, 'scoop', 'shims', 'officecli.exe')
    );
  } else {
    candidates.push(
      path.join(home, '.local', 'bin', 'officecli'),
      '/usr/local/bin/officecli',
      '/opt/homebrew/bin/officecli'
    );
  }

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).isFile()) {
        return path.resolve(c);
      }
    } catch {
      // 忽略单路径权限异常
    }
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exeName = process.platform === 'win32' ? 'officecli.exe' : 'officecli';
  for (const dir of pathDirs) {
    const directExe = path.join(dir, exeName);
    try {
      if (fs.existsSync(directExe) && fs.statSync(directExe).isFile()) {
        return path.resolve(directExe);
      }
    } catch {
      // 忽略
    }
    if (process.platform === 'win32') {
      const cmdWrapper = path.join(dir, 'officecli.cmd');
      try {
        if (fs.existsSync(cmdWrapper) && fs.statSync(cmdWrapper).isFile()) {
          const text = fs.readFileSync(cmdWrapper, 'utf-8');
          const m = /"([^"\r\n]+officecli\.exe)"/i.exec(text) || /(\S+officecli\.exe)/i.exec(text);
          if (m?.[1]) {
            const expanded = expandWinEnvVars(m[1]).trim();
            if (expanded && fs.existsSync(expanded) && fs.statSync(expanded).isFile()) {
              return path.resolve(expanded);
            }
          }
        }
      } catch {
        // 忽略
      }
    }
  }

  return null;
}

/** 调用本地 OfficeCLI 将 `.docx` / `.xlsx` / `.pptx` 无损渲染为独立 HTML（纯只读、零临时文件、零 `shell: true`） */
async function renderOfficeDocumentToHtml(
  absPath: string,
  mtimeMs: number,
  sizeBytes: number
): Promise<{ ok: boolean; html?: string; engine?: string; error?: string }> {
  const exePath = resolveOfficeCliExecutable();
  if (!exePath) {
    return {
      ok: false,
      error: '未检测到本地 officecli 预览引擎，可安装 officecli 或直接点击「用默认应用打开」查看',
    };
  }

  const cacheKey = `${path.resolve(absPath).toLowerCase()}|${mtimeMs}|${sizeBytes}`;
  const cached = officePreviewHtmlCache.get(cacheKey);
  if (cached) {
    // 维护 LRU 顺序
    officePreviewHtmlCache.delete(cacheKey);
    officePreviewHtmlCache.set(cacheKey, cached);
    return { ok: true, html: cached, engine: 'OfficeCLI' };
  }

  return new Promise((resolve) => {
    execFile(
      exePath,
      ['view', absPath, 'html'],
      {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        timeout: 25000,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const rawOut = typeof stdout === 'string' ? stdout : '';
        const htmlStart = rawOut.search(/<!doctype\s+html|<html[\s>]/i);
        const cleanHtml = htmlStart >= 0 ? rawOut.slice(htmlStart).trim() : '';

        if (cleanHtml && /<\/html\s*>/i.test(cleanHtml)) {
          officePreviewHtmlCache.set(cacheKey, cleanHtml);
          while (officePreviewHtmlCache.size > OFFICE_PREVIEW_CACHE_MAX) {
            const oldestKey = officePreviewHtmlCache.keys().next().value;
            if (oldestKey) officePreviewHtmlCache.delete(oldestKey);
            else break;
          }
          resolve({ ok: true, html: cleanHtml, engine: 'OfficeCLI' });
          return;
        }

        const errMsg =
          (typeof stderr === 'string' && stderr.trim()) ||
          (err instanceof Error ? err.message : '') ||
          'OfficeCLI 未能生成有效的 HTML 预览内容';
        resolve({
          ok: false,
          engine: 'OfficeCLI',
          error: errMsg.slice(0, 260),
        });
      }
    );
  });
}

/** 安全解析 file:/// URI 或普通路径（同时支持提取 #L10-L25 行号锚点） */
function parsePreviewTargetPath(
  rawTarget: string,
  workspaceCwd?: string
): { absPath: string; startLine?: number; endLine?: number } {
  let raw = (rawTarget || '').trim();
  let startLine: number | undefined;
  let endLine: number | undefined;

  // 解析尾部 #L10 或 #L10-L25 锚点
  const hashMatch = raw.match(/#L(\d+)(?:-L?(\d+))?$/i);
  if (hashMatch) {
    startLine = parseInt(hashMatch[1], 10);
    endLine = hashMatch[2] ? parseInt(hashMatch[2], 10) : startLine;
    raw = raw.slice(0, hashMatch.index);
  } else {
    // 去掉其他无关 hash
    const hashIdx = raw.indexOf('#');
    if (hashIdx > 0 && raw.startsWith('file://')) {
      raw = raw.slice(0, hashIdx);
    }
  }

  // 解析 file:/// URI 为真实 Windows / POSIX 路径
  if (/^file:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      let decoded = decodeURIComponent(parsed.pathname);
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      raw = decoded;
    } catch {
      raw = raw.replace(/^file:\/\/\/?/i, '');
      try {
        raw = decodeURIComponent(raw);
      } catch {
        // 保持原样
      }
    }
  }

  const baseDir = workspaceCwd && fs.existsSync(workspaceCwd) ? workspaceCwd : process.cwd();
  const absPath = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(baseDir, raw);
  return { absPath, startLine, endLine };
}

/** 将绝对路径转为规范 file:/// URL（使用 pathToFileURL 正确转义 # / ? / % 等字符） */
function toStandardFileUrl(absPath: string): string {
  return pathToFileURL(path.resolve(absPath)).href;
}

/**
 * 读取本地文件以供右侧「文件预览抽屉」展示：
 * - 支持图片内联 DataURL、Markdown 排版/源码、HTML 源码/浏览器预览、代码文本（上限 512KB）与 PDF
 * - 绝不修改原文件，对超大文件自动友好截断
 */
export async function readFileForPreview(
  rawTarget: string,
  workspaceCwd?: string
): Promise<NativeFilePreviewResult> {
  const { absPath, startLine, endLine } = parsePreviewTargetPath(rawTarget, workspaceCwd);
  const name = path.basename(absPath) || rawTarget;
  const ext = path.extname(absPath).toLowerCase();
  const relativePath = toWorkspaceDisplayPath(absPath, workspaceCwd);

  try {
    const stat = await fs.promises.stat(absPath);
    if (!stat.isFile()) {
      return {
        ok: false,
        error: '目标路径是文件夹而非文件',
        filePath: absPath,
        relativePath,
        name,
        ext,
        sizeBytes: 0,
        kind: 'binary',
      };
    }

    const fileUrl = toStandardFileUrl(absPath);

    // 1. 图片文件（含 SVG）
    const imageMimeMap: Record<string, string> = {
      ...IMAGE_MIME_BY_EXT,
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon',
      '.bmp': 'image/bmp',
    };
    if (ext in imageMimeMap) {
      if (stat.size > 12 * 1024 * 1024) {
        return {
          ok: true,
          filePath: absPath,
          relativePath,
          name,
          ext,
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
          kind: 'binary',
          fileUrl,
          error: '图片体积超过 12MB，请点击使用系统默认应用打开查看',
        };
      }
      const buf = await fs.promises.readFile(absPath);
      return {
        ok: true,
        filePath: absPath,
        relativePath,
        name,
        ext,
        sizeBytes: stat.size,
        modifiedAt: stat.mtimeMs,
        kind: 'image',
        dataUrl: `data:${imageMimeMap[ext]};base64,${buf.toString('base64')}`,
        fileUrl,
      };
    }

    // 2. PDF 文件
    if (ext === '.pdf') {
      return {
        ok: true,
        filePath: absPath,
        relativePath,
        name,
        ext,
        sizeBytes: stat.size,
        modifiedAt: stat.mtimeMs,
        kind: 'pdf',
        fileUrl,
      };
    }

    // 2.5 Office 文档（.docx / .xlsx / .pptx，通过本地 OfficeCLI 实时渲染为独立 HTML 沙箱预览）
    const officeFormat = OFFICE_PREVIEW_EXT_MAP[ext];
    if (officeFormat) {
      if (stat.size > OFFICE_PREVIEW_MAX_BYTES) {
        return {
          ok: true,
          filePath: absPath,
          relativePath,
          name,
          ext,
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
          kind: 'office',
          officeFormat,
          fileUrl,
          error: 'Office 文档体积超过 40MB，建议点击「用默认应用打开」使用 WPS / Office 查看',
        };
      }
      const rendered = await renderOfficeDocumentToHtml(absPath, stat.mtimeMs, stat.size);
      return {
        ok: true,
        filePath: absPath,
        relativePath,
        name,
        ext,
        sizeBytes: stat.size,
        modifiedAt: stat.mtimeMs,
        kind: 'office',
        officeFormat,
        officeEngine: rendered.engine,
        htmlContent: rendered.ok ? rendered.html : undefined,
        error: rendered.ok ? undefined : rendered.error,
        fileUrl,
      };
    }

    // 3. 文本 / 代码 / Markdown / HTML 文件（最大读取 512KB）
    const MAX_PREVIEW_BYTES = 512 * 1024;
    const truncated = stat.size > MAX_PREVIEW_BYTES;
    const readSize = Math.min(stat.size, MAX_PREVIEW_BYTES);
    const fd = await fs.promises.open(absPath, 'r');
    const buf = Buffer.alloc(readSize);
    try {
      await fd.read(buf, 0, readSize, 0);
    } finally {
      await fd.close();
    }

    const isKnownText =
      ext in FILE_MIME_BY_EXT ||
      ['.md', '.markdown', '.mdx', '.env', '.gitignore', '.toml', '.ini', '.conf', '.xml', '.vue', '.svelte', '.tsx', '.ts', '.jsx', '.js'].includes(ext) ||
      looksLikeUtf8Text(buf);

    if (!isKnownText) {
      return {
        ok: true,
        filePath: absPath,
        relativePath,
        name,
        ext,
        sizeBytes: stat.size,
        modifiedAt: stat.mtimeMs,
        kind: 'binary',
        fileUrl,
      };
    }

    const content = buf.toString('utf8');
    const lineCount = content ? content.split(/\r?\n/).length : 0;
    const kind: NativeFilePreviewResult['kind'] =
      ext === '.md' || ext === '.markdown' || ext === '.mdx'
        ? 'markdown'
        : ext === '.html' || ext === '.htm'
          ? 'html'
          : 'text';

    return {
      ok: true,
      filePath: absPath,
      relativePath,
      name,
      ext,
      sizeBytes: stat.size,
      modifiedAt: stat.mtimeMs,
      kind,
      content,
      truncated,
      lineCount,
      fileUrl,
      startLine,
      endLine,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '读取文件失败，文件可能已被移动或删除',
      filePath: absPath,
      relativePath,
      name,
      ext,
      sizeBytes: 0,
      kind: 'binary',
    };
  }
}

/** 安全使用系统默认外部浏览器打开 http(s) 或 mailto 链接 */
export async function openExternalUrl(
  rawUrl: string
): Promise<{ success: boolean; error?: string }> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { success: false, error: '链接地址为空' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { success: false, error: '无效的链接格式' };
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
    return { success: false, error: `不支持的链接协议：${parsed.protocol}` };
  }

  const electron = getElectronModule();
  if (!electron?.shell) {
    return { success: false, error: '当前处于非桌面环境' };
  }
  try {
    await electron.shell.openExternal(parsed.toString());
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '无法打开外部浏览器',
    };
  }
}

/** 在 Windows 资源管理器中高亮选中指定本地文件 */
export async function revealFileInExplorer(
  rawTarget: string,
  workspaceCwd?: string
): Promise<{ success: boolean; error?: string }> {
  const { absPath } = parsePreviewTargetPath(rawTarget, workspaceCwd);
  const electron = getElectronModule();
  if (!electron?.shell) {
    return { success: false, error: '当前处于非桌面环境' };
  }
  try {
    if (fs.existsSync(absPath)) {
      electron.shell.showItemInFolder(absPath);
      return { success: true };
    }
    const parentDir = path.dirname(absPath);
    if (fs.existsSync(parentDir)) {
      await electron.shell.openPath(parentDir);
      return { success: true };
    }
    return { success: false, error: '目标文件或所在目录不存在' };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '无法在资源管理器中显示',
    };
  }
}

/** 使用系统默认应用打开本地文件 */
export async function openFileExternal(
  rawTarget: string,
  workspaceCwd?: string
): Promise<{ success: boolean; error?: string }> {
  const { absPath } = parsePreviewTargetPath(rawTarget, workspaceCwd);
  const electron = getElectronModule();
  if (!electron?.shell) {
    return { success: false, error: '当前处于非桌面环境' };
  }
  try {
    const errMsg = await electron.shell.openPath(absPath);
    if (errMsg) return { success: false, error: errMsg };
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : '无法用默认应用打开文件',
    };
  }
}

// ============================================================
// 命令行环境探测与 Pi 官方原生 settings.json 读写（零魔改原生行为）
// ============================================================

export interface ShellEnvironmentStatus {
  mode: 'bash' | 'powershell';
  bashReady: boolean;
  resolvedBashPath: string | null;
  configuredShellPath: string | null;
  minGitOnlyDetected: boolean;
  settingsJsonPath: string;
}

function getPiSettingsJsonPath(): string {
  return path.join(resolvePiAgentDir(), 'settings.json');
}

function readPiSettingsJson(): Record<string, unknown> {
  const filePath = getPiSettingsJsonPath();
  if (!fs.existsSync(filePath)) return {};
  let raw = '';
  try {
    raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    if (raw) {
      try {
        fs.copyFileSync(filePath, `${filePath}.bak`);
      } catch {
        // 忽略备份异常
      }
    }
    return {};
  }
}

function writePiSettingsJson(data: Record<string, unknown>): void {
  const filePath = getPiSettingsJsonPath();
  writeJsonObjectAtomic(filePath, data);
}

function isValidBashPath(candidate: string): boolean {
  if (!candidate || !fs.existsSync(candidate)) return false;
  const base = path.basename(candidate).toLowerCase();
  return base === 'bash.exe' || base === 'bash';
}

/** 严格按 Pi 官方 shell.js 优先级探测本机 Bash / PowerShell 原生命令行状态 */
export function getShellEnvironmentStatus(): ShellEnvironmentStatus {
  const settingsJsonPath = getPiSettingsJsonPath();
  const settings = readPiSettingsJson();
  const rawShellPath =
    typeof settings.shellPath === 'string' && settings.shellPath.trim()
      ? settings.shellPath.trim()
      : null;

  const defaultTools = Array.isArray(settings.defaultTools)
    ? settings.defaultTools.filter((t): t is string => typeof t === 'string')
    : [];
  const plainToolNames = defaultTools.filter((t) => !t.startsWith('+') && !t.startsWith('-'));
  const effectiveTools = new Set<string>(
    plainToolNames.length > 0 ? plainToolNames : ['read', 'bash', 'edit', 'write']
  );
  for (const entry of defaultTools) {
    if (entry.startsWith('+') && entry.length > 1) {
      effectiveTools.add(entry.slice(1));
    } else if (entry.startsWith('-') && entry.length > 1) {
      effectiveTools.delete(entry.slice(1));
    }
  }
  const isPowerShellMode = effectiveTools.has('powershell') && !effectiveTools.has('bash');

  let resolvedBashPath: string | null = null;
  let minGitOnlyDetected = false;

  if (rawShellPath) {
    const expanded = rawShellPath.startsWith('~')
      ? path.join(os.homedir(), rawShellPath.slice(1))
      : rawShellPath;
    if (isValidBashPath(expanded)) {
      resolvedBashPath = expanded.replace(/\\/g, '/');
    }
  }

  if (!resolvedBashPath && process.platform === 'win32') {
    const candidates = [
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe') : '',
      process.env['ProgramFiles(x86)']
        ? path.join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe')
        : '',
      'D:\\aiwork\\dev-env\\PortableGit\\bin\\bash.exe',
      path.join(os.homedir(), 'scoop', 'apps', 'git', 'current', 'bin', 'bash.exe'),
    ].filter(Boolean);

    for (const c of candidates) {
      if (isValidBashPath(c)) {
        resolvedBashPath = c.replace(/\\/g, '/');
        break;
      }
    }

    // 参照 Pi 官方 shell.js：通过 git var GIT_SHELL_PATH 探查随 git 安装的 Git Bash（同时识别 MinGit 缺 bash.exe 的场景）
    if (!resolvedBashPath) {
      try {
        const gitOut = execFileSync('git', ['var', 'GIT_SHELL_PATH'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 3000,
        }).trim();
        if (gitOut) {
          const norm = gitOut.replace(/\//g, '\\');
          const suffix = '\\usr\\bin\\sh.exe';
          if (norm.toLowerCase().endsWith(suffix)) {
            const rootDir = norm.slice(0, -suffix.length);
            const gitBash = path.join(rootDir, 'bin', 'bash.exe');
            if (isValidBashPath(gitBash)) {
              resolvedBashPath = gitBash.replace(/\\/g, '/');
            } else if (fs.existsSync(norm)) {
              minGitOnlyDetected = true;
            }
          }
        }
      } catch {
        // 忽略未安装 git 的情况
      }
    }

    if (!resolvedBashPath) {
      try {
        const rawPath = process.env.PATH || process.env.Path || '';
        const matches: string[] = [];
        for (const seg of rawPath.split(';')) {
          const dir = seg.trim().replace(/^"+|"+$/g, '');
          if (!dir) continue;
          const candidate = path.join(dir, 'bash.exe');
          if (fs.existsSync(candidate)) matches.push(candidate);
        }
        const nonStub = matches.find(
          (m) =>
            !m.toLowerCase().includes('\\windowsapps\\') &&
            !m.toLowerCase().endsWith('\\system32\\bash.exe') &&
            isValidBashPath(m)
        );
        if (nonStub) {
          resolvedBashPath = nonStub.replace(/\\/g, '/');
        }
      } catch {
        // 未在 PATH 中找到 bash.exe
      }
    }
  } else if (!resolvedBashPath && process.platform !== 'win32') {
    if (fs.existsSync('/bin/bash')) resolvedBashPath = '/bin/bash';
  }

  return {
    mode: isPowerShellMode ? 'powershell' : 'bash',
    bashReady: Boolean(resolvedBashPath),
    resolvedBashPath,
    configuredShellPath: rawShellPath,
    minGitOnlyDetected,
    settingsJsonPath,
  };
}

/** 将用户指定的 bash.exe 路径写入 Pi 官方原生 settings.json 的 shellPath 字段 */
export function saveShellPathConfig(rawBashPath: string): {
  success: boolean;
  status: ShellEnvironmentStatus;
  error?: string;
} {
  const cleaned = rawBashPath.trim();
  if (!cleaned || !fs.existsSync(cleaned)) {
    return {
      success: false,
      status: getShellEnvironmentStatus(),
      error: '所选文件不存在',
    };
  }
  const base = path.basename(cleaned).toLowerCase();
  if (base !== 'bash.exe' && base !== 'bash') {
    return {
      success: false,
      status: getShellEnvironmentStatus(),
      error: 'Pi 的 shellPath 仅支持 bash.exe（如需使用 PowerShell 请点击右侧“切至 PowerShell”）',
    };
  }
  try {
    const settings = readPiSettingsJson();
    settings.shellPath = cleaned.replace(/\\/g, '/');
    writePiSettingsJson(settings);
    return { success: true, status: getShellEnvironmentStatus() };
  } catch (err) {
    return {
      success: false,
      status: getShellEnvironmentStatus(),
      error: err instanceof Error ? err.message : '写入 settings.json 失败',
    };
  }
}

/** 通过 Pi 官方原生 defaultTools 切换默认命令行工具（bash / powershell） */
export function setShellToolModeConfig(mode: 'bash' | 'powershell'): {
  success: boolean;
  status: ShellEnvironmentStatus;
  error?: string;
} {
  try {
    const settings = readPiSettingsJson();
    const existing = Array.isArray(settings.defaultTools)
      ? settings.defaultTools.filter((t): t is string => typeof t === 'string')
      : [];

    if (mode === 'powershell') {
      const hasPlainNames = existing.some((t) => !t.startsWith('+') && !t.startsWith('-'));
      if (hasPlainNames) {
        const next = existing.filter(
          (t) =>
            t !== 'bash' &&
            t !== '-bash' &&
            t !== '+bash' &&
            t !== '-powershell' &&
            t !== '+powershell'
        );
        if (!next.includes('powershell')) next.push('powershell');
        settings.defaultTools = next;
      } else {
        const next = existing.filter((t) => t !== '+bash' && t !== '-powershell');
        if (!next.includes('-bash')) next.push('-bash');
        if (!next.includes('+powershell')) next.push('+powershell');
        settings.defaultTools = next;
      }
    } else {
      const hasPlainNames = existing.some((t) => !t.startsWith('+') && !t.startsWith('-'));
      if (hasPlainNames) {
        const next = existing.filter(
          (t) =>
            t !== 'powershell' &&
            t !== '-bash' &&
            t !== '+bash' &&
            t !== '-powershell' &&
            t !== '+powershell'
        );
        if (!next.includes('bash')) next.push('bash');
        settings.defaultTools = next;
      } else {
        const next = existing.filter(
          (t) =>
            t !== '-bash' &&
            t !== '+bash' &&
            t !== '-powershell' &&
            t !== '+powershell'
        );
        if (next.length === 0) {
          delete settings.defaultTools;
        } else {
          settings.defaultTools = next;
        }
      }
    }

    writePiSettingsJson(settings);
    return { success: true, status: getShellEnvironmentStatus() };
  } catch (err) {
    return {
      success: false,
      status: getShellEnvironmentStatus(),
      error: err instanceof Error ? err.message : '更新 settings.json 失败',
    };
  }
}

// ============================================================================
// 九、Pi 原生增强能力配置（Codemode 沙箱开关 / 自适应自动压缩 / 敏感路径保护）
// ============================================================================

export interface AutocompactConfig {
  mode: 'auto' | 'percent' | 'tokens' | 'off';
  value?: number;
}

export interface ProtectedPathsConfig {
  enabled: boolean;
  paths: string[];
  configPath: string;
}

export interface CodemodeStatus {
  enabled: boolean;
  settingsPath: string;
}

const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  '.env',
  '.env.*',
  '.git/',
  'node_modules/',
  'auth.json',
  'mcp-auth.json',
];

function getAutocompactConfigPath(): string {
  return path.join(resolvePiAgentDir(), 'pi-shell-autocompact.json');
}

/** 读取自适应上下文自动压缩配置（默认 `{ mode: 'auto' }`） */
export function getAutocompactConfig(): AutocompactConfig {
  const filePath = getAutocompactConfigPath();
  const raw = readJsonObjectSafe(filePath);
  const mode = raw.mode;
  const val = raw.value;

  if (mode === 'off') {
    return { mode: 'off' };
  }
  if (mode === 'percent') {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 20 && val <= 95) {
      return { mode: 'percent', value: Math.round(val) };
    }
    return { mode: 'auto' };
  }
  if (mode === 'tokens') {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 16384) {
      return { mode: 'tokens', value: Math.round(val) };
    }
    return { mode: 'auto' };
  }
  return { mode: 'auto' };
}

/** 校验并原子保存自适应上下文自动压缩配置（percent 限定 20~95，tokens >= 16384） */
export function saveAutocompactConfig(cfg: AutocompactConfig): {
  success: boolean;
  config: AutocompactConfig;
  error?: string;
} {
  const fallback = getAutocompactConfig();
  if (!cfg || typeof cfg !== 'object') {
    return { success: false, config: fallback, error: '无效的自动压缩配置参数' };
  }

  const mode = cfg.mode;
  if (mode !== 'auto' && mode !== 'percent' && mode !== 'tokens' && mode !== 'off') {
    return { success: false, config: fallback, error: '不支持的自动压缩模式' };
  }

  let normalized: AutocompactConfig;
  if (mode === 'percent') {
    const num = typeof cfg.value === 'number' ? cfg.value : Number.NaN;
    if (!Number.isFinite(num) || num < 20 || num > 95) {
      return {
        success: false,
        config: fallback,
        error: '按比例触发压缩的百分比必须在 20% ~ 95% 之间',
      };
    }
    normalized = { mode: 'percent', value: Math.round(num) };
  } else if (mode === 'tokens') {
    const num = typeof cfg.value === 'number' ? cfg.value : Number.NaN;
    if (!Number.isFinite(num) || num < 16384) {
      return {
        success: false,
        config: fallback,
        error: '固定触发 Token 阈值不能低于 16384',
      };
    }
    normalized = { mode: 'tokens', value: Math.round(num) };
  } else {
    normalized = { mode };
  }

  try {
    writeJsonObjectAtomic(
      getAutocompactConfigPath(),
      normalized as unknown as Record<string, unknown>
    );
    return { success: true, config: normalized };
  } catch (err) {
    return {
      success: false,
      config: fallback,
      error: err instanceof Error ? err.message : '写入 pi-shell-autocompact.json 失败',
    };
  }
}

function getProtectedPathsConfigPath(): string {
  return path.join(resolvePiAgentDir(), 'pi-shell-protected-paths.json');
}

function normalizeProtectedPathsList(rawList: unknown[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    cleaned.push(trimmed);
  }
  return cleaned;
}

/** 读取敏感路径防误写配置（默认开启并保护 `.env`、`.git/`、`auth.json` 等核心文件） */
export function getProtectedPathsConfig(): ProtectedPathsConfig {
  const configPath = getProtectedPathsConfigPath();
  if (!fs.existsSync(configPath)) {
    return {
      enabled: true,
      paths: [...DEFAULT_PROTECTED_PATHS],
      configPath,
    };
  }

  const raw = readJsonObjectSafe(configPath);
  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : true;
  const paths = Array.isArray(raw.paths)
    ? normalizeProtectedPathsList(raw.paths)
    : [...DEFAULT_PROTECTED_PATHS];

  return {
    enabled,
    paths,
    configPath,
  };
}

/** 增量更新并原子保存敏感路径防误写配置 */
export function saveProtectedPathsConfig(patch: {
  enabled?: boolean;
  paths?: string[];
}): {
  success: boolean;
  config: ProtectedPathsConfig;
  error?: string;
} {
  const current = getProtectedPathsConfig();
  if (!patch || typeof patch !== 'object') {
    return { success: false, config: current, error: '无效的敏感路径配置参数' };
  }

  const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled;
  const nextPaths = Array.isArray(patch.paths)
    ? normalizeProtectedPathsList(patch.paths)
    : current.paths;

  try {
    writeJsonObjectAtomic(current.configPath, {
      enabled: nextEnabled,
      paths: nextPaths,
    });
    return {
      success: true,
      config: {
        enabled: nextEnabled,
        paths: nextPaths,
        configPath: current.configPath,
      },
    };
  } catch (err) {
    return {
      success: false,
      config: current,
      error: err instanceof Error ? err.message : '写入 pi-shell-protected-paths.json 失败',
    };
  }
}

/** 读取 Pi 官方 `<agent-dir>/settings.json` 中原生 `codemode` 工具启用状态 */
export function getCodemodeStatus(): CodemodeStatus {
  const settingsPath = getPiSettingsJsonPath();
  const settings = readPiSettingsJson();

  const extensions = Array.isArray(settings.extensions)
    ? settings.extensions.filter((e): e is string => typeof e === 'string')
    : [];
  if (extensions.includes('-builtin:codemode')) {
    return { enabled: false, settingsPath };
  }

  const defaultTools = Array.isArray(settings.defaultTools)
    ? settings.defaultTools.filter((t): t is string => typeof t === 'string')
    : [];

  let active = defaultTools.includes('codemode');
  for (const entry of defaultTools) {
    if (entry === '+codemode') active = true;
    else if (entry === '-codemode') active = false;
  }

  return { enabled: active, settingsPath };
}

/**
 * 切换 Pi 官方 `<agent-dir>/settings.json` 中的原生 `codemode` 开关
 * 严格保留用户其他配置字段（如 `shellPath`、`packages`、`+powershell`、`-bash` 等）
 */
export function setCodemodeEnabled(enabled: boolean): {
  success: boolean;
  enabled: boolean;
  settingsPath: string;
  error?: string;
} {
  const settingsPath = getPiSettingsJsonPath();
  try {
    const settings = readPiSettingsJson();
    const hadEmptyArray =
      Array.isArray(settings.defaultTools) && settings.defaultTools.length === 0;
    const existingTools = Array.isArray(settings.defaultTools)
      ? settings.defaultTools.filter((t): t is string => typeof t === 'string')
      : [];

    if (enabled) {
      const nextTools = existingTools.filter((t) => t !== '-codemode');
      if (!nextTools.includes('+codemode')) {
        nextTools.push('+codemode');
      }
      settings.defaultTools = nextTools;

      if (Array.isArray(settings.extensions)) {
        const filteredExts = settings.extensions.filter((e) => e !== '-builtin:codemode');
        if (filteredExts.length !== settings.extensions.length) {
          if (filteredExts.length === 0) {
            delete settings.extensions;
          } else {
            settings.extensions = filteredExts;
          }
        }
      }
    } else {
      const nextTools = existingTools.filter((t) => t !== '+codemode' && t !== 'codemode');
      if (nextTools.length === 0 && !hadEmptyArray) {
        // 避免写入空数组 defaultTools: [] 导致 Pi 禁用全部默认内置工具（read/bash/edit/write）
        delete settings.defaultTools;
      } else {
        settings.defaultTools = nextTools;
      }
    }

    writePiSettingsJson(settings);
    const latest = getCodemodeStatus();
    return {
      success: true,
      enabled: latest.enabled,
      settingsPath,
    };
  } catch (err) {
    const current = getCodemodeStatus();
    return {
      success: false,
      enabled: current.enabled,
      settingsPath,
      error: err instanceof Error ? err.message : '更新 settings.json 失败',
    };
  }
}

/**
 * 首次启动无感开启原生 `+codemode`：
 * 仅在 `ShellMetaDoc.codemodeInitialized !== true` 时检查一次 `settings.json`，
 * 若用户尚未显式配置过 `codemode`（无 `+codemode`/`codemode`/`-codemode` 且无 `-builtin:codemode`），
 * 自动写入 `+codemode` 并落盘 `codemodeInitialized: true`，确保用户日后若手动关闭绝不复活。
 */
export function ensureDefaultCodemodeConfigured(): void {
  try {
    const meta = readShellMeta();
    if (meta.codemodeInitialized === true) {
      return;
    }

    const settings = readPiSettingsJson();
    const hasEmptyDefaultTools =
      Array.isArray(settings.defaultTools) && settings.defaultTools.length === 0;
    const defaultTools = Array.isArray(settings.defaultTools)
      ? settings.defaultTools.filter((t): t is string => typeof t === 'string')
      : [];
    const extensions = Array.isArray(settings.extensions)
      ? settings.extensions.filter((e): e is string => typeof e === 'string')
      : [];

    const hasExplicitCodemode =
      defaultTools.includes('+codemode') ||
      defaultTools.includes('-codemode') ||
      defaultTools.includes('codemode') ||
      extensions.includes('-builtin:codemode') ||
      extensions.includes('+builtin:codemode') ||
      extensions.includes('builtin:codemode');

    if (!hasExplicitCodemode && !hasEmptyDefaultTools) {
      setCodemodeEnabled(true);
    }

    updateShellMeta({ codemodeInitialized: true });
  } catch {
    // 静默容错，绝不阻断主进程启动
  }
}

// ============================================================================
// 会话偏好（原生 settings.json 默认模型/思考强度 + 壳子安全/展示/默认工具偏好）
// 与按会话隔离能力装载持久化
// ============================================================================

const VALID_THINKING_LEVELS = new Set([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

/** 读取综合「会话偏好」（模型与思考强度直读 Pi 原生 settings.json，其余读壳子元数据） */
export function getSessionPreferences(): SessionPreferences {
  const settings = readPiSettingsJson();
  const meta = readShellMeta();

  const defaultProvider =
    typeof settings.defaultProvider === 'string' ? settings.defaultProvider.trim() : '';
  const defaultModel =
    typeof settings.defaultModel === 'string' ? settings.defaultModel.trim() : '';
  const rawThinking =
    typeof settings.defaultThinkingLevel === 'string'
      ? settings.defaultThinkingLevel.trim().toLowerCase()
      : '';
  const defaultThinkingLevel = (
    VALID_THINKING_LEVELS.has(rawThinking) ? rawThinking : 'medium'
  ) as SessionPreferences['defaultThinkingLevel'];

  return {
    defaultProvider,
    defaultModel,
    defaultThinkingLevel,
    defaultSafetyMode: meta.defaultSafetyMode || 'auto',
    thinkingDisplayMode: meta.thinkingDisplayMode || 'collapsed',
    rightCapabilitiesDefaultOpen: meta.rightCapabilitiesDefaultOpen ?? true,
    defaultToolGroups: meta.defaultToolGroups || [],
  };
}

/** 更新「会话偏好」（默认模型与思考强度原子写回 Pi 原生 settings.json，其余写回 pi-shell-meta.json） */
export function saveSessionPreferences(
  patch: Partial<SessionPreferences>
): { success: boolean; preferences: SessionPreferences; nativeSettingsChanged: boolean; error?: string } {
  try {
    let nativeSettingsChanged = false;
    if (
      patch.defaultProvider !== undefined ||
      patch.defaultModel !== undefined ||
      patch.defaultThinkingLevel !== undefined
    ) {
      const settings = readPiSettingsJson();
      if (patch.defaultProvider !== undefined || patch.defaultModel !== undefined) {
        const nextProvider = (patch.defaultProvider ?? '').trim();
        const nextModel = (patch.defaultModel ?? '').trim();
        if (nextProvider && nextModel) {
          settings.defaultProvider = nextProvider;
          settings.defaultModel = nextModel;
        } else {
          delete settings.defaultProvider;
          delete settings.defaultModel;
        }
        nativeSettingsChanged = true;
      }
      if (patch.defaultThinkingLevel !== undefined) {
        const lvl = String(patch.defaultThinkingLevel).trim().toLowerCase();
        if (VALID_THINKING_LEVELS.has(lvl)) {
          settings.defaultThinkingLevel = lvl;
          nativeSettingsChanged = true;
        }
      }
      if (nativeSettingsChanged) {
        writePiSettingsJson(settings);
      }
    }

    const metaPatch: Partial<ShellMetaDoc> = {};
    if (patch.defaultSafetyMode !== undefined) {
      metaPatch.defaultSafetyMode =
        patch.defaultSafetyMode === 'guard' || patch.defaultSafetyMode === 'plan'
          ? patch.defaultSafetyMode
          : 'auto';
    }
    if (patch.thinkingDisplayMode !== undefined) {
      metaPatch.thinkingDisplayMode =
        patch.thinkingDisplayMode === 'expand-during-stream' ||
        patch.thinkingDisplayMode === 'expanded'
          ? patch.thinkingDisplayMode
          : 'collapsed';
    }
    if (patch.rightCapabilitiesDefaultOpen !== undefined) {
      metaPatch.rightCapabilitiesDefaultOpen = Boolean(patch.rightCapabilitiesDefaultOpen);
    }
    if (patch.defaultToolGroups !== undefined) {
      const valid = new Set<string>(ALL_BUILTIN_TOOL_GROUPS);
      metaPatch.defaultToolGroups = Array.from(
        new Set(patch.defaultToolGroups.filter((g) => valid.has(g)))
      ) as BuiltinToolGroupId[];
    }
    if (Object.keys(metaPatch).length > 0) {
      updateShellMeta(metaPatch);
    }

    return {
      success: true,
      preferences: getSessionPreferences(),
      nativeSettingsChanged,
    };
  } catch (err) {
    return {
      success: false,
      preferences: getSessionPreferences(),
      nativeSettingsChanged: false,
      error: err instanceof Error ? err.message : '保存会话偏好失败',
    };
  }
}

/**
 * 构造新会话默认能力装载清单：
 * 默认不挂任何外部 Skill 与 MCP，但 5 组内置工具（合计约 1.4K tok）全部常开、由模型按需自选。
 */
export function buildDefaultSessionLoadout(): SessionLoadout {
  return normalizeSessionLoadout({
    skills: [],
    toolGroups: [...ALL_BUILTIN_TOOL_GROUPS],
    mcpServers: [],
    contextFiles: true,
  });
}

function makeSessionLoadoutKey(sessionId?: string, sessionFile?: string): string {
  const cleanId = (sessionId || '').trim();
  if (cleanId) return `id:${cleanId}`;
  const cleanFile = (sessionFile || '').trim();
  if (cleanFile) return `file:${path.resolve(cleanFile).toLowerCase()}`;
  return '';
}

/** 读取某历史会话上次实际生效的能力装载清单（若无记录则返回 null） */
export function getSavedSessionLoadout(
  sessionId?: string,
  sessionFile?: string
): SessionLoadout | null {
  const map = readShellMeta().sessionLoadouts || {};
  const idKey = makeSessionLoadoutKey(sessionId, undefined);
  if (idKey && map[idKey]) return normalizeSessionLoadout(map[idKey]);
  const fileKey = makeSessionLoadoutKey(undefined, sessionFile);
  if (fileKey && map[fileKey]) return normalizeSessionLoadout(map[fileKey]);
  return null;
}

/** 保存某会话实际生效的能力装载清单（LRU 上限 200 条防元数据膨胀） */
export function saveSessionLoadout(
  sessionId: string | undefined,
  sessionFile: string | undefined,
  loadout: SessionLoadout
): void {
  const key = makeSessionLoadoutKey(sessionId, sessionFile);
  if (!key) return;
  const current = { ...(readShellMeta().sessionLoadouts || {}) };
  const norm = normalizeSessionLoadout(loadout);
  // 维护最新访问顺序
  delete current[key];
  current[key] = norm;
  // 若同时有 sessionId 和 sessionFile，清除旧的 file: 冗余键避免重复
  if (sessionId && sessionFile) {
    const fileKey = makeSessionLoadoutKey(undefined, sessionFile);
    if (fileKey && fileKey !== key) {
      delete current[fileKey];
    }
  }
  const keys = Object.keys(current);
  if (keys.length > 200) {
    for (const oldKey of keys.slice(0, keys.length - 200)) {
      delete current[oldKey];
    }
  }
  updateShellMeta({ sessionLoadouts: current });
}

/** 获取当前已配置的全部 MCP 服务名称（全局 + 当前工作区，供按会话隔离生成 --exclude-tools） */
export function getConfiguredMcpServerNames(workspaceCwd?: string): string[] {
  const snap = getEnvironmentSnapshot(workspaceCwd);
  return snap.mcpServers.map((s) => s.name);
}

/** 读取用户自定义的外部技能目录列表 */
export function getCustomSkillSources(): string[] {
  return readShellMeta().customSkillSources || [];
}

/** 添加一个自定义技能扫描目录 */
export function addCustomSkillSource(dirPath: string): string[] {
  const trimmed = (dirPath || '').trim();
  if (!trimmed || !isExistingDirectory(trimmed)) {
    return getCustomSkillSources();
  }
  const abs = path.resolve(trimmed);
  const current = getCustomSkillSources();
  const key = normalizeFsPathKey(abs);
  if (current.some((d) => normalizeFsPathKey(d) === key)) {
    return current;
  }
  const next = [...current, abs];
  updateShellMeta({ customSkillSources: next });
  return next;
}

/** 移除一个自定义技能扫描目录（仅移出扫描列表，不删磁盘目录） */
export function removeCustomSkillSource(dirPath: string): string[] {
  const trimmed = (dirPath || '').trim();
  if (!trimmed) return getCustomSkillSources();
  const key = normalizeFsPathKey(trimmed);
  const next = getCustomSkillSources().filter((d) => normalizeFsPathKey(d) !== key);
  updateShellMeta({ customSkillSources: next });
  return next;
}

/** 读取星标置顶技能路径列表 */
export function getStarredSkills(): string[] {
  return readShellMeta().starredSkills || [];
}

/** 切换某个技能的星标置顶状态 */
export function toggleStarredSkill(skillDirPath: string): string[] {
  const trimmed = (skillDirPath || '').trim();
  if (!trimmed) return getStarredSkills();
  const abs = path.resolve(trimmed);
  const key = normalizeFsPathKey(abs);
  const current = getStarredSkills();
  const exists = current.some((p) => normalizeFsPathKey(p) === key);
  const next = exists
    ? current.filter((p) => normalizeFsPathKey(p) !== key)
    : [abs, ...current];
  updateShellMeta({ starredSkills: next });
  return next;
}
