/**
 * ============================================================
 * 【模块说明】Pi 全厂商动态模型目录同步与实时 /models 探测引擎（electron/modelCatalogSync.ts）
 * 【核心职责】
 *   1. 彻底消灭静态硬编码模型版本号：
 *      - 动态读取本机安装的 `@earendil-works/pi-ai` 内置全量 43+ 厂商模型目录；
 *      - 合并 Pi 原生云端缓存 `<agent-dir>/models-store.json`（由 `pi update --models` 刷新）；
 *      - 合并用户原生 `<agent-dir>/models.json` 自定义/接口新发现模型；
 *      - 通过通用版本号降序算法自动让最新旗舰模型排在最前。
 *   2. 解决 RPC 模式下模型列表不自动刷新的核心缺陷：
 *      - 一键调用官方 `pi update --models` 刷新全部已配置厂商的 pi.dev 云端目录与 OpenRouter 个性化列表；
 *      - 同时在 Electron 主进程内直连各厂商官方 live `/models` 接口（支持 OpenAI 兼容、Anthropic `/v1/models`、
 *        Google Gemini `/v1beta/models`、OpenRouter `/models/user`、本地 Ollama `/v1/models` + `/api/tags`），
 *        第一时间发现厂商最新上线但 Pi 目录尚未收录的新模型。
 *   3. 100% 严格安全与 Pi 原生兼容：
 *      - 所有 API Key 仅在 Electron 主进程内存内读取与发起请求，绝不向前端暴露任何密钥明文或日志；
 *      - 写入 `<agent-dir>/models.json` 时绝不覆盖 Pi 内置模型（完整保留内置 thinkingLevelMap / cost / compat），
 *        且在清空自定义模型时自动清理空 provider 节点，严格符合 Pi `provider-composer.js` 校验规则。
 * ============================================================
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  buildPiChildEnv,
  buildWinCmdVerbatimArgs,
  prependNodeWinHideArgs,
  resolvePiAgentDir,
  resolvePiLaunchSpec,
} from './piRpcBridge';

// ============================================================================
// 与 src/types/pi.ts 严格对齐的共享数据结构（electron 独立编译）
// ============================================================================

export type ContextWindowSource =
  | 'live_api'
  | 'pi_catalog'
  | 'upstream_registry'
  | 'custom_manual'
  | 'default_fallback';

export interface ProviderModelSummary {
  id: string;
  name: string;
  contextWindow?: number;
  maxTokens?: number;
  contextWindowSource?: ContextWindowSource;
  reasoning?: boolean;
  input?: Array<'text' | 'image'>;
  source: 'builtin' | 'cloud' | 'custom';
}

export type CatalogModelPreview = ProviderModelSummary;

export interface ProviderCatalogPreview {
  providerId: string;
  models: ProviderModelSummary[];
  totalCount: number;
  customModelIds: string[];
  updatedAt?: number;
}

export interface LiveDiscoveredModel {
  id: string;
  name: string;
  created?: number;
  contextWindow?: number;
  maxTokens?: number;
  contextWindowSource?: ContextWindowSource;
  reasoning?: boolean;
  input?: Array<'text' | 'image'>;
  inBuiltinCatalog: boolean;
  inCustomModelsJson: boolean;
  isNew: boolean;
}

export interface FetchProviderModelsResult {
  success: boolean;
  providerId: string;
  source: 'live_api' | 'pi_catalog' | 'hybrid';
  models: LiveDiscoveredModel[];
  autoSyncedIds: string[];
  message: string;
  error?: string;
}

export interface RefreshModelCatalogResult {
  success: boolean;
  output: string;
  checkedAt: number;
}

/** 内部缓存的 Pi 原生内置厂商元数据 */
interface BuiltinProviderInfo {
  providerId: string;
  api?: string;
  baseUrl?: string;
  models: ProviderModelSummary[];
}

// ============================================================================
// 内部常量：环境变量映射、直连厂商列表、非对话模型过滤规则
// ============================================================================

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
};

/**
 * 纯 OAuth / 托管网关订阅厂商：由 Pi 原生 `pi update --models` 负责鉴权并刷新云端/网关目录，
 * 不走简单 Bearer API Key 的 `/models` 端点。
 */
const OAUTH_CATALOG_ONLY_PROVIDERS = new Set([
  'google-ai-ultra',
  'openai-codex',
  'github-copilot',
  'radius',
]);

/**
 * 模型集合相对精简的直连厂商：当 live `/models` 发现少量新上线对话模型时自动追加同步至 `models.json`；
 * 像 OpenAI / Google / Anthropic / OpenRouter 等可能返回上百条历史快照的超大列表则交由用户在抽屉一键勾选启用，避免污染下拉框。
 */
const AUTO_SYNC_DIRECT_PROVIDERS = new Set([
  'deepseek',
  'moonshotai-cn',
  'moonshotai',
  'kimi-coding',
  'zai-coding-cn',
  'zai',
  'qwen-token-plan-individual-cn',
  'qwen-token-plan-cn',
  'xai',
  'minimax-cn',
  'minimax',
  'groq',
  'cerebras',
  'xiaomi',
  'ollama',
]);

/** 各主要厂商默认 `/models` 端点覆盖表（当内置 baseUrl 与 `/models` 路径结构不完全一致时使用） */
const LIVE_MODELS_ENDPOINT_OVERRIDES: Record<string, string> = {
  deepseek: 'https://api.deepseek.com/models',
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models?limit=100',
  google: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',
  openrouter: 'https://openrouter.ai/api/v1/models/user',
  'moonshotai-cn': 'https://api.moonshot.cn/v1/models',
  moonshotai: 'https://api.moonshot.ai/v1/models',
  'kimi-coding': 'https://api.kimi.com/coding/v1/models',
  'zai-coding-cn': 'https://open.bigmodel.cn/api/coding/paas/v4/models',
  zai: 'https://api.z.ai/api/coding/paas/v4/models',
  'qwen-token-plan-individual-cn': 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1/models',
  xai: 'https://api.x.ai/v1/models',
  groq: 'https://api.groq.com/openai/v1/models',
  mistral: 'https://api.mistral.ai/v1/models',
  'minimax-cn': 'https://api.minimaxi.com/v1/models',
  minimax: 'https://api.minimax.io/v1/models',
};

/** 明显属于非对话类（向量、语音、生图、审核、旧补全）的模型 ID 过滤正则 */
const NON_CHAT_MODEL_PATTERN =
  /(?:^|[-_/.:])(embedding|embeddings|text-embedding|embed|whisper|tts|speech|audio|transcribe|transcription|dall-e|imagen|sora|veo|cogview|cogvideo|wanx|moderation|omni-moderation|rerank|babbage|davinci|curie|ada|aqa|music|video|realtime|computer-use-preview|paraformer|cosyvoice|sambert|asr|ocr|guard)(?:$|[-_/.:\d])/i;

// ============================================================================
// 基础辅助函数（JSON 安全读写、版本智能排序、HTTP/HTTPS 请求）
// ============================================================================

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
    // 忽略损坏 JSON
  }
  return {};
}

/** 进程内 models.json 串行互斥写锁，彻底杜绝并发增删或自动同步互相覆盖 */
let modelsJsonWriteChain: Promise<void> = Promise.resolve();
function withModelsJsonLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = modelsJsonWriteChain.then(fn, fn);
  modelsJsonWriteChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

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
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EBUSY') {
      fs.writeFileSync(filePath, content, 'utf8');
      return;
    }
    throw err;
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

/** 保持原生 ESM import() 不被 TypeScript CommonJS 编译器改写为 require() */
const dynamicEsmImport = new Function('u', 'return import(u)') as (
  url: string
) => Promise<Record<string, unknown>>;

/**
 * 通用模型版本号提取与新鲜度评分（不硬编码任何具体型号，未来任意新代数如 V5 / GPT-7 / Claude 6 均自动置顶）
 */
function computeModelFreshnessScore(
  id: string,
  name: string,
  created?: number,
  providerId?: string
): number {
  const combined = `${name} ${id}`.toLowerCase();
  // 先剔除参数量（120b / 27b / 256k / r7b / a4b）与各种日期格式（20251001 / 2024-08-06 / 12-2024 / 06-05 / 2508 / 1017）
  const cleaned = combined
    .replace(/\b[a-z]?\d+(?:\.\d+)?[bk]\b/g, ' ')
    .replace(/\ba\d+b\b/g, ' ')
    .replace(/\b20\d{2}[-/]\d{2}[-/]\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}[-/]20\d{2}\b/g, ' ')
    .replace(/\b20\d{2}[-/]\d{1,2}\b/g, ' ')
    .replace(/(?:^|[-_ ])(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:$|[-_ ])/g, ' ')
    .replace(/\b20\d{6}\b/g, ' ')
    .replace(/(?:^|[-_ (])\d{4}(?:$|[-_ )])/g, ' ');

  let bestMajor = 0;
  let bestMinor = 0;
  // 提取形态如 "6.2"、"5-5"、"v4.1"、"k3.1"、"m4"、"4" 的合理代数（主版本号限定 1~20，彻底避开年份）
  const versionRegex = /(?:^|[^0-9])(\d{1,2})(?:[.-](\d{1,2}))?(?=[^0-9]|$)/g;
  let match: RegExpExecArray | null;
  while ((match = versionRegex.exec(cleaned)) !== null) {
    const major = parseInt(match[1], 10);
    const minor = match[2] ? parseInt(match[2], 10) : 0;
    if (major >= 1 && major <= 20 && minor <= 20) {
      if (major > bestMajor || (major === bestMajor && minor > bestMinor)) {
        bestMajor = major;
        bestMinor = minor;
      }
    }
  }

  let score = bestMajor * 1000 + bestMinor * 50;

  // 若该厂商下托管了第三方模型（如 Qwen 套餐含 GLM、Mistral 含 GLM），给厂商自有旗舰系适度亲和加权
  if (providerId) {
    const pLower = providerId.toLowerCase();
    if (pLower.startsWith('qwen') && /\bqwen/i.test(combined)) score += 1600;
    else if (pLower === 'mistral' && /\b(?:mistral|codestral|magistral)/i.test(combined)) score += 1600;
    else if (pLower === 'deepseek' && /\bdeepseek/i.test(combined)) score += 800;
  }

  // 非日期快照、非小众垂直变体适度加权，确保主力旗舰别名排在旧日期快照前面
  const isDatedSnapshot =
    /\b20\d{2}[-/]\d{2}[-/]\d{2}\b|\b\d{1,2}[-/]20\d{2}\b|\b20\d{6}\b|[-_](?:0\d|1\d)\d{2}\b/.test(
      combined
    );
  if (isDatedSnapshot) score -= 320;
  if (/(?:healthcare|safeguard|robotics|deep-research|chat-latest|gemma|voxtral|ministral)/i.test(combined)) {
    score -= 350;
  }
  if (/(?:preview|legacy|deprecated)/i.test(combined)) {
    score -= 40;
  }
  if (/(?:pro|opus|max|sonnet|astra|hydrogen|neon|flash|codestral|large|reasoner|latest)/i.test(combined)) {
    score += 25;
  }
  if (/(?:nano|lite|mini|tiny|micro)/i.test(combined)) {
    score -= 15;
  }
  // 若厂商 live API 返回了 created 时间戳，作为同代模型的轻量加分
  if (typeof created === 'number' && created > 1_600_000_000) {
    const unixSec = created > 10_000_000_000 ? Math.floor(created / 1000) : created;
    score += Math.min(20, Math.max(0, (unixSec - 1_700_000_000) / 5_000_000));
  }
  return score;
}

/** 按最新代数与旗舰优先级稳定排序 */
export function sortModelsNewestFirst<T extends { id: string; name?: string; created?: number }>(
  list: T[],
  providerId?: string
): T[] {
  return [...list].sort((a, b) => {
    const sa = computeModelFreshnessScore(a.id, a.name || a.id, a.created, providerId);
    const sb = computeModelFreshnessScore(b.id, b.name || b.id, b.created, providerId);
    if (sb !== sa) return sb - sa;
    return a.id.localeCompare(b.id);
  });
}

/** 根据模型 ID/名称启发式推断是否具备原生推理/思考能力（供新发现模型写入 models.json 时参考） */
function inferModelReasoning(modelId: string, modelName?: string): boolean {
  const s = `${modelId} ${modelName || ''}`.toLowerCase();
  return /(?:reasoner|thinking|think|\br1\b|\br2\b|\bo1\b|\bo3\b|\bo4\b|deepseek-v4|deepseek-flash|claude|gemini-[345]|grok-[45]|kimi-k[34]|glm-[56]|qwen[34]|qwq|minimax-m[34]|gpt-[56]|magistral)/i.test(
    s
  );
}

/** 规范化模型 input 模态列表 */
function normalizeModelInput(rawInput: unknown): Array<'text' | 'image'> | undefined {
  if (!Array.isArray(rawInput)) return undefined;
  const hasImage = rawInput.some(
    (item) => typeof item === 'string' && item.toLowerCase().includes('image')
  );
  return hasImage ? ['text', 'image'] : ['text'];
}

/** 启发式推断模型是否支持多模态图片输入（避免写入 models.json 时缺省回落为纯 text 导致内置浏览器截图被 Pi 内核剥离） */
function inferModelInputModalities(
  providerId: string,
  modelId: string,
  modelName?: string
): Array<'text' | 'image'> {
  const p = (providerId || '').toLowerCase();
  const s = `${modelId} ${modelName || ''}`.toLowerCase();
  if (p === 'google' || /\bgemini-/i.test(s)) return ['text', 'image'];
  if (/\bclaude-(?:3|4|5|6|sonnet|opus|haiku)/i.test(s)) return ['text', 'image'];
  if (/\b(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-[56]|chatgpt-4o|o1|o3|o4)\b/i.test(s) && !/\bmini-high-text\b/i.test(s)) {
    return ['text', 'image'];
  }
  if (
    /(?:vision|multimodal|pixtral|llava|minicpm-v|internvl|qvq|qwen(?:\d+(?:\.\d+)?)?-vl|qwen3\.5|qwen-omni|glm-4(?:\.\d+)?v|glm-[56]|kimi-k(?:2\.5|[34])|kimi-latest|moonshot-v1-.*vision|grok-(?:2-vision|[345])|llama-(?:3\.2-.*vision|4)|deepseek-vl|deepseek-v4|minimax-(?:01|m[1234])|(?:^|[-_/:])vl(?:$|[-_/:0-9]))/i.test(
      s
    )
  ) {
    return ['text', 'image'];
  }
  return ['text'];
}

/** 将裸模型 ID 美化为可读显示名（当厂商 API 仅返回 id 未返回 display_name 时） */
function prettifyModelName(id: string): string {
  const clean = id.trim();
  if (!clean) return id;
  if (/^deepseek-/i.test(clean)) {
    return clean
      .replace(/^deepseek-/i, 'DeepSeek ')
      .replace(/-/g, ' ')
      .replace(/\b([a-z])/g, (m) => m.toUpperCase());
  }
  return clean;
}

/** 通用 HTTP/HTTPS JSON 请求（自带超时与最多 3 次重定向，支持 GET/POST，绝不打印任何鉴权头） */
function fetchJsonWithTimeout(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs = 8500,
  redirectDepth = 0,
  requestOptions?: { method?: 'GET' | 'POST'; body?: string }
): Promise<{ status: number; ok: boolean; data?: unknown; text?: string; error?: string }> {
  return new Promise((resolve) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlStr);
    } catch (err) {
      resolve({
        status: 0,
        ok: false,
        error: `无效的接口地址：${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    const method = requestOptions?.method || 'GET';
    const bodyStr = requestOptions?.body;
    const bodyBuf = typeof bodyStr === 'string' ? Buffer.from(bodyStr, 'utf8') : undefined;

    const reqHeaders: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'Pi-Shell/1.3',
      ...headers,
    };
    if (bodyBuf) {
      if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = String(bodyBuf.byteLength);
    }

    const client = parsedUrl.protocol === 'http:' ? http : https;
    const req = client.request(
      parsedUrl,
      {
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (
          (status === 301 || status === 302 || status === 307 || status === 308) &&
          res.headers.location &&
          redirectDepth < 3
        ) {
          res.resume();
          try {
            const nextParsed = new URL(res.headers.location, parsedUrl);
            const sameOrigin = nextParsed.origin === parsedUrl.origin;
            const nextHeaders = sameOrigin
              ? headers
              : Object.fromEntries(
                  Object.entries(headers).filter(
                    ([k]) =>
                      k.toLowerCase() !== 'authorization' &&
                      k.toLowerCase() !== 'x-api-key' &&
                      k.toLowerCase() !== 'x-goog-api-key'
                  )
                );
            const preserveMethod = status === 307 || status === 308;
            resolve(
              fetchJsonWithTimeout(
                nextParsed.toString(),
                nextHeaders,
                timeoutMs,
                redirectDepth + 1,
                preserveMethod ? requestOptions : undefined
              )
            );
          } catch {
            resolve({ status: 0, ok: false, error: '无效的重定向地址' });
          }
          return;
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            resolve({
              status,
              ok: false,
              text: text.slice(0, 400),
              error: `HTTP ${status}`,
            });
            return;
          }
          try {
            const data = JSON.parse(text);
            resolve({ status, ok: true, data });
          } catch {
            resolve({
              status,
              ok: false,
              text: text.slice(0, 400),
              error: '返回内容不是有效的 JSON',
            });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('请求超时'));
    });
    req.on('error', (err) => {
      resolve({
        status: 0,
        ok: false,
        error: err.message || '网络请求失败',
      });
    });
    if (bodyBuf) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

// ============================================================================
// 零、4 级上游上下文窗口（contextWindow）与最大输出（maxTokens）自动识别引擎
// ============================================================================

export interface UpstreamModelSpec {
  contextWindow?: number;
  maxTokens?: number;
  input?: Array<'text' | 'image'>;
}

interface UpstreamSpecsCacheDoc {
  version: 1;
  updatedAt: number;
  source: 'models.dev' | 'openrouter' | 'custom';
  exact: Record<string, UpstreamModelSpec>;
  bare: Record<string, UpstreamModelSpec | null>;
}

const UPSTREAM_SPECS_CACHE_TTL_MS = 30 * 60 * 1000;
const UPSTREAM_FETCH_FAILURE_COOLDOWN_MS = 45 * 1000;

/** 下游聚合/托管渠道集合：当裸模型 ID 在原厂与下游渠道窗口不一致时，优先信任第一方原厂真实规格 */
const DOWNSTREAM_AGGREGATOR_PROVIDERS = new Set([
  'openrouter',
  'github-copilot',
  'github-models',
  'azure',
  'azure-cognitive-services',
  'amazon-bedrock',
  'bedrock',
  'google-vertex',
  'google-vertex-anthropic',
  'vertex',
  'vercel',
  'vercel-ai-gateway',
  'opencode',
  'opencode-go',
  'cloudflare-workers-ai',
  'cloudflare-ai-gateway',
  'together',
  'togetherai',
  'fireworks',
  'fireworks-ai',
  'groq',
  'cerebras',
  'baseten',
  'huggingface',
  'nvidia',
  'deepinfra',
  'siliconflow',
  'siliconflow-cn',
  'poe',
  'requesty',
  'helicone',
]);

/** Pi 原生套餐/区域 Provider ID 与上游公开规格库第一方 Provider ID 的同源别名映射 */
const PROVIDER_UPSTREAM_ALIASES: Record<string, string[]> = {
  'zai-coding-cn': ['zai', 'zhipuai', 'zai-coding-plan'],
  zai: ['zhipuai', 'zai-coding-plan'],
  'moonshotai-cn': ['moonshotai', 'moonshot'],
  'kimi-coding': ['kimi-for-coding', 'moonshotai', 'moonshotai-cn'],
  'minimax-cn': ['minimax'],
  'qwen-token-plan-individual-cn': ['alibaba-cn', 'alibaba', 'qwen', 'dashscope'],
  'qwen-token-plan-individual': ['alibaba', 'alibaba-cn', 'qwen', 'dashscope'],
  'qwen-token-plan-cn': ['alibaba-cn', 'alibaba', 'qwen', 'dashscope'],
  'qwen-token-plan': ['alibaba', 'alibaba-cn', 'qwen', 'dashscope'],
  'openai-codex': ['openai'],
  'google-ai-ultra': ['google'],
  'xiaomi-token-plan-cn': ['xiaomi'],
  'xiaomi-token-plan-ams': ['xiaomi'],
  'xiaomi-token-plan-sgp': ['xiaomi'],
};

const MIN_VALID_CONTEXT_WINDOW = 1024;
const MAX_VALID_CONTEXT_WINDOW = 100_000_000;
const MIN_VALID_MAX_TOKENS = 64;
const MAX_VALID_MAX_TOKENS = 100_000_000;

/** 校验并规范化 contextWindow（正整数，1024 <= v <= 100_000_000，防御以 K 为单位如 128 的畸形网关值） */
function normalizeValidContextWindow(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const floored = Math.floor(v);
  if (floored < MIN_VALID_CONTEXT_WINDOW || floored > MAX_VALID_CONTEXT_WINDOW) {
    return undefined;
  }
  return floored;
}

/** 校验并规范化 maxTokens（正整数，64 <= v <= 100_000_000） */
function normalizeValidMaxTokens(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const floored = Math.floor(v);
  if (floored < MIN_VALID_MAX_TOKENS || floored > MAX_VALID_MAX_TOKENS) {
    return undefined;
  }
  return floored;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/**
 * 第 1 级：从任意上游 `/models` 实时接口对象中提取真实 `contextWindow`
 * 覆盖主流协议与网关字段，严格校验有限数值且落在 `1024 <= Math.floor(v) <= 100_000_000` 安全区间
 */
export function extractLiveContextWindow(m: unknown): number | undefined {
  const obj = asRecord(m);
  if (!obj) return undefined;

  const topProvider = asRecord(obj.top_provider);
  const limits = asRecord(obj.limits);
  const limit = asRecord(obj.limit);

  const candidates: unknown[] = [
    obj.context_length,
    obj.context_window,
    obj.input_token_limit,
    obj.inputTokenLimit,
    obj.max_input_tokens,
    obj.max_context_length,
    obj.max_model_len,
    obj.context_size,
    obj.n_ctx,
    topProvider?.context_length,
    limits?.context,
    limits?.context_window,
    limits?.max_input_tokens,
    limit?.context,
    limit?.context_window,
    limit?.max_input_tokens,
    obj.contextWindow,
  ];

  for (const val of candidates) {
    const normalized = normalizeValidContextWindow(val);
    if (normalized !== undefined) {
      return normalized;
    }
  }
  return undefined;
}

/**
 * 第 1 级：从任意上游 `/models` 实时接口对象中提取真实 `maxTokens`
 * 严格校验有限数值且落在 `64 <= Math.floor(v) <= 100_000_000` 安全区间
 */
export function extractLiveMaxTokens(m: unknown): number | undefined {
  const obj = asRecord(m);
  if (!obj) return undefined;

  const topProvider = asRecord(obj.top_provider);
  const limits = asRecord(obj.limits);
  const limit = asRecord(obj.limit);

  const candidates: unknown[] = [
    obj.max_output_tokens,
    obj.outputTokenLimit,
    obj.output_token_limit,
    obj.max_completion_tokens,
    topProvider?.max_completion_tokens,
    limits?.output,
    limit?.output,
    limits?.max_output_tokens,
    limit?.max_output_tokens,
    obj.maxTokens,
  ];

  for (const val of candidates) {
    const normalized = normalizeValidMaxTokens(val);
    if (normalized !== undefined) {
      return normalized;
    }
  }
  return undefined;
}

/** 从厂商接口或公开规格库条目中提取多模态图片输入声明 */
function extractLiveInputModalities(m: Record<string, unknown>): Array<'text' | 'image'> | undefined {
  const arch = asRecord(m.architecture);
  const modalitiesObj = asRecord(m.modalities);
  const modalitiesArr = Array.isArray(arch?.input_modalities)
    ? arch.input_modalities
    : Array.isArray(m.input_modalities)
      ? m.input_modalities
      : Array.isArray(modalitiesObj?.input)
        ? modalitiesObj.input
        : Array.isArray(m.modalities)
          ? m.modalities
          : Array.isArray(m.input)
            ? m.input
            : undefined;
  if (modalitiesArr) {
    return normalizeModelInput(modalitiesArr);
  }
  if (typeof arch?.modality === 'string') {
    const lhs = arch.modality.split('->')[0] || '';
    return lhs.toLowerCase().includes('image') ? ['text', 'image'] : ['text'];
  }
  if (Array.isArray(m.capabilities)) {
    if (m.capabilities.some((c) => typeof c === 'string' && c.toLowerCase() === 'vision')) {
      return ['text', 'image'];
    }
  }
  const caps = asRecord(m.capabilities);
  if (typeof caps?.vision === 'boolean') {
    return caps.vision ? ['text', 'image'] : ['text'];
  }
  if (m.attachment === true) {
    return ['text', 'image'];
  }
  return undefined;
}

/** 从 Ollama `POST /api/show` 返回数据中解析 GGUF 真实上下文窗口与多模态能力 */
function extractOllamaShowSpecs(payload: unknown): {
  contextWindow?: number;
  input?: Array<'text' | 'image'>;
} {
  const doc = asRecord(payload);
  if (!doc) return {};

  let infoCtx: number | undefined;
  let hasVisionInfo = false;
  const modelInfo = asRecord(doc.model_info);
  if (modelInfo) {
    for (const [key, val] of Object.entries(modelInfo)) {
      const lowerKey = key.toLowerCase();
      if (lowerKey === 'context_length' || lowerKey.endsWith('.context_length')) {
        const normalized = normalizeValidContextWindow(val);
        if (normalized !== undefined && (!infoCtx || normalized > infoCtx)) {
          infoCtx = normalized;
        }
      }
      if (lowerKey.includes('.vision.')) {
        hasVisionInfo = true;
      }
    }
  }

  let paramCtx: number | undefined;
  if (typeof doc.parameters === 'string' && doc.parameters.trim()) {
    const numCtxRegex = /(?:^|\r?\n|\s)num_ctx\s+(\d+)/gi;
    let match: RegExpExecArray | null;
    while ((match = numCtxRegex.exec(doc.parameters)) !== null) {
      const parsed = normalizeValidContextWindow(parseInt(match[1], 10));
      if (parsed !== undefined) {
        paramCtx = parsed;
      }
    }
  } else {
    const paramObj = asRecord(doc.parameters);
    const parsed = normalizeValidContextWindow(paramObj?.num_ctx);
    if (parsed !== undefined) {
      paramCtx = parsed;
    }
  }

  let input: Array<'text' | 'image'> | undefined;
  if (
    hasVisionInfo ||
    (Array.isArray(doc.capabilities) &&
      doc.capabilities.some((c) => typeof c === 'string' && c.toLowerCase() === 'vision'))
  ) {
    input = ['text', 'image'];
  }

  // 用户在 Ollama Modelfile 中显式配置的 PARAMETER num_ctx 优先于 GGUF 默认架构上限 model_info
  return {
    contextWindow: paramCtx || infoCtx,
    input,
  };
}

/** 从 Ollama baseUrl（如 http://127.0.0.1:11434/v1）推导原生 `/api/show` 根地址 */
function resolveOllamaNativeBaseUrl(baseUrlOrEndpoint?: string): string {
  const raw = (baseUrlOrEndpoint || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
  const stripped = raw
    .replace(/\/v1\/models$/i, '')
    .replace(/\/api\/tags$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/v1$/i, '');
  return stripped || 'http://127.0.0.1:11434';
}

/** 并发（上限 4，单请求 2500ms 超时，失败静默跳过）调用 Ollama `POST /api/show` 补全本地模型真实 contextWindow */
async function enrichOllamaEntriesWithShow(
  entries: Array<{
    id: string;
    contextWindow?: number;
    input?: Array<'text' | 'image'>;
  }>,
  ollamaBaseUrl: string
): Promise<void> {
  if (entries.length === 0) return;
  const showUrl = `${resolveOllamaNativeBaseUrl(ollamaBaseUrl)}/api/show`;
  const concurrency = Math.min(4, entries.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < entries.length) {
      const idx = cursor++;
      const target = entries[idx];
      if (!target?.id) continue;
      try {
        const resp = await fetchJsonWithTimeout(
          showUrl,
          {},
          2500,
          0,
          {
            method: 'POST',
            body: JSON.stringify({ name: target.id }),
          }
        );
        if (resp.ok && resp.data) {
          const specs = extractOllamaShowSpecs(resp.data);
          if (specs.contextWindow) {
            target.contextWindow = specs.contextWindow;
          }
          if (!target.input && specs.input) {
            target.input = specs.input;
          }
        }
      } catch {
        // 单请求失败静默跳过，绝不阻断本地模型列表拉取
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

let memoryUpstreamSpecsCache: UpstreamSpecsCacheDoc | null = null;
let upstreamFetchInFlight: Promise<UpstreamSpecsCacheDoc | null> | null = null;
let lastUpstreamFetchFailedAt = 0;

function getUpstreamSpecsDiskCachePath(): string {
  return path.join(resolvePiAgentDir(), 'pi-shell-upstream-specs-cache.json');
}

function extractSpecFromRawModelObject(m: Record<string, unknown>): UpstreamModelSpec | null {
  const contextWindow = extractLiveContextWindow(m);
  const maxTokens = extractLiveMaxTokens(m);
  if (!contextWindow && !maxTokens) {
    return null;
  }
  const input = extractLiveInputModalities(m);
  const spec: UpstreamModelSpec = {};
  if (contextWindow) spec.contextWindow = contextWindow;
  if (maxTokens) spec.maxTokens = maxTokens;
  if (input) spec.input = input;
  return spec;
}

/**
 * 将原始上游 payload（支持 `models.dev/api.json`、OpenRouter `/api/v1/models`、已标准化缓存文档或平面键值表）
 * 编译为标准化 O(1) 索引：`exact`（`provider/modelId` 精确匹配）+ `bare`（去前缀唯一无歧义匹配）
 */
function buildUpstreamSpecsIndex(
  rawSource: unknown,
  sourceTag: UpstreamSpecsCacheDoc['source'] = 'custom'
): UpstreamSpecsCacheDoc | null {
  if (!rawSource || typeof rawSource !== 'object') return null;

  // 1. 若输入已经是编译好的标准化 UpstreamSpecsCacheDoc
  if (!Array.isArray(rawSource)) {
    const maybeDoc = rawSource as Record<string, unknown>;
    if (maybeDoc.exact && typeof maybeDoc.exact === 'object' && !Array.isArray(maybeDoc.exact)) {
      const exactNorm: Record<string, UpstreamModelSpec> = {};
      const bareNorm: Record<string, UpstreamModelSpec | null> = {};
      const bareBuckets = new Map<
        string,
        Array<{ provider: string; spec: UpstreamModelSpec; isAggregator: boolean }>
      >();

      for (const [k, v] of Object.entries(maybeDoc.exact as Record<string, unknown>)) {
        const rec = asRecord(v);
        if (!rec) continue;
        const spec = extractSpecFromRawModelObject(rec);
        if (!spec) continue;
        const lowerKey = k.trim().toLowerCase();
        exactNorm[lowerKey] = spec;
        const slashIdx = lowerKey.indexOf('/');
        const prov = slashIdx > 0 ? lowerKey.slice(0, slashIdx) : '';
        const bareId = lowerKey.includes('/')
          ? lowerKey.slice(lowerKey.lastIndexOf('/') + 1)
          : lowerKey;
        if (bareId) {
          const list = bareBuckets.get(bareId) || [];
          list.push({
            provider: prov,
            spec,
            isAggregator: DOWNSTREAM_AGGREGATOR_PROVIDERS.has(prov),
          });
          bareBuckets.set(bareId, list);
        }
      }

      if (maybeDoc.bare && typeof maybeDoc.bare === 'object' && !Array.isArray(maybeDoc.bare)) {
        for (const [k, v] of Object.entries(maybeDoc.bare as Record<string, unknown>)) {
          const lowerKey = k.trim().toLowerCase();
          if (v === null) {
            bareNorm[lowerKey] = null;
            continue;
          }
          const rec = asRecord(v);
          if (!rec) continue;
          const spec = extractSpecFromRawModelObject(rec);
          if (spec) bareNorm[lowerKey] = spec;
        }
      } else {
        finalizeBareBuckets(bareBuckets, bareNorm);
      }

      return {
        version: 1,
        updatedAt: typeof maybeDoc.updatedAt === 'number' ? maybeDoc.updatedAt : Date.now(),
        source:
          maybeDoc.source === 'models.dev' || maybeDoc.source === 'openrouter'
            ? maybeDoc.source
            : sourceTag,
        exact: exactNorm,
        bare: bareNorm,
      };
    }
  }

  const exact: Record<string, UpstreamModelSpec> = {};
  const bareBuckets = new Map<
    string,
    Array<{ provider: string; spec: UpstreamModelSpec; isAggregator: boolean }>
  >();

  const pushCandidate = (provider: string, rawModelId: string, spec: UpstreamModelSpec) => {
    const pLower = provider.trim().toLowerCase();
    const mLower = rawModelId.trim().toLowerCase();
    if (!mLower) return;

    const isAgg = DOWNSTREAM_AGGREGATOR_PROVIDERS.has(pLower);
    if (pLower) {
      const fullKey = `${pLower}/${mLower}`;
      // 第一方原厂条目优先，不被后续同名聚合条目覆盖
      if (!exact[fullKey] || !isAgg) {
        exact[fullKey] = spec;
      }
    }
    if (mLower.includes('/')) {
      if (!exact[mLower] || !isAgg) {
        exact[mLower] = spec;
      }
    }

    const bareId = mLower.includes('/') ? mLower.slice(mLower.lastIndexOf('/') + 1) : mLower;
    if (bareId) {
      const list = bareBuckets.get(bareId) || [];
      list.push({ provider: pLower, spec, isAggregator: isAgg });
      bareBuckets.set(bareId, list);
    }
  };

  // 2. OpenRouter `/api/v1/models` 格式（`{ data: [...] }` 或顶层数组）
  const rawObj = !Array.isArray(rawSource) ? (rawSource as Record<string, unknown>) : undefined;
  const openRouterList = Array.isArray(rawSource)
    ? rawSource
    : Array.isArray(rawObj?.data)
      ? rawObj.data
      : Array.isArray(rawObj?.models)
        ? rawObj.models
        : null;

  if (openRouterList) {
    for (const item of openRouterList) {
      const m = asRecord(item);
      if (!m) continue;
      const rawId = typeof m.id === 'string' ? m.id.trim() : '';
      if (!rawId) continue;
      const spec = extractSpecFromRawModelObject(m);
      if (!spec) continue;

      const slashIdx = rawId.indexOf('/');
      if (slashIdx > 0) {
        const prov = rawId.slice(0, slashIdx);
        const subModel = rawId.slice(slashIdx + 1);
        pushCandidate(prov, subModel, spec);
      } else {
        const prov = typeof m.provider === 'string' ? m.provider : '';
        pushCandidate(prov, rawId, spec);
      }
    }
  } else if (rawObj) {
    // 3. `models.dev/api.json` 格式（`{ [providerId]: { models: { [modelId]: modelObj } } }`）或平面映射表
    for (const [topKey, topVal] of Object.entries(rawObj)) {
      const topRec = asRecord(topVal);
      if (!topRec) continue;

      const modelsDict = asRecord(topRec.models);
      if (modelsDict) {
        const provId =
          typeof topRec.id === 'string' && topRec.id.trim() ? topRec.id.trim() : topKey;
        for (const [mKey, mVal] of Object.entries(modelsDict)) {
          const mRec = asRecord(mVal);
          if (!mRec) continue;
          const spec = extractSpecFromRawModelObject(mRec);
          if (!spec) continue;
          pushCandidate(provId, mKey, spec);
          if (typeof mRec.id === 'string' && mRec.id.trim() && mRec.id.trim() !== mKey) {
            pushCandidate(provId, mRec.id.trim(), spec);
          }
        }
      } else {
        // 平面键值映射（如单测传入 `{ 'openai/gpt-5': { contextWindow: 400000 } }`）
        const spec = extractSpecFromRawModelObject(topRec);
        if (!spec) continue;
        const slashIdx = topKey.indexOf('/');
        if (slashIdx > 0) {
          pushCandidate(topKey.slice(0, slashIdx), topKey.slice(slashIdx + 1), spec);
        } else {
          pushCandidate('', topKey, spec);
        }
      }
    }
  }

  const bare: Record<string, UpstreamModelSpec | null> = {};
  finalizeBareBuckets(bareBuckets, bare);

  if (Object.keys(exact).length === 0 && Object.keys(bare).length === 0) {
    return null;
  }

  return {
    version: 1,
    updatedAt: Date.now(),
    source: sourceTag,
    exact,
    bare,
  };
}

function finalizeBareBuckets(
  bareBuckets: Map<
    string,
    Array<{ provider: string; spec: UpstreamModelSpec; isAggregator: boolean }>
  >,
  bareOut: Record<string, UpstreamModelSpec | null>
): void {
  for (const [bareId, candidates] of bareBuckets.entries()) {
    const withCtx = candidates.filter(
      (c) => normalizeValidContextWindow(c.spec.contextWindow) !== undefined
    );
    if (withCtx.length === 0) {
      if (candidates.length === 1) {
        bareOut[bareId] = candidates[0].spec;
      }
      continue;
    }

    if (withCtx.length === 1) {
      bareOut[bareId] = withCtx[0].spec;
      continue;
    }

    const distinctAll = new Set(withCtx.map((c) => c.spec.contextWindow));
    if (distinctAll.size === 1) {
      const preferred = withCtx.find((c) => !c.isAggregator) || withCtx[0];
      bareOut[bareId] = preferred.spec;
      continue;
    }

    // 若不同渠道窗口数值存在差异：排除下游托管限缩网关后，仅当第一方原厂规格唯一无冲突时采纳，否则严格判为歧义
    const firstParty = withCtx.filter((c) => !c.isAggregator);
    const distinctFirstParty = new Set(firstParty.map((c) => c.spec.contextWindow));
    if (firstParty.length > 0 && distinctFirstParty.size === 1) {
      bareOut[bareId] = firstParty[0].spec;
    } else {
      bareOut[bareId] = null;
    }
  }
}

function loadUpstreamCacheFromMemoryOrDisk(allowExpired = false): UpstreamSpecsCacheDoc | null {
  const now = Date.now();
  if (
    memoryUpstreamSpecsCache &&
    (allowExpired || now - memoryUpstreamSpecsCache.updatedAt < UPSTREAM_SPECS_CACHE_TTL_MS)
  ) {
    return memoryUpstreamSpecsCache;
  }

  const diskPath = getUpstreamSpecsDiskCachePath();
  if (!fs.existsSync(diskPath)) {
    return allowExpired ? memoryUpstreamSpecsCache : null;
  }

  const raw = readJsonObjectSafe(diskPath);
  const parsed = buildUpstreamSpecsIndex(raw);
  if (!parsed) {
    return allowExpired ? memoryUpstreamSpecsCache : null;
  }

  memoryUpstreamSpecsCache = parsed;
  if (!allowExpired && now - parsed.updatedAt >= UPSTREAM_SPECS_CACHE_TTL_MS) {
    return null;
  }
  return parsed;
}

/**
 * 从缓存索引中解析指定 `(providerId, modelId)` 的真实上游规格：
 *   1. 支持按 `provider/modelId`（及同源官方渠道别名）精确匹配；
 *   2. 支持去除 `provider/` 前缀后的唯一无歧义裸名匹配（存在冲突歧义时严格返回 `undefined`）；
 *   3. 兼容 `(providerId, modelId, cacheOverride?)` 与 `(cache, providerId, modelId?)` 两种调用传参签名（供自动化单测直接验证）。
 */
export function resolveUpstreamModelSpecsFromCache(
  providerId: string,
  modelId: string,
  cacheOverride?: unknown
): UpstreamModelSpec | undefined;
export function resolveUpstreamModelSpecsFromCache(
  cache: unknown,
  providerId: string,
  modelId?: string
): UpstreamModelSpec | undefined;
export function resolveUpstreamModelSpecsFromCache(
  arg1: unknown,
  arg2: unknown,
  arg3?: unknown
): UpstreamModelSpec | undefined {
  let providerId = '';
  let modelId = '';
  let index: UpstreamSpecsCacheDoc | null = null;

  if (typeof arg1 === 'string') {
    providerId = arg1;
    modelId = typeof arg2 === 'string' ? arg2 : '';
    index =
      arg3 !== undefined
        ? buildUpstreamSpecsIndex(arg3)
        : loadUpstreamCacheFromMemoryOrDisk(true);
  } else if (arg1 && typeof arg1 === 'object') {
    index = buildUpstreamSpecsIndex(arg1);
    if (typeof arg3 === 'string') {
      providerId = typeof arg2 === 'string' ? arg2 : '';
      modelId = arg3;
    } else if (typeof arg2 === 'string') {
      const slashIdx = arg2.indexOf('/');
      if (slashIdx > 0) {
        providerId = arg2.slice(0, slashIdx);
        modelId = arg2.slice(slashIdx + 1);
      } else {
        providerId = '';
        modelId = arg2;
      }
    }
  }

  if (!index) return undefined;

  const p = providerId.trim().toLowerCase();
  const m = modelId.trim().toLowerCase();
  if (!m) return undefined;

  // 1. 按 `provider/modelId` 精确匹配
  if (p) {
    const directHit = index.exact[`${p}/${m}`];
    if (directHit) return { ...directHit };
  }

  // 若 modelId 自身已包含 `subprovider/model` 前缀（如 OpenRouter 或聚合中转网关）
  if (m.includes('/')) {
    const fullHit = index.exact[m];
    if (fullHit) return { ...fullHit };
    const strippedRoute = m.replace(/:(?:free|online|extended|nitro|floor|exacto)$/i, '');
    if (strippedRoute !== m && index.exact[strippedRoute]) {
      return { ...index.exact[strippedRoute] };
    }
  }

  // 同源第一方渠道别名精确匹配（如 zai-coding-cn -> zai / zhipuai）
  if (p && PROVIDER_UPSTREAM_ALIASES[p]) {
    for (const alias of PROVIDER_UPSTREAM_ALIASES[p]) {
      const aliasHit = index.exact[`${alias}/${m}`];
      if (aliasHit) return { ...aliasHit };
    }
  }

  // 2. 去除 `provider/` 前缀后的唯一无歧义裸名匹配
  const bareId = m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m;
  if (bareId in index.bare) {
    const bareHit = index.bare[bareId];
    return bareHit ? { ...bareHit } : undefined;
  }

  const strippedBare = bareId.replace(/:(?:free|online|extended|nitro|floor|exacto)$/i, '');
  if (strippedBare !== bareId && strippedBare in index.bare) {
    const strippedHit = index.bare[strippedBare];
    return strippedHit ? { ...strippedHit } : undefined;
  }

  return undefined;
}

async function ensureFreshUpstreamSpecsCache(): Promise<UpstreamSpecsCacheDoc | null> {
  const cached = loadUpstreamCacheFromMemoryOrDisk(false);
  if (cached) return cached;

  if (upstreamFetchInFlight) {
    return upstreamFetchInFlight;
  }

  if (Date.now() - lastUpstreamFetchFailedAt < UPSTREAM_FETCH_FAILURE_COOLDOWN_MS) {
    return loadUpstreamCacheFromMemoryOrDisk(true);
  }

  upstreamFetchInFlight = (async () => {
    try {
      // 主源：https://models.dev/api.json（超时 5000ms，免 API Key）
      const primaryResp = await fetchJsonWithTimeout('https://models.dev/api.json', {}, 5000);
      if (primaryResp.ok && primaryResp.data) {
        const built = buildUpstreamSpecsIndex(primaryResp.data, 'models.dev');
        if (built) {
          memoryUpstreamSpecsCache = built;
          try {
            writeJsonObjectAtomic(
              getUpstreamSpecsDiskCachePath(),
              built as unknown as Record<string, unknown>
            );
          } catch {
            // 忽略磁盘缓存落盘失败
          }
          return built;
        }
      }

      // 回退源：https://openrouter.ai/api/v1/models（超时 5000ms，免 API Key）
      const fallbackResp = await fetchJsonWithTimeout(
        'https://openrouter.ai/api/v1/models',
        {},
        5000
      );
      if (fallbackResp.ok && fallbackResp.data) {
        const built = buildUpstreamSpecsIndex(fallbackResp.data, 'openrouter');
        if (built) {
          memoryUpstreamSpecsCache = built;
          try {
            writeJsonObjectAtomic(
              getUpstreamSpecsDiskCachePath(),
              built as unknown as Record<string, unknown>
            );
          } catch {
            // 忽略磁盘缓存落盘失败
          }
          return built;
        }
      }

      lastUpstreamFetchFailedAt = Date.now();
      return loadUpstreamCacheFromMemoryOrDisk(true);
    } catch {
      lastUpstreamFetchFailedAt = Date.now();
      return loadUpstreamCacheFromMemoryOrDisk(true);
    } finally {
      upstreamFetchInFlight = null;
    }
  })();

  return upstreamFetchInFlight;
}

/**
 * 第 3 级：跨生态公开上游规格库实时反查（30 分钟内存缓存 + `<agent-dir>/pi-shell-upstream-specs-cache.json`）
 * 断网或超时自动优雅降级返回 `undefined`，绝不阻塞模型拉取！
 */
export async function lookupUpstreamRegistrySpecs(
  providerId: string,
  modelId: string
): Promise<UpstreamModelSpec | undefined> {
  try {
    const cacheDoc = await ensureFreshUpstreamSpecsCache();
    if (!cacheDoc) return undefined;
    return resolveUpstreamModelSpecsFromCache(providerId, modelId, cacheDoc);
  } catch {
    return undefined;
  }
}

// ============================================================================
// 一、动态加载本机 Pi 内置全量厂商目录（0 硬编码型号）
// ============================================================================

let cachedBuiltinCatalog: {
  cacheKey: string;
  map: Map<string, BuiltinProviderInfo>;
} | null = null;

/** 定位本机安装的 `@earendil-works/pi-ai/dist/providers/all.js` 文件 */
function resolvePiAiAllProvidersPath(): string | null {
  const piSpec = resolvePiLaunchSpec();
  const candidates: string[] = [];

  if (piSpec.foundLocalBundle && piSpec.prefixArgs[0]) {
    // cliJs = <root>/@earendil-works/pi-coding-agent/dist/bundle/cli.js
    const pkgDir = path.resolve(path.dirname(piSpec.prefixArgs[0]), '..', '..');
    candidates.push(
      path.join(pkgDir, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'providers', 'all.js'),
      path.resolve(pkgDir, '..', 'pi-ai', 'dist', 'providers', 'all.js')
    );
  }
  candidates.push(
    'D:\\aiwork\\dev-env\\npm-global\\node_modules\\@earendil-works\\pi-coding-agent\\node_modules\\@earendil-works\\pi-ai\\dist\\providers\\all.js'
  );

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** 加载并缓存本机 Pi 原生内置全量模型目录（涵盖全部 43+ 厂商与 Google AI Ultra） */
async function loadPiBuiltinCatalogMap(): Promise<Map<string, BuiltinProviderInfo>> {
  const allJsPath = resolvePiAiAllProvidersPath();
  if (!allJsPath) {
    return new Map();
  }

  let mtime = 0;
  try {
    mtime = fs.statSync(allJsPath).mtimeMs;
  } catch {
    mtime = 0;
  }
  const cacheKey = `${allJsPath}::${mtime}`;
  if (cachedBuiltinCatalog && cachedBuiltinCatalog.cacheKey === cacheKey) {
    return cachedBuiltinCatalog.map;
  }

  const map = new Map<string, BuiltinProviderInfo>();
  try {
    const mod = await dynamicEsmImport(pathToFileURL(allJsPath).href);
    const providers: Array<{
      id: string;
      getModels: () => Array<{
        id: string;
        name?: string;
        api?: string;
        baseUrl?: string;
        contextWindow?: number;
        maxTokens?: number;
        reasoning?: boolean;
        input?: unknown;
      }>;
    }> = [];

    if (typeof mod.builtinProviders === 'function') {
      const list = (mod.builtinProviders as () => typeof providers)();
      if (Array.isArray(list)) providers.push(...list);
    }
    if (typeof mod.googleAiUltraProvider === 'function') {
      try {
        const ultra = (
          mod.googleAiUltraProvider as (cfg: { clientId: string; clientSecret: string }) => (typeof providers)[number]
        )({ clientId: '', clientSecret: '' });
        if (ultra && ultra.id) providers.push(ultra);
      } catch {
        // 忽略单个特殊提供商构造异常
      }
    }

    for (const p of providers) {
      if (!p?.id || typeof p.getModels !== 'function') continue;
      const rawModels = p.getModels() || [];
      const first = rawModels[0];
      const summaries: ProviderModelSummary[] = rawModels
        .filter((m) => m && typeof m.id === 'string' && m.id.trim().length > 0)
        .map((m) => {
          const cw = normalizeValidContextWindow(m.contextWindow);
          const mt = normalizeValidMaxTokens(m.maxTokens);
          return {
            id: m.id,
            name: m.name || m.id,
            contextWindow: cw,
            maxTokens: mt,
            contextWindowSource: cw ? ('pi_catalog' as const) : ('default_fallback' as const),
            reasoning: Boolean(m.reasoning),
            input: normalizeModelInput(m.input),
            source: 'builtin' as const,
          };
        });

      map.set(p.id, {
        providerId: p.id,
        api: first?.api,
        baseUrl: first?.baseUrl,
        models: sortModelsNewestFirst(summaries, p.id),
      });
    }
  } catch {
    // 降级返回空映射，仍可读取 models-store.json 与 models.json
  }

  cachedBuiltinCatalog = { cacheKey, map };
  return map;
}

/** 供外部判断某个 ID 是否为 Pi 原生内置厂商 */
export async function isBuiltinPiProvider(providerId: string): Promise<boolean> {
  if (OAUTH_CATALOG_ONLY_PROVIDERS.has(providerId)) return true;
  const map = await loadPiBuiltinCatalogMap();
  return map.has(providerId);
}

// ============================================================================
// 二、合并全量动态目录预览（Pi 内置 + pi.dev 云端缓存 + 原生 models.json）
// ============================================================================

/** 读取原生 `<agent-dir>/models-store.json` 中由 `pi update --models` 缓存的云端最新模型 */
function readModelsStoreSnapshot(agentDir: string): Record<
  string,
  { models: ProviderModelSummary[]; checkedAt?: number }
> {
  const result: Record<string, { models: ProviderModelSummary[]; checkedAt?: number }> = {};
  const storePath = path.join(agentDir, 'models-store.json');
  const raw = readJsonObjectSafe(storePath);

  for (const [providerId, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as { models?: unknown; checkedAt?: unknown };
    const list = Array.isArray(obj.models) ? obj.models : [];
    const parsed: ProviderModelSummary[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      // 跳过非对话模型（classifier / image）
      if (typeof m.type === 'string' && m.type !== 'chat') continue;
      if (typeof m.id !== 'string' || !m.id.trim()) continue;
      const cw = normalizeValidContextWindow(m.contextWindow);
      const mt = normalizeValidMaxTokens(m.maxTokens);
      parsed.push({
        id: m.id.trim(),
        name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : m.id.trim(),
        contextWindow: cw,
        maxTokens: mt,
        contextWindowSource: cw ? 'pi_catalog' : 'default_fallback',
        reasoning: Boolean(m.reasoning),
        input: normalizeModelInput(m.input),
        source: 'cloud',
      });
    }
    result[providerId] = {
      models: parsed,
      checkedAt: typeof obj.checkedAt === 'number' ? obj.checkedAt : undefined,
    };
  }
  return result;
}

interface CustomModelRecord extends ProviderModelSummary {
  contextWindowManual?: boolean;
}

/** 读取原生 `<agent-dir>/models.json` 中用户自定义或动态拉取同步的模型条目 */
function readCustomModelsJsonMap(agentDir: string): Record<
  string,
  { baseUrl?: string; api?: string; models: CustomModelRecord[] }
> {
  const result: Record<string, { baseUrl?: string; api?: string; models: CustomModelRecord[] }> = {};
  const modelsPath = path.join(agentDir, 'models.json');
  const raw = readJsonObjectSafe(modelsPath);
  const providersNode = raw.providers;
  if (!providersNode || typeof providersNode !== 'object' || Array.isArray(providersNode)) {
    return result;
  }

  const localCache = loadUpstreamCacheFromMemoryOrDisk(true);

  for (const [providerId, cfg] of Object.entries(providersNode as Record<string, unknown>)) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    const obj = cfg as { baseUrl?: unknown; api?: unknown; models?: unknown };
    const list = Array.isArray(obj.models) ? obj.models : [];
    const models: CustomModelRecord[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      if (typeof m.id !== 'string' || !m.id.trim()) continue;
      const cleanId = m.id.trim();
      const isManual = m.contextWindowManual === true;
      let cw = normalizeValidContextWindow(m.contextWindow);
      let mt = normalizeValidMaxTokens(m.maxTokens);
      let cwSource: ContextWindowSource = 'default_fallback';

      if (cw) {
        if (isManual) {
          cwSource = 'custom_manual';
        } else {
          const cachedSpec = localCache
            ? resolveUpstreamModelSpecsFromCache(providerId, cleanId, localCache)
            : undefined;
          cwSource =
            cachedSpec?.contextWindow === cw && providerId !== 'ollama'
              ? 'upstream_registry'
              : 'live_api';
        }
      } else if (localCache) {
        const cachedSpec = resolveUpstreamModelSpecsFromCache(providerId, cleanId, localCache);
        if (cachedSpec?.contextWindow) {
          cw = cachedSpec.contextWindow;
          cwSource = 'upstream_registry';
        }
        if (!mt && cachedSpec?.maxTokens) {
          mt = cachedSpec.maxTokens;
        }
      }

      models.push({
        id: cleanId,
        name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : cleanId,
        contextWindow: cw,
        maxTokens: mt,
        contextWindowSource: cwSource,
        contextWindowManual: isManual,
        reasoning: Boolean(m.reasoning),
        input: normalizeModelInput(m.input),
        source: 'custom',
      });
    }
    result[providerId] = {
      baseUrl: typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : undefined,
      api: typeof obj.api === 'string' ? obj.api.trim() : undefined,
      models,
    };
  }
  return result;
}

/**
 * 汇总所有模型提供商的最新动态目录预览（用于设置中心全部 18+ 厂商卡片实时展示）
 */
export async function getProviderCatalogPreviews(): Promise<Record<string, ProviderCatalogPreview>> {
  const agentDir = resolvePiAgentDir();
  const builtinMap = await loadPiBuiltinCatalogMap();
  const cloudMap = readModelsStoreSnapshot(agentDir);
  const customMap = readCustomModelsJsonMap(agentDir);

  const allProviderIds = new Set<string>([
    ...builtinMap.keys(),
    ...Object.keys(cloudMap),
    ...Object.keys(customMap),
  ]);

  const previews: Record<string, ProviderCatalogPreview> = {};

  for (const providerId of allProviderIds) {
    const mergedById = new Map<string, ProviderModelSummary>();
    const builtin = builtinMap.get(providerId);
    const cloud = cloudMap[providerId];
    const custom = customMap[providerId];

    // 1. 基线：Pi 内置全量目录
    if (builtin) {
      for (const m of builtin.models) {
        mergedById.set(m.id, m);
      }
    }
    // 2. 叠加：pi.dev 云端最新刷新目录（OpenRouter 若已有个性化缓存则以缓存为主）
    if (cloud && cloud.models.length > 0) {
      if (providerId === 'openrouter') {
        mergedById.clear();
      }
      for (const m of cloud.models) {
        mergedById.set(m.id, m);
      }
    }
    // 3. 叠加：用户原生 models.json 中的新增/自定义模型
    const customModelIds: string[] = [];
    if (custom) {
      for (const m of custom.models) {
        customModelIds.push(m.id);
        const { contextWindowManual: _manualFlag, ...cleanSummary } = m;
        void _manualFlag;
        mergedById.set(m.id, cleanSummary);
      }
    }

    const sorted = sortModelsNewestFirst([...mergedById.values()], providerId);
    previews[providerId] = {
      providerId,
      models: sorted,
      totalCount: sorted.length,
      customModelIds,
      updatedAt: cloud?.checkedAt,
    };
  }

  return previews;
}

// ============================================================================
// 三、Pi 原生云端目录刷新（`pi update --models`）
// ============================================================================

/**
 * 执行 Pi 官方原生命令 `pi update --models`，实时刷新全部已配置厂商的 pi.dev 云端目录与 OpenRouter 个性化列表
 */
export async function refreshPiModelCatalog(): Promise<RefreshModelCatalogResult> {
  const agentDir = resolvePiAgentDir();
  const piSpec = resolvePiLaunchSpec();
  const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(piSpec.command);
  const execBin = isWinCmd ? process.env.ComSpec || 'cmd.exe' : piSpec.command;
  const execArgs = isWinCmd
    ? buildWinCmdVerbatimArgs(piSpec.command, [...piSpec.prefixArgs, 'update', '--models'])
    : prependNodeWinHideArgs(piSpec.command, [...piSpec.prefixArgs, 'update', '--models'], agentDir);

  return new Promise((resolve) => {
    execFile(
      execBin,
      execArgs,
      {
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: false,
        windowsVerbatimArguments: isWinCmd,
        env: buildPiChildEnv(agentDir),
      },
      (err, stdout, stderr) => {
        const cleaned = stripAnsi(`${stdout || ''}\n${stderr || ''}`).trim();
        resolve({
          success: !err,
          output: cleaned || (err ? err.message : 'Model catalogs refreshed'),
          checkedAt: Date.now(),
        });
      }
    );
  });
}

// ============================================================================
// 四、直连各厂商官方 live `/models` 接口探测与原生 `models.json` 安全同步
// ============================================================================

/** 仅在主进程内部读取单个提供商的真实 API Key（绝不透传给前端或写入日志） */
function resolveProviderSecretKey(providerId: string, agentDir: string): string | null {
  // 1. 优先读取原生 auth.json
  const authPath = path.join(agentDir, 'auth.json');
  const authDoc = readJsonObjectSafe(authPath);
  const keysToTry =
    providerId === 'moonshotai-cn' || providerId === 'moonshotai'
      ? [providerId, 'moonshot']
      : [providerId];

  for (const keyName of keysToTry) {
    const rawCred = authDoc[keyName];
    if (typeof rawCred === 'string' && rawCred.trim()) {
      const val = rawCred.trim();
      if (!val.startsWith('!')) return val;
    } else if (rawCred && typeof rawCred === 'object' && !Array.isArray(rawCred)) {
      const obj = rawCred as Record<string, unknown>;
      if (typeof obj.key === 'string' && obj.key.trim()) {
        const val = obj.key.trim();
        if (!val.startsWith('!')) return val;
      }
      if (typeof obj.access === 'string' && obj.access.trim()) {
        return obj.access.trim();
      }
    }
  }

  // 2. 次优读取原生 models.json 中配置的 apiKey（支持 $ENV 插值）
  const modelsDoc = readJsonObjectSafe(path.join(agentDir, 'models.json'));
  const providersNode = modelsDoc.providers as Record<string, Record<string, unknown>> | undefined;
  const provCfg = providersNode?.[providerId];
  if (provCfg && typeof provCfg.apiKey === 'string' && provCfg.apiKey.trim()) {
    const raw = provCfg.apiKey.trim();
    if (raw.startsWith('$') && raw.length > 1) {
      const envVal = process.env[raw.slice(1)];
      if (envVal && envVal.trim()) return envVal.trim();
    } else if (!raw.startsWith('!') && raw.toLowerCase() !== 'ollama' && raw !== providerId) {
      return raw;
    }
  }

  // 3. 兜底读取进程环境变量
  const envNames = PROVIDER_ENV_VARS[providerId] || [];
  for (const envName of envNames) {
    const val = process.env[envName];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }

  return null;
}

/** 根据厂商 ID 与自定义 baseUrl 组装 `/models` 请求地址 */
function resolveModelsEndpointUrls(
  providerId: string,
  baseUrlOverride?: string,
  builtinBaseUrl?: string
): { protocol: 'anthropic' | 'google' | 'ollama' | 'openrouter' | 'openai'; urls: string[] } {
  const cleanOverride = (baseUrlOverride || '').trim().replace(/\/+$/, '');

  if (providerId === 'anthropic') {
    const base = cleanOverride || 'https://api.anthropic.com';
    const url = /\/v1$/i.test(base) ? `${base}/models?limit=100` : `${base}/v1/models?limit=100`;
    return { protocol: 'anthropic', urls: [url] };
  }

  if (providerId === 'google') {
    const base = cleanOverride || 'https://generativelanguage.googleapis.com/v1beta';
    const url = /\/v1(?:beta)?$/i.test(base)
      ? `${base}/models?pageSize=200`
      : `${base}/v1beta/models?pageSize=200`;
    return { protocol: 'google', urls: [url] };
  }

  if (providerId === 'ollama') {
    const base = cleanOverride || 'http://127.0.0.1:11434/v1';
    const urls = [`${base}/models`];
    try {
      const parsed = new URL(base);
      urls.push(`${parsed.origin}/api/tags`);
    } catch {
      // 忽略无效 URL
    }
    return { protocol: 'ollama', urls };
  }

  if (providerId === 'openrouter') {
    if (cleanOverride) {
      const base = /\/v1$/i.test(cleanOverride) ? cleanOverride : `${cleanOverride}/v1`;
      return { protocol: 'openrouter', urls: [`${base}/models/user`, `${base}/models`] };
    }
    return {
      protocol: 'openrouter',
      urls: ['https://openrouter.ai/api/v1/models/user', 'https://openrouter.ai/api/v1/models'],
    };
  }

  // OpenAI 兼容协议（覆盖 DeepSeek / OpenAI / Moonshot / Kimi / Zhipu / Qwen / xAI / Groq / Mistral / MiniMax 等）
  if (cleanOverride) {
    const primary = `${cleanOverride}/models`;
    const secondary = /\/v\d+$/i.test(cleanOverride) ? undefined : `${cleanOverride}/v1/models`;
    return { protocol: 'openai', urls: secondary ? [primary, secondary] : [primary] };
  }

  if (LIVE_MODELS_ENDPOINT_OVERRIDES[providerId]) {
    return { protocol: 'openai', urls: [LIVE_MODELS_ENDPOINT_OVERRIDES[providerId]] };
  }

  const fallbackBase = (builtinBaseUrl || '').trim().replace(/\/+$/, '');
  if (fallbackBase && !fallbackBase.includes('{')) {
    const primary = `${fallbackBase}/models`;
    const secondary = /\/v\d+$/i.test(fallbackBase) ? undefined : `${fallbackBase}/v1/models`;
    return { protocol: 'openai', urls: secondary ? [primary, secondary] : [primary] };
  }

  return { protocol: 'openai', urls: [] };
}

/** 解析各协议返回的原始 live `/models` 列表 */
interface RawLiveModelEntry {
  id: string;
  name: string;
  created?: number;
  contextWindow?: number;
  maxTokens?: number;
  input?: Array<'text' | 'image'>;
}

function parseLiveModelsPayload(
  protocol: 'anthropic' | 'google' | 'ollama' | 'openrouter' | 'openai',
  urlUsed: string,
  payload: unknown
): RawLiveModelEntry[] {
  if (!payload || typeof payload !== 'object') return [];
  const doc = payload as Record<string, unknown>;
  const results: RawLiveModelEntry[] = [];

  // 1. Ollama 原生 /api/tags 格式：{ models: [{ name: "qwen2.5-coder:14b", ... }] }
  if (protocol === 'ollama' && urlUsed.endsWith('/api/tags') && Array.isArray(doc.models)) {
    for (const item of doc.models) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const id = typeof m.name === 'string' ? m.name.trim() : typeof m.model === 'string' ? m.model.trim() : '';
      if (!id) continue;
      if (/(?:embed|bge-|nomic-embed|mxbai-embed)/i.test(id)) continue;
      results.push({
        id,
        name: id,
        contextWindow: extractLiveContextWindow(m),
        maxTokens: extractLiveMaxTokens(m),
        input: extractLiveInputModalities(m),
      });
    }
    return results;
  }

  // 2. Google Gemini `/v1beta/models` 格式：{ models: [{ name: "models/gemini-...", displayName, supportedGenerationMethods, inputTokenLimit, outputTokenLimit }] }
  if (protocol === 'google' && Array.isArray(doc.models)) {
    for (const item of doc.models) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const methods = Array.isArray(m.supportedGenerationMethods)
        ? (m.supportedGenerationMethods as unknown[]).map(String)
        : [];
      if (methods.length > 0 && !methods.includes('generateContent')) continue;
      const rawName = typeof m.name === 'string' ? m.name.trim() : '';
      const id = rawName.replace(/^models\//i, '');
      if (!id || NON_CHAT_MODEL_PATTERN.test(id)) continue;
      const displayName =
        typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
      results.push({
        id,
        name: displayName,
        contextWindow: extractLiveContextWindow(m),
        maxTokens: extractLiveMaxTokens(m),
        input: extractLiveInputModalities(m) || ['text', 'image'],
      });
    }
    return results;
  }

  // 3. Anthropic / OpenAI / OpenRouter / Ollama `/v1/models` 标准 `{ data: [...] }`（兼容顶层数组或 `models` 数组）
  const rawList = Array.isArray(doc.data)
    ? doc.data
    : Array.isArray(doc.models)
      ? doc.models
      : Array.isArray(payload)
        ? payload
        : [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const m = item as Record<string, unknown>;
    const id = typeof m.id === 'string' ? m.id.trim() : '';
    if (!id) continue;
    // 本地 Ollama 保留用户实际安装的模型（仅跳过明确 embed 模型）；云端过滤非对话类模型
    if (protocol === 'ollama') {
      if (/(?:embed|bge-|nomic-embed|mxbai-embed)/i.test(id)) continue;
    } else if (NON_CHAT_MODEL_PATTERN.test(id)) {
      continue;
    }

    const displayName =
      typeof m.display_name === 'string' && m.display_name.trim()
        ? m.display_name.trim()
        : typeof m.name === 'string' && m.name.trim()
          ? m.name.trim()
          : prettifyModelName(id);

    let created: number | undefined;
    if (typeof m.created === 'number') {
      created = m.created;
    } else if (typeof m.created_at === 'string') {
      const parsedTs = Date.parse(m.created_at);
      if (!Number.isNaN(parsedTs)) created = Math.floor(parsedTs / 1000);
    }

    results.push({
      id,
      name: displayName,
      created,
      contextWindow: extractLiveContextWindow(m),
      maxTokens: extractLiveMaxTokens(m),
      input: extractLiveInputModalities(m),
    });
  }

  return results;
}

/**
 * 安全向原生 `<agent-dir>/models.json` 添加或移除指定提供商的自定义/新发现模型
 * 严格遵守 Pi `provider-composer.js` 规则：
 *   - 绝不覆盖 Pi 内置目录已有的模型 ID（保留完整 thinkingLevelMap / cost / compat）；
 *   - 删除最后一个自定义模型时自动清理空 provider 对象，避免触发 Pi schema 校验报错。
 */
export async function updateProviderCustomModels(
  providerId: string,
  action: 'add' | 'remove',
  model: {
    id: string;
    name?: string;
    contextWindow?: number;
    maxTokens?: number;
    reasoning?: boolean;
    input?: Array<'text' | 'image'>;
    baseUrl?: string;
    manualContextWindow?: boolean;
  }
): Promise<{ success: boolean; customModelIds: string[]; error?: string }> {
  const cleanProvider = (providerId || '').trim();
  const cleanModelId = (model?.id || '').trim();
  if (!cleanProvider || !cleanModelId) {
    return { success: false, customModelIds: [], error: '提供商 ID 与模型 ID 均不能为空' };
  }

  let validatedExplicitCtx: number | undefined;
  let validatedExplicitMax: number | undefined;
  if (action === 'add') {
    if (model.contextWindow !== undefined) {
      validatedExplicitCtx = normalizeValidContextWindow(model.contextWindow);
      if (validatedExplicitCtx === undefined) {
        return {
          success: false,
          customModelIds: [],
          error:
            '上下文窗口大小需在 1,024 ~ 100,000,000 tokens 之间（单位为完整 Token 数，例如 128K 请填 128000）',
        };
      }
    }
    if (model.maxTokens !== undefined) {
      validatedExplicitMax = normalizeValidMaxTokens(model.maxTokens);
      if (validatedExplicitMax === undefined) {
        return {
          success: false,
          customModelIds: [],
          error: '最大输出上限需在 64 ~ 100,000,000 tokens 之间',
        };
      }
    }
  }

  return withModelsJsonLock(async () => {
    try {
      const agentDir = resolvePiAgentDir();
      const modelsPath = path.join(agentDir, 'models.json');

      if (action === 'add') {
        const explicitCtx = validatedExplicitCtx;
        const explicitMax = validatedExplicitMax;

        // 先完成异步目录与第 3 级公开规格库探测，再紧邻落盘处同步读取最新 models.json，杜绝跨 await 脏快照覆盖
        const [previews, isBuiltin, upstreamSpec] = await Promise.all([
          getProviderCatalogPreviews(),
          isBuiltinPiProvider(cleanProvider),
          !explicitCtx
            ? lookupUpstreamRegistrySpecs(cleanProvider, cleanModelId)
            : Promise.resolve(undefined),
        ]);

        const modelsDoc = readJsonObjectSafe(modelsPath);
        const providers =
          modelsDoc.providers && typeof modelsDoc.providers === 'object' && !Array.isArray(modelsDoc.providers)
            ? ({ ...(modelsDoc.providers as Record<string, unknown>) } as Record<string, Record<string, unknown>>)
            : {};
        const existingProv =
          providers[cleanProvider] && typeof providers[cleanProvider] === 'object'
            ? { ...providers[cleanProvider] }
            : {};
        const existingList = Array.isArray(existingProv.models)
          ? ([...existingProv.models] as Array<Record<string, unknown>>)
          : [];

        const preview = previews[cleanProvider];
        const alreadyBuiltinOrCloud = preview?.models.some(
          (m) => m.id === cleanModelId && m.source !== 'custom'
        );

        if (alreadyBuiltinOrCloud) {
          const customIds = existingList
            .map((m) => (typeof m.id === 'string' ? m.id : ''))
            .filter(Boolean);
          return { success: true, customModelIds: customIds };
        }

        const existingIdx = existingList.findIndex((m) => m && m.id === cleanModelId);
        if (existingIdx >= 0) {
          // 第 4 级：支持对已存在的自定义模型更新 contextWindow / maxTokens，并尊重/记录 contextWindowManual
          const updatedEntry: Record<string, unknown> = { ...existingList[existingIdx] };
          if (typeof model.name === 'string' && model.name.trim()) {
            updatedEntry.name = model.name.trim();
          }
          if (typeof model.reasoning === 'boolean') {
            updatedEntry.reasoning = model.reasoning;
          }
          const normalizedInput = normalizeModelInput(model.input);
          if (normalizedInput) {
            updatedEntry.input = normalizedInput;
          }

          if (explicitCtx) {
            if (model.manualContextWindow === true) {
              updatedEntry.contextWindow = explicitCtx;
              updatedEntry.contextWindowManual = true;
            } else if (updatedEntry.contextWindowManual !== true) {
              updatedEntry.contextWindow = explicitCtx;
            }
          } else if (
            normalizeValidContextWindow(updatedEntry.contextWindow) === undefined &&
            updatedEntry.contextWindowManual !== true &&
            upstreamSpec?.contextWindow
          ) {
            updatedEntry.contextWindow = upstreamSpec.contextWindow;
          }

          if (explicitMax) {
            updatedEntry.maxTokens = explicitMax;
          } else if (
            normalizeValidMaxTokens(updatedEntry.maxTokens) === undefined &&
            upstreamSpec?.maxTokens
          ) {
            updatedEntry.maxTokens = upstreamSpec.maxTokens;
          }

          existingList[existingIdx] = updatedEntry;
        } else {
          const resolvedInput =
            normalizeModelInput(model.input) ||
            upstreamSpec?.input ||
            inferModelInputModalities(cleanProvider, cleanModelId, model.name);
          const resolvedCtx = explicitCtx || upstreamSpec?.contextWindow;
          const resolvedMax = explicitMax || upstreamSpec?.maxTokens;
          const entry: Record<string, unknown> = {
            id: cleanModelId,
            name: (model.name || '').trim() || prettifyModelName(cleanModelId),
            reasoning:
              typeof model.reasoning === 'boolean'
                ? model.reasoning
                : inferModelReasoning(cleanModelId, model.name),
            input: resolvedInput,
          };
          if (resolvedCtx) {
            entry.contextWindow = resolvedCtx;
            if (explicitCtx && model.manualContextWindow === true) {
              entry.contextWindowManual = true;
            }
          }
          if (resolvedMax) {
            entry.maxTokens = resolvedMax;
          }
          existingList.push(entry);
        }

        // 对于非内置本地提供商（如 ollama），补齐 Pi 要求的 baseUrl / api / apiKey
        if (!isBuiltin) {
          if (!existingProv.baseUrl) {
            existingProv.baseUrl = (model.baseUrl || 'http://127.0.0.1:11434/v1').trim();
          }
          if (!existingProv.api) {
            existingProv.api = 'openai-completions';
          }
          if (!existingProv.apiKey) {
            existingProv.apiKey = cleanProvider === 'ollama' ? 'ollama' : 'local';
          }
        }

        existingProv.models = existingList;
        providers[cleanProvider] = existingProv;
        if (!modelsDoc.$schema) {
          modelsDoc.$schema = 'https://pi.dev/schemas/models.schema.json';
        }
        modelsDoc.providers = providers;
        writeJsonObjectAtomic(modelsPath, modelsDoc);

        return {
          success: true,
          customModelIds: existingList
            .map((m) => (typeof m.id === 'string' ? m.id : ''))
            .filter(Boolean),
        };
      }

      // action === 'remove'
      const modelsDoc = readJsonObjectSafe(modelsPath);
      const providers =
        modelsDoc.providers && typeof modelsDoc.providers === 'object' && !Array.isArray(modelsDoc.providers)
          ? ({ ...(modelsDoc.providers as Record<string, unknown>) } as Record<string, Record<string, unknown>>)
          : {};
      const existingProv =
        providers[cleanProvider] && typeof providers[cleanProvider] === 'object'
          ? { ...providers[cleanProvider] }
          : {};
      const existingList = Array.isArray(existingProv.models)
        ? ([...existingProv.models] as Array<Record<string, unknown>>)
        : [];

      const nextList = existingList.filter((m) => !m || m.id !== cleanModelId);
      if (nextList.length > 0) {
        existingProv.models = nextList;
        providers[cleanProvider] = existingProv;
      } else {
        delete existingProv.models;
        // 若删除 models 后该 provider 不再包含任何其他配置字段，则一并删除避免 Pi 报 schema 错误
        const remainingMeaningfulKeys = Object.keys(existingProv).filter((k) =>
          ['baseUrl', 'apiKey', 'headers', 'compat', 'modelOverrides', 'oauth', 'authHeader'].includes(k)
        );
        if (remainingMeaningfulKeys.length === 0) {
          delete providers[cleanProvider];
        } else {
          providers[cleanProvider] = existingProv;
        }
      }

      modelsDoc.providers = providers;
      writeJsonObjectAtomic(modelsPath, modelsDoc);

      return {
        success: true,
        customModelIds: nextList
          .map((m) => (typeof m.id === 'string' ? m.id : ''))
          .filter(Boolean),
      };
    } catch (err) {
      return {
        success: false,
        customModelIds: [],
        error: `更新原生 models.json 失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  });
}

/**
 * 批量追加新发现模型并安全回填存量自定义模型 `contextWindow` / `maxTokens` 到 `<agent-dir>/models.json`
 * （全程由 `withModelsJsonLock` 串行锁与 `writeJsonObjectAtomic` 原子写保护，严守 `contextWindowManual: true` 用户手动值不覆盖）
 */
async function appendNewModelsToModelsJson(
  providerId: string,
  modelsToSync: LiveDiscoveredModel[],
  baseUrlOverride?: string,
  options: { allowAddNew?: boolean; allowBackfillExisting?: boolean } = {}
): Promise<string[]> {
  const cleanProvider = (providerId || '').trim();
  if (!cleanProvider || modelsToSync.length === 0) return [];

  const allowAddNew = options.allowAddNew !== false;
  const allowBackfillExisting = options.allowBackfillExisting !== false;

  return withModelsJsonLock(async () => {
    try {
      const [previews, isBuiltin] = await Promise.all([
        getProviderCatalogPreviews(),
        isBuiltinPiProvider(cleanProvider),
      ]);
      const builtinOrCloudIds = new Set(
        (previews[cleanProvider]?.models || [])
          .filter((m) => m.source !== 'custom')
          .map((m) => m.id)
      );

      const agentDir = resolvePiAgentDir();
      const modelsPath = path.join(agentDir, 'models.json');
      const modelsDoc = readJsonObjectSafe(modelsPath);
      const providers =
        modelsDoc.providers && typeof modelsDoc.providers === 'object' && !Array.isArray(modelsDoc.providers)
          ? ({ ...(modelsDoc.providers as Record<string, unknown>) } as Record<string, Record<string, unknown>>)
          : {};
      const existingProv =
        providers[cleanProvider] && typeof providers[cleanProvider] === 'object'
          ? { ...providers[cleanProvider] }
          : {};
      const existingList = Array.isArray(existingProv.models)
        ? ([...existingProv.models] as Array<Record<string, unknown>>)
        : [];

      const existingIdxById = new Map<string, number>();
      for (let i = 0; i < existingList.length; i++) {
        const item = existingList[i];
        if (item && typeof item.id === 'string' && item.id.trim()) {
          existingIdxById.set(item.id.trim(), i);
        }
      }

      const addedIds: string[] = [];
      let backfilled = false;

      for (const m of modelsToSync) {
        const cleanId = (m.id || '').trim();
        if (!cleanId) continue;

        const existingIdx = existingIdxById.get(cleanId);
        if (existingIdx !== undefined) {
          if (!allowBackfillExisting) continue;
          const prevEntry = existingList[existingIdx];
          if (!prevEntry || typeof prevEntry !== 'object') continue;
          const nextEntry: Record<string, unknown> = { ...prevEntry };
          let entryChanged = false;

          // 若未标记 contextWindowManual: true，当缺少 contextWindow 或上游新发现了更精确值时安全回填更新
          const nextValidCtx = normalizeValidContextWindow(m.contextWindow);
          if (
            nextEntry.contextWindowManual !== true &&
            nextValidCtx !== undefined &&
            nextEntry.contextWindow !== nextValidCtx
          ) {
            nextEntry.contextWindow = nextValidCtx;
            entryChanged = true;
          }
          const nextValidMax = normalizeValidMaxTokens(m.maxTokens);
          if (
            nextValidMax !== undefined &&
            (normalizeValidMaxTokens(nextEntry.maxTokens) === undefined ||
              (nextEntry.contextWindowManual !== true && nextEntry.maxTokens !== nextValidMax))
          ) {
            nextEntry.maxTokens = nextValidMax;
            entryChanged = true;
          }

          if (entryChanged) {
            existingList[existingIdx] = nextEntry;
            backfilled = true;
          }
          continue;
        }

        if (!allowAddNew || builtinOrCloudIds.has(cleanId)) {
          continue;
        }

        const resolvedInput =
          normalizeModelInput(m.input) ||
          inferModelInputModalities(cleanProvider, cleanId, m.name);
        const entry: Record<string, unknown> = {
          id: cleanId,
          name: (m.name || '').trim() || prettifyModelName(cleanId),
          reasoning:
            typeof m.reasoning === 'boolean'
              ? m.reasoning
              : inferModelReasoning(cleanId, m.name),
          input: resolvedInput,
        };
        const validNewCtx = normalizeValidContextWindow(m.contextWindow);
        if (validNewCtx !== undefined) {
          entry.contextWindow = validNewCtx;
        }
        const validNewMax = normalizeValidMaxTokens(m.maxTokens);
        if (validNewMax !== undefined) {
          entry.maxTokens = validNewMax;
        }
        existingIdxById.set(cleanId, existingList.length);
        existingList.push(entry);
        addedIds.push(cleanId);
      }

      if (addedIds.length === 0 && !backfilled) {
        return [];
      }

      if (!isBuiltin) {
        if (!existingProv.baseUrl) {
          existingProv.baseUrl = (baseUrlOverride || 'http://127.0.0.1:11434/v1').trim();
        }
        if (!existingProv.api) {
          existingProv.api = 'openai-completions';
        }
        if (!existingProv.apiKey) {
          existingProv.apiKey = cleanProvider === 'ollama' ? 'ollama' : 'local';
        }
      }

      existingProv.models = existingList;
      providers[cleanProvider] = existingProv;
      if (!modelsDoc.$schema) {
        modelsDoc.$schema = 'https://pi.dev/schemas/models.schema.json';
      }
      modelsDoc.providers = providers;
      writeJsonObjectAtomic(modelsPath, modelsDoc);
      return addedIds;
    } catch {
      return [];
    }
  });
}

/** 对缺少第 1/2 级 contextWindow 的模型统一走第 3 级公开规格库补全 */
async function enrichDiscoveredModelsFromUpstream(
  providerId: string,
  models: LiveDiscoveredModel[],
  customRecordMap: Map<string, CustomModelRecord>
): Promise<LiveDiscoveredModel[]> {
  let needsRegistryLookup = false;
  for (const m of models) {
    const customRec = customRecordMap.get(m.id);
    if (customRec?.contextWindowManual && customRec.contextWindow) {
      continue;
    }
    if (!m.contextWindow) {
      needsRegistryLookup = true;
      break;
    }
  }

  if (needsRegistryLookup) {
    await ensureFreshUpstreamSpecsCache().catch(() => null);
  }

  for (const m of models) {
    const customRec = customRecordMap.get(m.id);
    const manualValidCtx = customRec?.contextWindowManual
      ? normalizeValidContextWindow(customRec.contextWindow)
      : undefined;
    if (manualValidCtx !== undefined) {
      m.contextWindow = manualValidCtx;
      m.contextWindowSource = 'custom_manual';
      const manualValidMax = normalizeValidMaxTokens(customRec?.maxTokens);
      if (!m.maxTokens && manualValidMax !== undefined) {
        m.maxTokens = manualValidMax;
      }
      continue;
    }

    const currentValidCtx = normalizeValidContextWindow(m.contextWindow);
    if (currentValidCtx === undefined) {
      m.contextWindow = undefined;
      const upstream = await lookupUpstreamRegistrySpecs(providerId, m.id);
      if (upstream?.contextWindow) {
        m.contextWindow = upstream.contextWindow;
        m.contextWindowSource = 'upstream_registry';
      } else if (customRec?.contextWindow) {
        m.contextWindow = customRec.contextWindow;
        m.contextWindowSource = customRec.contextWindowSource || 'live_api';
      } else {
        m.contextWindowSource = 'default_fallback';
      }
      if (normalizeValidMaxTokens(m.maxTokens) === undefined && upstream?.maxTokens) {
        m.maxTokens = upstream.maxTokens;
      }
      if ((!m.input || m.input.length === 1) && upstream?.input?.includes('image')) {
        m.input = upstream.input;
      }
    } else {
      m.contextWindow = currentValidCtx;
      if (!m.contextWindowSource) {
        m.contextWindowSource = m.inBuiltinCatalog ? 'pi_catalog' : 'live_api';
      }
    }
  }

  return models;
}

/**
 * 对指定提供商执行“全动态拉取最新模型”：
 *   1. 先运行 Pi 原生 `pi update --models` 刷新 pi.dev 云端最新目录与 OpenRouter 个性化列表；
 *   2. 对支持直接 `/models` 探测的 API Key / 本地端点厂商，在主进程安全直连厂商官方接口拉取实时在线模型表；
 *   3. 自动与 Pi 内置+云端目录比对，标记最新上线但 Pi 尚未收录的模型；
 *   4. 对模型集精简的直连厂商（DeepSeek / Moonshot / Kimi / GLM / Qwen / xAI / Groq / MiniMax / Ollama）
 *      或新发现数量 ≤ 6 的任意厂商，自动将新模型安全追加写入原生 `models.json`（绝不覆盖内置模型元数据）。
 */
export async function fetchProviderLiveModels(
  providerId: string,
  options: { baseUrlOverride?: string; autoSync?: boolean; skipPiCatalogUpdate?: boolean } = {}
): Promise<FetchProviderModelsResult> {
  const cleanId = (providerId || '').trim();
  if (!cleanId) {
    return {
      success: false,
      providerId: '',
      source: 'pi_catalog',
      models: [],
      autoSyncedIds: [],
      message: '提供商标识不能为空',
      error: '提供商标识不能为空',
    };
  }

  const agentDir = resolvePiAgentDir();

  // 步骤 1：先触发 Pi 原生云端目录刷新（除非调用方刚执行过）
  if (!options.skipPiCatalogUpdate && cleanId !== 'ollama') {
    await refreshPiModelCatalog().catch(() => null);
  }

  const builtinMap = await loadPiBuiltinCatalogMap();
  const customCfgMap = readCustomModelsJsonMap(agentDir);
  const customRecordMap = new Map<string, CustomModelRecord>();
  for (const cm of customCfgMap[cleanId]?.models || []) {
    customRecordMap.set(cm.id, cm);
  }

  const previews = await getProviderCatalogPreviews();
  const currentPreview = previews[cleanId];
  const builtinOrCloudMap = new Map<string, ProviderModelSummary>();
  const customIdSet = new Set<string>(currentPreview?.customModelIds || []);

  if (currentPreview) {
    for (const m of currentPreview.models) {
      if (m.source !== 'custom') {
        builtinOrCloudMap.set(m.id, m);
      }
    }
  }

  const buildCatalogFallbackModels = async (): Promise<LiveDiscoveredModel[]> => {
    const baseModels: LiveDiscoveredModel[] = (currentPreview?.models || []).map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      contextWindowSource:
        m.contextWindowSource ||
        (m.contextWindow
          ? m.source !== 'custom'
            ? 'pi_catalog'
            : 'live_api'
          : undefined),
      reasoning: m.reasoning,
      input: m.input || inferModelInputModalities(cleanId, m.id, m.name),
      inBuiltinCatalog: m.source !== 'custom',
      inCustomModelsJson: customIdSet.has(m.id),
      isNew: false,
    }));

    await enrichDiscoveredModelsFromUpstream(cleanId, baseModels, customRecordMap);

    if (options.autoSync !== false) {
      const backfillTargets = baseModels.filter(
        (m) => m.inCustomModelsJson && (m.contextWindow || m.maxTokens)
      );
      if (backfillTargets.length > 0) {
        await appendNewModelsToModelsJson(
          cleanId,
          backfillTargets,
          options.baseUrlOverride?.trim() || customCfgMap[cleanId]?.baseUrl,
          { allowAddNew: false, allowBackfillExisting: true }
        );
      }
    }

    return baseModels;
  };

  // 纯 OAuth / 订阅托管厂商：直接返回刚刚通过 `pi update --models` 刷新完毕的 Pi 云端目录
  if (OAUTH_CATALOG_ONLY_PROVIDERS.has(cleanId)) {
    const models = await buildCatalogFallbackModels();
    return {
      success: true,
      providerId: cleanId,
      source: 'pi_catalog',
      models,
      autoSyncedIds: [],
      message: `已同步 Pi 云端最新目录，共 ${models.length} 个可用模型`,
    };
  }

  // 步骤 2：读取主进程凭证与自定义 baseUrl，直连厂商官方 `/models` 接口
  const effectiveBaseUrl = options.baseUrlOverride?.trim() || customCfgMap[cleanId]?.baseUrl;
  const builtinInfo = builtinMap.get(cleanId);
  const secretKey = cleanId === 'ollama' ? 'ollama' : resolveProviderSecretKey(cleanId, agentDir);

  const { protocol, urls } = resolveModelsEndpointUrls(
    cleanId,
    effectiveBaseUrl,
    builtinInfo?.baseUrl
  );

  // 若无 API Key（例如用户未配置该厂商，或使用 `!command` 动态密钥），平滑回退展示 Pi 云端最新目录
  if ((!secretKey && cleanId !== 'ollama') || urls.length === 0) {
    const fallbackModels = await buildCatalogFallbackModels();
    return {
      success: true,
      providerId: cleanId,
      source: 'pi_catalog',
      models: fallbackModels,
      autoSyncedIds: [],
      message: secretKey
        ? `已刷新 Pi 云端目录（共 ${fallbackModels.length} 个模型）`
        : `未检测到可用 API Key，已展示 Pi 官方目录（共 ${fallbackModels.length} 个模型）`,
    };
  }

  // 构建对应协议的鉴权请求头（仅存在于主进程本次 HTTP 请求内）
  const headers: Record<string, string> = {};
  if (protocol === 'anthropic' && secretKey) {
    headers['x-api-key'] = secretKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (protocol === 'google' && secretKey) {
    headers['x-goog-api-key'] = secretKey;
  } else if (protocol !== 'ollama' && secretKey) {
    headers.Authorization = `Bearer ${secretKey}`;
  }

  let liveEntries: RawLiveModelEntry[] = [];
  let liveSuccess = false;
  let lastError = '';
  let usedLiveUrl = '';

  for (const url of urls) {
    const resp = await fetchJsonWithTimeout(url, headers, cleanId === 'ollama' ? 4000 : 8500);
    if (resp.ok && resp.data) {
      const parsed = parseLiveModelsPayload(protocol, url, resp.data);
      if (parsed.length > 0) {
        liveEntries = parsed;
        liveSuccess = true;
        usedLiveUrl = url;
        break;
      } else if (protocol === 'ollama') {
        liveEntries = [];
        liveSuccess = true;
        usedLiveUrl = url;
        break;
      }
    } else if (resp.error) {
      lastError = resp.error;
    }
  }

  // 如果直连厂商 /models 失败（例如部分 Anthropic 兼容端点未开放 /models 或网络抖动），优雅回退 Pi 云端目录
  if (!liveSuccess) {
    if (cleanId === 'ollama') {
      return {
        success: false,
        providerId: cleanId,
        source: 'live_api',
        models: [],
        autoSyncedIds: [],
        message: `无法连接本地服务（${effectiveBaseUrl || 'http://127.0.0.1:11434/v1'}），请确认 Ollama / llama.cpp 已启动`,
        error: lastError || '本地推理服务未响应',
      };
    }

    const fallbackModels = await buildCatalogFallbackModels();
    return {
      success: fallbackModels.length > 0,
      providerId: cleanId,
      source: 'pi_catalog',
      models: fallbackModels,
      autoSyncedIds: [],
      message:
        fallbackModels.length > 0
          ? `厂商实时接口暂未返回列表（${lastError || '不支持'}），已同步 Pi 云端目录共 ${fallbackModels.length} 个模型`
          : `拉取模型失败：${lastError || '请检查网络与 API Key 是否有效'}`,
      error: fallbackModels.length > 0 ? undefined : lastError || '请求失败',
    };
  }

  // 本地 Ollama 第 1 级增强：并发（上限 4，单请求 2500ms 超时）请求 POST /api/show 提取真实 GGUF context_length / num_ctx
  if (protocol === 'ollama' && liveEntries.length > 0) {
    await enrichOllamaEntriesWithShow(liveEntries, effectiveBaseUrl || usedLiveUrl);
  }

  // 步骤 3：合并 live API 实时模型与 Pi 原生内置/云端元数据（第 1 级实时值严格优先于第 2 级内置旧表！）
  const liveById = new Map<string, LiveDiscoveredModel>();
  for (const raw of liveEntries) {
    const known = builtinOrCloudMap.get(raw.id);
    const inCustom = customIdSet.has(raw.id);
    const inBuiltin = Boolean(known);
    const resolvedCtx = raw.contextWindow || known?.contextWindow;
    const resolvedSource: ContextWindowSource | undefined = raw.contextWindow
      ? 'live_api'
      : known?.contextWindow
        ? 'pi_catalog'
        : undefined;

    liveById.set(raw.id, {
      id: raw.id,
      name: known?.name || raw.name || prettifyModelName(raw.id),
      created: raw.created,
      contextWindow: resolvedCtx,
      maxTokens: raw.maxTokens || known?.maxTokens,
      contextWindowSource: resolvedSource,
      reasoning:
        known?.reasoning !== undefined ? known.reasoning : inferModelReasoning(raw.id, raw.name),
      input:
        raw.input ||
        known?.input ||
        inferModelInputModalities(cleanId, raw.id, raw.name),
      inBuiltinCatalog: inBuiltin,
      inCustomModelsJson: inCustom,
      isNew: !inBuiltin && !inCustom,
    });
  }

  // 将 Pi 目录中已有但未出现在本次 live 响应中的自定义模型也保留可见（如用户手动添加的测试 ID）
  if (currentPreview && cleanId !== 'ollama') {
    for (const m of currentPreview.models) {
      if (!liveById.has(m.id)) {
        liveById.set(m.id, {
          id: m.id,
          name: m.name,
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
          contextWindowSource:
            m.contextWindowSource ||
            (m.contextWindow
              ? m.source !== 'custom'
                ? 'pi_catalog'
                : 'live_api'
              : undefined),
          reasoning: m.reasoning,
          input: m.input || inferModelInputModalities(cleanId, m.id, m.name),
          inBuiltinCatalog: m.source !== 'custom',
          inCustomModelsJson: customIdSet.has(m.id),
          isNew: false,
        });
      }
    }
  }

  // 第 3 级 & 第 4 级融合：对第 1/2 级仍缺 contextWindow 的模型走公开上游规格库补全，并保护 contextWindowManual 手动覆盖值
  const mergedList = [...liveById.values()];
  await enrichDiscoveredModelsFromUpstream(cleanId, mergedList, customRecordMap);

  const sortedLive = sortModelsNewestFirst(mergedList, cleanId);
  const newlyDiscovered = sortedLive.filter((m) => m.isNew);

  // 步骤 4：智能安全自动同步新模型 + 安全回填已存自定义模型缺失/升级的 contextWindow 至原生 `models.json`
  let autoSyncedIds: string[] = [];
  const shouldAutoAddNew =
    options.autoSync !== false &&
    newlyDiscovered.length > 0 &&
    (AUTO_SYNC_DIRECT_PROVIDERS.has(cleanId) || newlyDiscovered.length <= 6);

  if (options.autoSync !== false) {
    const newCandidates = shouldAutoAddNew ? newlyDiscovered.slice(0, 12) : [];
    const existingBackfillCandidates = sortedLive.filter(
      (m) => m.inCustomModelsJson && (m.contextWindow || m.maxTokens)
    );
    const syncPayload = [...newCandidates, ...existingBackfillCandidates];
    if (syncPayload.length > 0) {
      autoSyncedIds = await appendNewModelsToModelsJson(
        cleanId,
        syncPayload,
        effectiveBaseUrl,
        {
          allowAddNew: shouldAutoAddNew,
          allowBackfillExisting: true,
        }
      );
      const syncedSet = new Set(autoSyncedIds);
      for (const m of sortedLive) {
        if (syncedSet.has(m.id)) {
          m.inCustomModelsJson = true;
          m.isNew = false;
        }
      }
    }
  }

  const remainingNewCount = sortedLive.filter((m) => m.isNew).length;
  let message = '';
  if (cleanId === 'ollama') {
    message =
      liveEntries.length === 0
        ? '已连接本地服务，但暂未发现已下载的模型（可先运行 ollama pull）'
        : autoSyncedIds.length > 0
          ? `实时扫描到 ${liveEntries.length} 个本地模型，已自动同步 ${autoSyncedIds.length} 个新模型`
          : `实时扫描到 ${liveEntries.length} 个本地模型，均已就绪`;
  } else if (autoSyncedIds.length > 0) {
    message = `已直连厂商接口拉取 ${liveEntries.length} 个在线模型，自动新增 ${autoSyncedIds.length} 个最新模型`;
  } else if (remainingNewCount > 0) {
    message = `已直连厂商接口拉取 ${liveEntries.length} 个在线模型，发现 ${remainingNewCount} 个可按需启用的新模型`;
  } else {
    message = `已直连厂商实时接口校验，当前全部 ${liveEntries.length} 个在线模型均为最新版本`;
  }

  return {
    success: true,
    providerId: cleanId,
    source: 'hybrid',
    models: sortedLive,
    autoSyncedIds,
    message,
  };
}

export const syncProviderModelsLive = fetchProviderLiveModels;
