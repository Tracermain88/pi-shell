/**
 * ============================================================
 * 【模块说明】Pi v1.9.1 官方原生模型提供商静态目录（src/constants/providers.ts）
 * 【文件位置】src/constants/providers.ts
 * 【核心职责】
 *   1. 100% 严格依据本机安装的 @earendil-works/pi-coding-agent v1.9.1 官方文档：
 *      - docs/subscriptions.md（订阅套餐免按量付费直连）
 *      - docs/providers.md（官方 API Key 与 OAuth 认证映射）
 *      - docs/models.md（本地 Ollama / llama.cpp OpenAI 兼容端点规范）
 *   2. 绝不虚构任何非原生私有渠道，所有 `id` 与 `envVar` 均与 Pi 原生
 *      `<agent-dir>/auth.json`、`<agent-dir>/models.json` 及 `pi auth login <id>` 完全一致，
 *      保证在 Pi Shell 桌面端配置后，命令行 `pi` 也能 100% 无缝共享同一套凭证。
 * 【新手理解】
 *   这份清单决定了点击顶栏「设置 -> 模型与账号」后看到的所有精美提供商小卡片，
 *   按「订阅免按量」「API Key 直连」「本地私有模型」三大类清晰组织。
 * ============================================================
 */

import type { ProviderCatalogItem, ProviderCategory } from '../types/pi';

/** 本地 OpenAI 兼容推理服务（Ollama）默认 Base URL */
export const DEFAULT_LOCAL_ENDPOINT_URL = 'http://127.0.0.1:11434/v1';

/** 本地 OpenAI 兼容推理服务推荐默认模型 ID 示例 */
export const DEFAULT_LOCAL_MODEL_ID = 'qwen2.5-coder:14b';

/** 三大提供商分组的中文展示元数据（供设置中心分区标题或筛选胶囊复用） */
export const PROVIDER_CATEGORY_META: Record<
  ProviderCategory,
  { label: string; subtitle: string }
> = {
  subscription: {
    label: '订阅免按量 · 会员套餐直连',
    subtitle: '复用你已开通的 ChatGPT、Copilot、Google AI Ultra 或国产编程套餐额度，无需额外按 Token 计费',
  },
  api_key: {
    label: '官方 API Key · 按量直连与网关',
    subtitle: '直接填入各厂商官方平台签发的 API Key，凭证安全保存在本机原生 auth.json',
  },
  local: {
    label: '本地私有模型 · 离线免 Key',
    subtitle: '连接本机运行的 Ollama 或 llama.cpp OpenAI 兼容端点，配置直接写入原生 models.json',
  },
};

/**
 * Pi v1.9.1 原生支持的 18 家核心模型提供商目录
 */
export const NATIVE_PROVIDERS: ProviderCatalogItem[] = [
  // ============================================================
  // 1. subscription（订阅免按量付费 / 套餐直连）
  // ============================================================
  {
    id: 'openai-codex',
    name: 'OpenAI Codex (ChatGPT 订阅)',
    badge: 'OAuth 订阅',
    category: 'subscription',
    authMode: 'oauth',
    description: '复用 ChatGPT Plus / Pro / Go / Business 订阅内的 Codex 专属编程额度，免 API 按量计费。',
    featuredModels: ['GPT-5.4', 'Codex'],
    docHint: '点击登录后将在浏览器打开 OpenAI 官方授权页，登录已开通 ChatGPT 套餐的账号即可自动续期。',
  },
  {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    badge: 'OAuth 订阅',
    category: 'subscription',
    authMode: 'oauth',
    envVar: 'COPILOT_GITHUB_TOKEN',
    description: '直接使用个人或企业 GitHub Copilot 订阅计划包含的全部主力编程模型。',
    featuredModels: ['Claude Sonnet 4.5', 'GPT-5.4', 'Gemini 2.5 Pro'],
    docHint: '启动向导后，普通账号在 GitHub Enterprise 域名提示处直接回车留空，随后在浏览器输入设备码即可完成绑定。',
  },
  {
    id: 'google-ai-ultra',
    name: 'Google AI Ultra',
    badge: 'OAuth 订阅',
    category: 'subscription',
    authMode: 'oauth',
    description: '通过 Google AI Ultra 订阅计划畅享最新 Gemini 4 系列与高频编程月度配额。',
    featuredModels: ['Gemini 4 Hydrogen', 'Gemini 4 Neon', 'Gemini 3.5 Flash-Lite'],
    docHint: '使用开通了 Google AI Ultra 计划的 Google 账号完成浏览器授权（官方登录态有效期 7 天，到期重新登录即可）。',
  },
  {
    id: 'kimi-coding',
    name: 'Kimi Code 会员计划',
    badge: '订阅 / 套餐 Key',
    category: 'subscription',
    authMode: 'both',
    envVar: 'KIMI_API_KEY',
    description: '月之暗面专为高频研发打造的 Kimi Code 编程会员通道，支持设备码登录或会员专属 Key。',
    featuredModels: ['Kimi For Coding', 'Kimi K2.5'],
    docHint: '既可点击登录按钮获取设备码前往 kimi.com 绑定，也可直接粘贴 Kimi Code 会员页面生成的 API Key。',
  },
  {
    id: 'zai-coding-cn',
    name: '智谱 GLM Coding Plan (国内版)',
    badge: '套餐 Key',
    category: 'subscription',
    authMode: 'api_key',
    envVar: 'ZAI_CODING_CN_API_KEY',
    description: '智谱清言 / 开放平台国内站点推出的 GLM 编程包月套餐直连通道。',
    featuredModels: ['GLM-5', 'GLM-4.7'],
    docHint: '请填入智谱「GLM Coding Plan 编程套餐」专属 API Key（注意：普通按量付费 Key 不适用于套餐通道）。',
  },
  {
    id: 'qwen-token-plan-individual-cn',
    name: '通义千问 Token Plan (个人版)',
    badge: '套餐 Key',
    category: 'subscription',
    authMode: 'api_key',
    envVar: 'QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY',
    description: '阿里云百炼（Model Studio）国内站个人版 Token Plan 畅享包月编程计划。',
    featuredModels: ['Qwen3-Coder-Plus', 'Qwen-Max'],
    docHint: '请在阿里云百炼 Token Plan 控制台生成套餐专属 API Key（通常以 sk-sp- 开头，普通按量 Key 不通用）。',
  },
  {
    id: 'xai',
    name: 'xAI · SuperGrok / API',
    badge: '订阅 / API Key',
    category: 'subscription',
    authMode: 'both',
    envVar: 'XAI_API_KEY',
    description: '支持使用 SuperGrok 或 X Premium 会员账号免按量登录，亦兼容 xAI 官方 API Key。',
    featuredModels: ['Grok 4', 'Grok 3 Mini'],
    docHint: '持有 SuperGrok / X Premium 订阅可点击登录按钮通过 x.ai 设备码绑定；按量开发者可直接填入 XAI_API_KEY。',
  },

  // ============================================================
  // 2. api_key（官方 API Key 按量直连与网关）
  // ============================================================
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'ANTHROPIC_API_KEY',
    description: 'Anthropic 官方直连，提供业界标杆级复杂代码重构、长上下文理解与深度思考能力。',
    featuredModels: ['Claude Sonnet 4.5', 'Claude Opus 4.5'],
    docHint: '填入以 sk-ant- 开头的 Anthropic 官方密钥，亦支持前缀 !command 从系统密码库动态读取。',
  },
  {
    id: 'openai',
    name: 'OpenAI 官方 API',
    badge: 'API Key / 登录',
    category: 'api_key',
    authMode: 'both',
    envVar: 'OPENAI_API_KEY',
    description: 'OpenAI Responses 官方接口直连，同时支持使用 ChatGPT 订阅账号直接登录解锁 API 模型。',
    featuredModels: ['GPT-5.4', 'o3', 'o4-mini'],
    docHint: '可粘贴以 sk- 开头的 OpenAI Platform API Key，或点击登录按钮通过 ChatGPT 账号授权。',
  },
  {
    id: 'google',
    name: 'Google Gemini API',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'GEMINI_API_KEY',
    description: 'Google AI Studio 官方 Gemini 接口直连，具备百万级超大上下文窗口与原生多模态识图能力。',
    featuredModels: ['Gemini 2.5 Pro', 'Gemini 2.5 Flash'],
    docHint: '前往 Google AI Studio 创建并粘贴 GEMINI_API_KEY，按实际调用额度计费。',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 深度求索',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'DEEPSEEK_API_KEY',
    description: '高性价比国产旗舰代码与推理大模型官方 API 直连，原生支持深度思考流展示。',
    featuredModels: ['DeepSeek-V3', 'DeepSeek-R1'],
    docHint: '在 platform.deepseek.com 创建 API Key 后粘贴保存，即刻写入原生 auth.json。',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter 聚合网关',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'OPENROUTER_API_KEY',
    description: '一把密钥统一接入全球数百款前沿开源与闭源主力模型，Pi 会自动按密钥权限同步可用模型表。',
    featuredModels: ['Claude Sonnet 4.5', 'DeepSeek-R1', 'Qwen3-Coder'],
    docHint: '填入以 sk-or- 开头的 OpenRouter 密钥，保存后自动过滤并刷新该密钥可用的对话与多模态模型。',
  },
  {
    id: 'minimax-cn',
    name: 'MiniMax 稀宇科技 (国内版)',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'MINIMAX_CN_API_KEY',
    description: 'MiniMax 国内开放平台直连，提供超长上下文与高速流畅的代码生成体验。',
    featuredModels: ['MiniMax-M2.5', 'MiniMax-Text-01'],
    docHint: '请使用 MiniMax 国内开放平台（minimaxi.com）签发的 API Key。',
  },
  {
    id: 'moonshot',
    name: 'Moonshot 月之暗面',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'MOONSHOT_API_KEY',
    description: '月之暗面官方开放平台按量 API 直连，擅长长文档阅读、架构梳理与中英双语工程开发。',
    featuredModels: ['Kimi K2.5', 'moonshot-v1-128k'],
    docHint: '在 platform.moonshot.cn 控制台获取 API Key（若使用 Kimi Code 包月套餐请选上方 Kimi Code 卡片）。',
  },
  {
    id: 'groq',
    name: 'Groq 极速推理',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'GROQ_API_KEY',
    description: '基于 LPU 硬件加速的超低延迟开源大模型推理服务，适合秒级代码问答与快速脚本迭代。',
    featuredModels: ['Llama 3.3 70B', 'Qwen-QwQ-32B'],
    docHint: '在 console.groq.com 创建以 gsk_ 开头的 API Key 即可体验超高速流式输出。',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    badge: 'API Key',
    category: 'api_key',
    authMode: 'api_key',
    envVar: 'MISTRAL_API_KEY',
    description: '欧洲旗舰大模型厂商官方接口，Codestral 与 Mistral Large 对多语言代码补全表现优异。',
    featuredModels: ['Codestral', 'Mistral Large'],
    docHint: '填入 La Plateforme (console.mistral.ai) 签发的 MISTRAL_API_KEY。',
  },
  {
    id: 'radius',
    name: 'Earendil Radius 官方网关',
    badge: 'OAuth 网关',
    category: 'api_key',
    authMode: 'oauth',
    envVar: 'RADIUS_API_KEY',
    description: '由 Pi 核心团队 Earendil Works 打造的原生 AI 网关，内置团队治理、用量分析与产物分享。',
    featuredModels: ['Radius Managed Catalog'],
    docHint: '点击登录执行 `pi auth login radius` 完成官方授权，亦支持通过环境变量配置 RADIUS_API_KEY。',
  },

  // ============================================================
  // 3. local（本地私有模型免 Key）
  // ============================================================
  {
    id: 'ollama',
    name: 'Ollama / 本地兼容端点',
    badge: '本地免 Key',
    category: 'local',
    authMode: 'local',
    description: '零密钥直连本机 Ollama、llama.cpp、LM Studio 或 vLLM 等 OpenAI 兼容推理服务，数据 100% 不出本机。',
    featuredModels: ['qwen2.5-coder:14b', 'deepseek-r1:14b'],
    docHint: '按 Pi 官方 docs/models.md 规范自动写入 <agent-dir>/models.json，默认地址 http://127.0.0.1:11434/v1。',
  },
];
