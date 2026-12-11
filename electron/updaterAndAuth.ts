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
import { execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  buildPiChildEnv,
  detectPiVersion,
  resolveNpmLaunchSpec,
  resolvePiAgentDir,
  resolvePiLaunchSpec,
} from './piRpcBridge';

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

/** 安全读取 JSON 对象文件（不存在或为空时返回 `{}`） */
function readJsonObjectSafe(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

/** 以 UTF-8 标准缩进原子写入 JSON 对象文件 */
function writeJsonObjectAtomic(filePath: string, data: Record<string, unknown>): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const content = JSON.stringify(data, null, 2) + '\n';
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
}

/** 异步运行外部命令并捕获 stdout / stderr（自带超时保护） */
function execCommandAsync(
  command: string,
  args: string[],
  options: { timeoutMs?: number; useShell?: boolean; agentDir?: string } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  const { timeoutMs = 8000, useShell = false, agentDir } = options;
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: useShell,
        env: buildPiChildEnv(agentDir),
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
        if (hasModels || hasApiKey || providerId === 'ollama') {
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
      if (cleanId in authDoc) {
        delete authDoc[cleanId];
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

    // 尝试调用官方 pi auth logout 确保原生层彻底清理（若本就无残留则静默忽略非零退出码）
    const piSpec = resolvePiLaunchSpec();
    if (piSpec.foundLocalBundle) {
      await execCommandAsync(
        piSpec.command,
        [...piSpec.prefixArgs, 'auth', 'logout', cleanId],
        { timeoutMs: 4000, useShell: piSpec.command.toLowerCase().endsWith('.cmd'), agentDir }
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
    const escapedAgentDir = agentDir.replace(/'/g, "''");
    const psScript = [
      `$env:PATH = 'D:\\aiwork\\dev-env\\npm-global;C:\\Program Files\\nodejs;' + $env:PATH`,
      `$env:PI_CODING_AGENT_DIR = '${escapedAgentDir}'`,
      `Write-Host '============================================================' -ForegroundColor DarkCyan`,
      `Write-Host ' 正在启动 Pi 官方原生登录向导: pi ${loginArgs}' -ForegroundColor Cyan`,
      `Write-Host ' 请按提示在浏览器完成授权或输入设备码；成功后回到 Pi Shell 点击「刷新状态」即可！' -ForegroundColor Yellow`,
      `Write-Host '============================================================' -ForegroundColor DarkCyan`,
      `pi.cmd ${loginArgs}`,
    ].join('; ');

    spawn('cmd.exe', ['/c', 'start', titleLabel, 'powershell.exe', '-NoExit', '-Command', psScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: buildPiChildEnv(agentDir),
    }).unref();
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

/** 解析语义化版本号并判断 latest 是否比 current 更新 */
function isSemverNewer(currentRaw: string, latestRaw: string): boolean {
  const clean = (v: string) => v.trim().replace(/^[vV]/, '');
  const cur = clean(currentRaw);
  const lat = clean(latestRaw);
  if (!cur || !lat || cur === lat) return false;

  const [curCore, curPre] = cur.split('-', 2);
  const [latCore, latPre] = lat.split('-', 2);
  const curParts = curCore.split('.').map((n) => parseInt(n, 10) || 0);
  const latParts = latCore.split('.').map((n) => parseInt(n, 10) || 0);

  for (let i = 0; i < 3; i++) {
    const a = curParts[i] ?? 0;
    const b = latParts[i] ?? 0;
    if (b > a) return true;
    if (b < a) return false;
  }
  // 主版本号相同时，正式版高于预发布版（如 1.9.1 > 1.9.1-beta.1）
  if (curPre && !latPre) return true;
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

  // 重新检测升级后的实际版本号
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
    if (!stat.isFile()) continue;

    const ext = path.extname(absPath).toLowerCase();
    const name = path.basename(absPath);
    const relativePath = toWorkspaceDisplayPath(absPath, workspaceCwd);
    const id = `att-${Date.now()}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;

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
