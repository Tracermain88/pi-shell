/**
 * ============================================================
 * 【模块说明】Pi v1.9.1 原生 RPC 协议、模型账号与桌面壳子共享契约定义
 * 【文件位置】src/types/pi.ts
 * 【核心职责】
 *   1. 100% 对齐 @earendil-works/pi-coding-agent 官方文档：
 *      - docs/rpc.md & docs/rpc-commands.md（命令与状态）
 *      - docs/json.md（流式事件）
 *      - docs/message-types.md（消息与内容块）
 *      - docs/rpc-extension-ui.md（扩展弹窗与通知子协议）
 *      - docs/session-format.md（树状 JSONL 会话格式）
 *      - docs/providers.md & docs/subscriptions.md & docs/models.md（原生凭证与本地端点）
 *   2. 统一规范 Electron 主进程（preload.ts）暴露给 React 前端（window.piShell）的
 *      模型设置中心、Pi 内核一键更新、对话框文件/图片原生附件及 `@` 检索接口。
 * 【新手理解】
 *   这份文件是“React 桌面界面”与“Electron 主进程 / 后台 Pi 内核”之间的统一词典：
 *   前后端所有收发的 JSON 数据与 IPC 方法签名都严格按这里的字段名核对，确保零拼写错位。
 * ============================================================
 */

/** 模型描述对象（来自 get_state / get_available_models） */
export interface PiModel {
  /** 模型唯一标识符（如 claude-sonnet-4-5、gpt-5.4 等） */
  id: string;
  /** 模型人类可读显示名称 */
  name: string;
  /** 底层协议类型（如 anthropic-messages、openai-responses、openai-completions 等） */
  api: string;
  /** 所属原生提供商 ID（如 anthropic、openai-codex、deepseek 等） */
  provider: string;
  /** 自定义或代理端点 URL（可选） */
  baseUrl?: string;
  /** 是否支持原生思考推理（thinking / reasoning） */
  reasoning?: boolean;
  /** 最大上下文窗口 Token 数 */
  contextWindow?: number;
  /** 单次回复最大输出 Token 数 */
  maxTokens?: number;
}

/** Pi 原生思考强度等级 */
export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** 会话当前运行状态（来自 get_state） */
export interface PiSessionState {
  /** 当前选中的活动模型（若尚未配置任何模型账号则可能为空） */
  model?: PiModel;
  /** 当前思考深度等级 */
  thinkingLevel: PiThinkingLevel;
  /** 是否正处于大模型流式生成或工具执行中 */
  isStreaming: boolean;
  /** 是否正在执行上下文压缩（/compact） */
  isCompacting: boolean;
  /** 运行中插话（Steer）投递模式 */
  steeringMode: 'all' | 'one-at-a-time';
  /** 运行后排队（FollowUp）投递模式 */
  followUpMode: 'all' | 'one-at-a-time';
  /** 当前会话对应的磁盘原生 .jsonl 文件绝对路径 */
  sessionFile?: string;
  /** 当前会话唯一 ID */
  sessionId: string;
  /** 用户通过 /name 或界面设置的会话自定义名称 */
  sessionName?: string;
  /** 是否开启上下文自动压缩 */
  autoCompactionEnabled: boolean;
  /** 当前会话已落盘的消息总数 */
  messageCount: number;
  /** 当前排队等待投递的消息数量 */
  pendingMessageCount: number;
}

/** 会话 Token 与上下文窗口统计（来自 get_session_stats） */
export interface PiSessionStats {
  /** 会话文件路径 */
  sessionFile?: string;
  /** 会话唯一 ID */
  sessionId: string;
  /** 用户发送消息条数 */
  userMessages: number;
  /** AI 助手回复条数 */
  assistantMessages: number;
  /** 工具调用总次数 */
  toolCalls: number;
  /** 工具返回结果条数 */
  toolResults: number;
  /** 总消息条数 */
  totalMessages: number;
  /** 累计 Token 消耗明细 */
  tokens: {
    /** 输入 Token 数 */
    input: number;
    /** 输出 Token 数 */
    output: number;
    /** 命中缓存读取 Token 数 */
    cacheRead: number;
    /** 写入缓存 Token 数 */
    cacheWrite: number;
    /** 合计总 Token 数 */
    total: number;
  };
  /** 按模型目录单价估算的累计费用（美元，订阅或免费模型通常为 0） */
  cost: number;
  /** 当前活动上下文窗口占用情况 */
  contextUsage?: {
    /** 当前上下文已用 Token 数 */
    tokens: number | null;
    /** 当前模型上下文窗口上限 */
    contextWindow: number;
    /** 上下文占用百分比（0~100） */
    percent: number | null;
  };
}

/** 可发现的原生斜杠命令 / Skills / 扩展命令（来自 get_commands） */
export interface PiSlashCommand {
  /** 命令名称（不含前导斜杠或含斜杠，取决于返回项） */
  name: string;
  /** 命令用途简述 */
  description?: string;
  /** 命令来源（builtin / skill / extension / prompt 等） */
  source?: string;
}

/** 图片附件内容块（原样透传给 Pi RPC 的 prompt / steer / follow_up 的 images 数组） */
export interface PiImageContent {
  /** 固定内容块类型标识：图片 */
  type: 'image';
  /** 纯 Base64 编码字符串（不含 data:image/...;base64, 前缀） */
  data: string;
  /** 图片 MIME 类型（如 image/png、image/jpeg、image/webp） */
  mimeType: string;
}

/** 文本内容块 */
export interface PiTextContent {
  /** 固定内容块类型标识：文本 */
  type: 'text';
  /** 文本正文内容 */
  text: string;
  /** 厂商透传的文本签名元数据（不透明字段） */
  textSignature?: string;
}

/** 思考过程内容块 */
export interface PiThinkingContent {
  /** 固定内容块类型标识：思考推理流 */
  type: 'thinking';
  /** 思考过程文本 */
  thinking: string;
  /** 厂商透传的思考签名/加密载荷（部分模型隐藏明文思考时仅保留此字段） */
  thinkingSignature?: string;
  /** 是否被模型厂商安全折叠脱敏 */
  redacted?: boolean;
}

/** 工具调用内容块（Pi 原生 4 工具 read/write/edit/bash 或扩展/MCP 工具） */
export interface PiToolCallContent {
  /** 固定内容块类型标识：工具调用 */
  type: 'toolCall';
  /** 本次工具调用唯一 ID（用于关联 toolResult） */
  id: string;
  /** 工具名称（如 read、write、edit、bash 等） */
  name: string;
  /** 模型传入的工具参数字典 */
  arguments: Record<string, unknown>;
  /** 厂商透传的思考签名元数据 */
  thoughtSignature?: string;
  /** 工具所属命名空间（如动态加载工具的 OpenAI Responses namespace） */
  namespace?: string;
}

/** 单次模型调用或嵌套工具调用的费用明细（美元） */
export interface PiUsageCost {
  /** 输入 Token 费用 */
  input: number;
  /** 输出 Token 费用 */
  output: number;
  /** 缓存命中读取费用 */
  cacheRead: number;
  /** 缓存写入费用 */
  cacheWrite: number;
  /** 本次总费用 */
  total: number;
  /** 总费用是否由厂商接口直接上报 */
  totalFromProvider?: boolean;
}

/**
 * Pi 原生 Token 用量与计费对象（严格对齐 docs/message-types.md）
 * 【红线提醒】当 `reasoning` 存在时，它已经包含在 `output` 中，严禁再次执行 `output + reasoning` 重复相加！
 */
export interface PiUsage {
  /** 非缓存常规输入 Token 数 */
  input: number;
  /** 输出 Token 数（注意：若含推理思考，reasoning 已计入此值内） */
  output: number;
  /** 命中 Prompt 缓存读取的 Token 数 */
  cacheRead: number;
  /** 写入 Prompt 缓存的 Token 数 */
  cacheWrite: number;
  /** 写入 1 小时保留期缓存的 Token 数（属于 cacheWrite 的子集） */
  cacheWrite1h?: number;
  /** 思考推理消耗的 Token 数（已包含在 output 中，不可再与 output 相加） */
  reasoning?: number;
  /** 本次请求总 Token 数 */
  totalTokens: number;
  /** 按模型目录或厂商上报的费用明细 */
  cost: PiUsageCost;
}

/** 工具内部发起的单条嵌套子工具调用记录（如 codemode 脚本内部连招） */
export interface PiNestedToolCallRecord {
  /** 子调用唯一 ID */
  id: string;
  /** 被调用的子工具名称 */
  name: string;
  /** 传入子工具的参数对象（可选） */
  arguments?: Record<string, unknown>;
  /** 参数序列化字节数（当参数被裁剪时用于展示体积） */
  argumentsBytes?: number;
  /** 子调用最终状态 */
  status: 'ok' | 'error' | 'unfinished';
  /** 子调用精确耗时（毫秒） */
  durationMs?: number;
  /** 子调用失败时的错误信息 */
  error?: string;
}

/** 工具结果附带的嵌套子调用集合 */
export interface PiNestedToolCalls {
  /** 按顺序记录的子调用列表 */
  calls: PiNestedToolCallRecord[];
  /** 是否完整收录全部子调用（false 表示超出上限被截断） */
  complete: boolean;
}

/** SystemMessage 中声明的单个工具定义（toolsAdded 项） */
export interface PiToolDeclaration {
  /** 工具名称 */
  name: string;
  /** 工具用途说明 */
  description?: string;
  /** 工具参数 JSON Schema */
  parameters?: Record<string, unknown>;
  /** 可选命名空间 */
  namespace?: string;
  /** 可选受限采样配置 */
  constrainedSampling?: Record<string, unknown>;
  /** 兼容未来扩展字段 */
  [key: string]: unknown;
}

/** SystemMessage 中移除工具的引用标识（toolsRemoved 项） */
export interface PiToolReference {
  /** 被移除的工具名称 */
  name: string;
  /** 可选命名空间 */
  namespace?: string;
}

/** 助手消息附带的运行时或提供商诊断条目 */
export interface PiAssistantDiagnostic {
  /** 诊断类型或分类 */
  type?: string;
  /** 诊断代码 */
  code?: string;
  /** 诊断可读描述 */
  message?: string;
  /** 诊断严重级别 */
  severity?: string;
  /** 保留原始扩展字段 */
  [key: string]: unknown;
}

/** 异步挂起响应句柄（当 stopReason === 'deferred' 时存在） */
export interface PiDeferredHandle {
  provider: string;
  modelId: string;
  api: string;
  id: string;
  expiresAt?: number;
  pollAfterMs?: number;
  data?: unknown;
}

/** 单条对话消息的联合类型（兼容 Pi v1.9.1 原生全量字段） */
export interface PiAgentMessage {
  /** 消息角色类型 */
  role:
    | 'user'
    | 'assistant'
    | 'toolResult'
    | 'bashExecution'
    | 'custom'
    | 'branchSummary'
    | 'compactionSummary'
    | 'system'
    | string;
  /** 消息主体内容（纯字符串或多模态内容块数组） */
  content?: string | Array<PiTextContent | PiImageContent | PiThinkingContent | PiToolCallContent>;
  /** 关联的工具调用 ID（role === 'toolResult' 时存在） */
  toolCallId?: string;
  /** 关联的工具名称（role === 'toolResult' 时存在） */
  toolName?: string;
  /** 工具执行或回复是否报错 */
  isError?: boolean;
  /** bashExecution 消息对应的终端命令 */
  command?: string;
  /** bashExecution 消息对应的终端输出 */
  output?: string;
  /** bashExecution 消息对应的进程退出码 */
  exitCode?: number;
  /** bashExecution 是否被用户中止 */
  cancelled?: boolean;
  /** bashExecution 输出是否被截断 */
  truncated?: boolean;
  /** bashExecution 输出截断后完整日志保存路径 */
  fullOutputPath?: string;
  /** bashExecution 完整日志保存失败时的原因 */
  fullOutputError?: string;
  /** bashExecution 是否排除在后续模型上下文之外 */
  excludeFromContext?: boolean;
  /** 压缩摘要或分支摘要文本 */
  summary?: string;
  /** 压缩前的上下文 Token 数 */
  tokensBefore?: number;
  /** 分支摘要来源的旧叶子节点 ID */
  fromId?: string | null;
  /** 底层协议类型（如 anthropic-messages / google-interactions / openai-responses） */
  api?: string;
  /** 生成该回复的提供商 ID */
  provider?: string;
  /** 生成该回复的模型 ID */
  model?: string;
  /** 厂商接口实际响应的物理模型 ID（虚拟模型路由时可能与 model 不同） */
  responseModel?: string;
  /** 厂商响应唯一 ID */
  responseId?: string;
  /** 本次响应请求时使用的 Pi 思考档位 */
  thinkingLevel?: PiThinkingLevel | string;
  /** 映射发往底层厂商协议的思考参数值 */
  providerThinkingLevel?: string;
  /** 本次模型调用或嵌套工具调用的 Token 与费用统计 */
  usage?: PiUsage;
  /** Pi 内核记录的本次助手生成耗时（毫秒） */
  durationMs?: number;
  /** 停止生成原因（pending / stop / length / toolUse / error / aborted / deferred） */
  stopReason?: string;
  /** 厂商原始停止原因字符串 */
  rawStopReason?: string;
  /** 是否结束当前回合 */
  endTurn?: boolean;
  /** 异步挂起句柄（stopReason === 'deferred' 时） */
  deferred?: PiDeferredHandle;
  /** 错误详情提示文本 */
  errorMessage?: string;
  /** 厂商或运行时附带的诊断信息列表 */
  diagnostics?: PiAssistantDiagnostic[];
  /** 工具执行内部发起的嵌套子工具调用记录（role === 'toolResult' 时） */
  nestedCalls?: PiNestedToolCalls;
  /** 工具结果或自定义消息附带的扩展结构化详情（不进模型上下文） */
  details?: unknown;
  /** SystemMessage 按命名段存储的提示词补丁（null 表示移除该段） */
  sections?: Record<string, string | null>;
  /** SystemMessage 新增的工具声明清单 */
  toolsAdded?: PiToolDeclaration[];
  /** SystemMessage 移除的工具引用清单 */
  toolsRemoved?: Array<PiToolReference | string>;
  /** 扩展自定义消息子类型 */
  customType?: string;
  /** 是否在主界面显示该自定义消息 */
  display?: boolean;
  /** 消息创建时间戳（毫秒） */
  timestamp?: number;
}

/** 会话分支树节点（来自 get_tree） */
export interface PiTreeNode {
  /** JSONL 条目核心元数据 */
  entry: {
    /** 条目类型（message / model_change / thinking_level_change / session_info 等） */
    type: string;
    /** 节点唯一 ID */
    id: string;
    /** 父节点 ID（根节点为 null） */
    parentId: string | null;
    /** ISO 时间戳字符串 */
    timestamp: string;
    /** 节点承载的消息对象（当 type === 'message' 时） */
    message?: PiAgentMessage;
    /** 摘要说明 */
    summary?: string;
    /** 会话重命名标题 */
    name?: string;
    /** 切换后的提供商 ID */
    provider?: string;
    /** 切换后的模型 ID */
    modelId?: string;
    /** 切换后的思考深度 */
    thinkingLevel?: string;
  };
  /** 子分支节点列表 */
  children: PiTreeNode[];
  /** 节点书签或可读标签 */
  label?: string;
}

/** 可用于分叉（Fork）的历史用户消息项（来自 get_fork_messages） */
export interface PiForkMessageItem {
  /** 对应的会话树节点 ID */
  entryId: string;
  /** 用户消息文本预览 */
  text: string;
}

/** 磁盘原生会话摘要（由 Electron 主进程直接扫描 PI_CODING_AGENT_DIR/sessions/*.jsonl 得到） */
export interface NativeSessionSummary {
  /** 原生 .jsonl 文件的完整绝对路径 */
  filePath: string;
  /** 会话 ID */
  sessionId: string;
  /** 会话绑定的项目工作目录 */
  cwd: string;
  /** 显示标题（优先采用 /name 设置的 sessionName，否则取首条用户消息） */
  title: string;
  /** 最近修改时间戳（毫秒） */
  updatedAt: number;
  /** 粗略条目数 */
  entryCount: number;
  /** 是否已被用户在客户端归档（仅隐藏到归档折叠区，不破坏原始 .jsonl 文件） */
  archived?: boolean;
}

/** 单轮 AI 回复的实时性能遥测指标（用于计算 tok/s 速度与缓存命中率） */
export interface TurnPerformanceMetrics {
  /** 最近一轮或当前正在生成的输出速率（tokens / 秒） */
  tokensPerSecond: number | null;
  /** 最近一轮首字延迟（毫秒） */
  ttftMs: number | null;
  /** 最近一轮生成总耗时（毫秒） */
  elapsedMs: number | null;
  /** 本轮或会话级 Prompt 缓存命中率（0~100，若无缓存数据则为 null） */
  cacheHitRate: number | null;
  /** 最近一轮单次明细 */
  lastTurnTokens?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
}

/** Pi 原生 Extension UI 请求（来自 extension_ui_request） */
export interface PiExtensionUiRequest {
  /** 固定事件类型标识 */
  type: 'extension_ui_request';
  /** 请求唯一 ID（回复 extension_ui_response 时必须原样带回） */
  id: string;
  /** 9 类官方原生扩展交互方法 */
  method:
    | 'select'
    | 'confirm'
    | 'input'
    | 'editor'
    | 'notify'
    | 'setStatus'
    | 'setWidget'
    | 'setTitle'
    | 'set_editor_text';
  /** 弹窗标题 */
  title?: string;
  /** 弹窗说明或通知正文 */
  message?: string;
  /** select 单选弹窗的候选项列表 */
  options?: string[];
  /** input 输入框占位提示词 */
  placeholder?: string;
  /** input / editor 预填充初始文本 */
  prefill?: string;
  /** 弹窗自动超时时间（毫秒） */
  timeout?: number;
  /** notify 气泡通知级别 */
  notifyType?: 'info' | 'warning' | 'error';
  /** setStatus 状态栏插槽唯一键名 */
  statusKey?: string;
  /** setStatus 状态栏展示文本（传空或 undefined 表示清除） */
  statusText?: string;
  /** setWidget 挂件唯一键名 */
  widgetKey?: string;
  /** setWidget 展示的多行文本内容 */
  widgetLines?: string[];
  /** setWidget 挂载位置（输入框上方或下方） */
  widgetPlacement?: 'aboveEditor' | 'belowEditor';
  /** set_editor_text 写入输入框的目标文本 */
  text?: string;
}

/** Electron 主进程暴露给 React 界面的原生状态摘要 */
export interface BridgeRuntimeInfo {
  /** 当前 Pi 进程是否在线 */
  connected: boolean;
  /** 当前绑定的本地项目工作目录 */
  cwd: string;
  /** Pi 原生数据目录（PI_CODING_AGENT_DIR） */
  agentDir: string;
  /** 检测到的 Pi CLI 版本号 */
  piVersion: string;
  /** 最近一次错误或 stderr 提示 */
  lastError?: string;
}

/** 工具实时执行卡片的运行态追踪（用于展示正在运行的工具与局部输出） */
export interface LiveToolExecution {
  /** 工具调用唯一 ID */
  toolCallId: string;
  /** 工具名称 */
  toolName: string;
  /** 调用参数字典 */
  args: Record<string, unknown>;
  /** 当前执行状态 */
  status: 'running' | 'done' | 'error';
  /** 实时流式累积的工具输出文本 */
  outputText: string;
  /** 执行耗时（毫秒） */
  durationMs?: number;
}

// ============================================================
// 【新增共享契约】原生模型提供商目录、凭证状态、内核更新与原生附件
// ============================================================

/**
 * 原生提供商认证方式（严格对应 Pi 官方 docs/providers.md 与 subscriptions.md）：
 * - 'oauth': 通过浏览器或设备码登录个人/团队订阅账号（`pi auth login <id>`）
 * - 'api_key': 粘贴官方或套餐专属 API Key（写入 `<agent-dir>/auth.json` 或环境变量）
 * - 'both': 同时支持 OAuth 账号登录与 API Key 两种连接方式
 * - 'local': 本地私有免 Key 推理端点（如 Ollama / llama.cpp，写入 `<agent-dir>/models.json`）
 */
export type ProviderAuthMode = 'oauth' | 'api_key' | 'both' | 'local';

/**
 * 原生提供商在设置中心小卡片中的分组类别：
 * - 'subscription': 订阅免按量付费 / 会员套餐直连（ChatGPT Plus/Pro、Copilot、Google AI Ultra、GLM/千问/Kimi 套餐等）
 * - 'api_key': 官方 API Key 按量直连与聚合网关
 * - 'local': 本地私有离线模型（免 Key）
 */
export type ProviderCategory = 'subscription' | 'api_key' | 'local';

/** 设置中心单张提供商小卡片的静态目录元数据（对应 src/constants/providers.ts） */
export interface ProviderCatalogItem {
  /** Pi 官方原生 Provider ID（必须与 auth.json / models.json / `pi auth login <id>` 严格一致） */
  id: string;
  /** 提供商展示名称 */
  name: string;
  /** 卡片右上或标题旁的类型微标文案（如 "OAuth 订阅"、"套餐 Key"、"API Key"、"本地免 Key"） */
  badge: string;
  /** 所属三大分类 */
  category: ProviderCategory;
  /** 支持的认证连接方式 */
  authMode: ProviderAuthMode;
  /** Pi 官方识别的环境变量名（如 ANTHROPIC_API_KEY、DEEPSEEK_API_KEY 等，纯 OAuth 或本地端点可省略） */
  envVar?: string;
  /** 一句话新手友好中文简介 */
  description: string;
  /** 代表性主力模型展示胶囊列表 */
  featuredModels: string[];
  /** 配置面板展开时的贴心操作提示（如设备码说明、专属套餐 Key 前缀提醒等） */
  docHint?: string;
}

/** 模型上下文窗口大小识别来源（4 级上游识别链 + 默认兜底） */
export type ContextWindowSource =
  | 'live_api'
  | 'pi_catalog'
  | 'upstream_registry'
  | 'custom_manual'
  | 'default_fallback';

/** 提供商目录中的单个模型摘要（来自 Pi 内置目录 / pi.dev 云端目录 / 原生 models.json） */
export interface ProviderModelSummary {
  /** 模型唯一 ID（发往厂商 API 的真实标识） */
  id: string;
  /** 模型人类可读版本名称（如 DeepSeek V4.1 Flash、GPT-6.2 Astra） */
  name: string;
  /** 上下文窗口上限（Token 数） */
  contextWindow?: number;
  /** 上下文窗口识别来源 */
  contextWindowSource?: ContextWindowSource;
  /** 最大输出上限（Token 数） */
  maxTokens?: number;
  /** 是否支持深度思考推理 */
  reasoning?: boolean;
  /** 支持的输入模态（文本 / 图片） */
  input?: Array<'text' | 'image'>;
  /** 来源：Pi 内置目录 / pi.dev 云端目录 / 用户原生 models.json 动态拉取或手动添加 */
  source: 'builtin' | 'cloud' | 'custom';
}

/** 兼容后端模型目录预览单项类型别名 */
export type CatalogModelPreview = ProviderModelSummary;

/** 单个提供商的动态模型目录预览（用于设置中心卡片实时展示，彻底告别过时硬编码） */
export interface ProviderCatalogPreview {
  /** Pi 原生 Provider ID */
  providerId: string;
  /** 按最新版本优先排序后的实时模型列表 */
  models: ProviderModelSummary[];
  /** 该提供商当前可用/收录的模型总数 */
  totalCount: number;
  /** 已通过原生 models.json 额外扩展的模型 ID 列表（可随时增删） */
  customModelIds: string[];
  /** 最近一次云端目录刷新时间戳（毫秒） */
  updatedAt?: number;
}

/** 从厂商官方 /models 接口实时探测到的单条模型信息 */
export interface LiveDiscoveredModel {
  /** 厂商接口返回的真实模型 ID */
  id: string;
  /** 人类可读名称 */
  name: string;
  /** 模型发布/创建时间戳（秒或毫秒，可选） */
  created?: number;
  /** 上下文窗口大小（若厂商接口或上游规格库识别到） */
  contextWindow?: number;
  /** 上下文窗口识别来源 */
  contextWindowSource?: ContextWindowSource;
  /** 最大输出 Token（若厂商接口返回） */
  maxTokens?: number;
  /** 推断或接口声明的推理思考能力 */
  reasoning?: boolean;
  /** 支持的输入模态（文本 / 图片） */
  input?: Array<'text' | 'image'>;
  /** 是否已收录在 Pi 原生内置或 pi.dev 云端目录中 */
  inBuiltinCatalog: boolean;
  /** 是否已写入原生 <agent-dir>/models.json */
  inCustomModelsJson: boolean;
  /** 是否为厂商接口最新上线、尚未进入当前可用列表的新模型 */
  isNew: boolean;
}

/** 对单个提供商执行“拉取最新模型”后的综合结果 */
export interface FetchProviderModelsResult {
  /** 拉取是否成功 */
  success: boolean;
  /** 目标提供商 ID */
  providerId: string;
  /** 本次拉取生效的数据来源：直连厂商 /models 接口、Pi 云端目录或两者融合 */
  source: 'live_api' | 'pi_catalog' | 'hybrid';
  /** 合并后的最新模型列表（按最新版本降序） */
  models: LiveDiscoveredModel[];
  /** 本次自动写入原生 models.json 的新发现模型 ID 列表 */
  autoSyncedIds: string[];
  /** 面向用户的简洁中文结果摘要 */
  message: string;
  /** 失败时的详细错误提示 */
  error?: string;
}

/** 执行 Pi 原生云端模型目录更新（`pi update --models`）的返回结果 */
export interface RefreshModelCatalogResult {
  /** 是否更新成功 */
  success: boolean;
  /** 命令输出日志 */
  output: string;
  /** 完成时间戳（毫秒） */
  checkedAt: number;
}

/** 单个提供商在本机原生配置中的实时就绪状态（由 Electron 主进程探测 auth.json / models.json / 环境变量生成） */
export interface ProviderAuthStatus {
  /** 对应的原生 Provider ID */
  providerId: string;
  /** 当前是否已具备可用凭证或本地端点配置 */
  configured: boolean;
  /** 凭证生效来源：auth.json 中的 API Key / auth.json 中的 OAuth 令牌 / 进程环境变量 / models.json 本地端点 / 未配置 */
  source?: 'auth_json_key' | 'auth_json_oauth' | 'env' | 'local_models_json' | 'none';
  /** 安全的首尾保留脱敏 Key 预览（如 "sk-•••9a2f"），绝不向前端暴露完整明文密钥 */
  maskedKey?: string;
}

/** Pi 内核 CLI 版本检测与在线更新状态（用于顶栏「更新 Pi」按钮与设置中心更新页） */
export interface PiUpdateStatus {
  /** 本机是否已检测到可用的 Pi CLI */
  installed: boolean;
  /** 当前本机已安装的 Pi 版本号（如 "1.9.1"，未安装时为空或提示文本） */
  currentVersion: string;
  /** 从 npm 官方源探测到的最新稳定版本号（离线或超时时为 null） */
  latestVersion: string | null;
  /** 是否存在可升级的新版本（或本机尚未安装 Pi） */
  hasUpdate: boolean;
  /** 当前生效的 PI_CODING_AGENT_DIR 数据目录路径 */
  agentDir: string;
  /** 当前调用的 Pi 可执行入口路径 */
  piBinaryPath: string;
  /** 本次检测完成的时间戳（毫秒） */
  checkedAt: number;
  /** 网络超时或检查失败时的友好提示信息（可选） */
  error?: string;
}

/** 一键执行 Pi 内核更新（`pi update --all` / npm 全局升级）后的返回结果 */
export interface PiUpdateRunResult {
  /** 更新命令是否成功完成 */
  success: boolean;
  /** 更新过程中的完整终端标准输出/错误日志（供界面折叠查看） */
  output: string;
  /** 更新完成后重新探测到的最新本机 Pi 版本号 */
  newVersion: string;
}

/** Pi Shell 桌面外壳客户端自身的 GitHub 更新检测状态（支持源码 Git 拉取与安装包 Release 双模式） */
export interface ShellUpdateStatus {
  /** 当前客户端版本号（读取自 package.json，如 "0.2.0"） */
  currentVersion: string;
  /** 已绑定的 GitHub 仓库标识（格式 "owner/repo"，未绑定时为空字符串） */
  repoSlug: string;
  /** 当前生效的更新检测模式：源码 Git 追踪 / Release 安装包对比 / 尚未绑定仓库 */
  mode: 'git' | 'release' | 'unconfigured';
  /** 远端最新版本号（如 "v0.3.0"）或最新 Commit 短哈希（如 "a1b2c3d"） */
  latestVersionOrCommit?: string;
  /** 是否检测到可拉取或可下载的新版外壳 */
  hasUpdate: boolean;
  /** 对应的 GitHub Release 下载页或仓库主页 URL */
  releaseUrl?: string;
  /** 本次检测完成的时间戳（毫秒） */
  checkedAt: number;
  /** 状态说明或错误提示文案 */
  message?: string;
}

/** 执行一键更新 Pi Shell 桌面外壳后的运行结果 */
export interface ShellUpdateRunResult {
  /** 更新流程（或打开下载页）是否成功完成 */
  success: boolean;
  /** 更新日志或状态说明输出 */
  output: string;
  /** 是否已完成源码拉取与重新构建、需要重启客户端生效 */
  needRelaunch?: boolean;
  /** Release 模式下关联的最新安装包页面 URL */
  releaseUrl?: string;
}

/**
 * 对话输入框（Composer）中的图片或文件附件描述对象：
 * - 图片（kind === 'image'）：携带 base64Data，发送时直接作为 Pi 原生 `PiImageContent` 透传给多模态模型；
 * - 文件（kind === 'file'）：仅记录路径与轻量元信息（绝不把大文件内容硬塞爆上下文），
 *   发送时以清晰的原生路径提示头告知 Pi，由 Pi 按需调用原生 `read` 工具精准读取。
 */
export interface ComposerAttachment {
  /** 前端或主进程生成的附件唯一临时 ID */
  id: string;
  /** 附件种类：多模态图片或普通工作区/本地文件 */
  kind: 'image' | 'file';
  /** 文件名（如 "App.tsx" 或 "screenshot.png"） */
  name: string;
  /** 磁盘绝对路径（浏览器粘贴截图无磁盘文件时可省略） */
  filePath?: string;
  /** 相对于当前工作目录（cwd）的相对路径（便于向 Pi 生成干净的相对路径引用） */
  relativePath?: string;
  /** 文件字节大小 */
  sizeBytes: number;
  /** MIME 类型（如 "image/png"、"text/typescript"、"application/json"） */
  mimeType: string;
  /** 图片纯 Base64 内容（仅 kind === 'image' 时提供，不含 data URI 前缀） */
  base64Data?: string;
  /** 小型纯文本文件的前 200 字轻量预览（仅用于 UI 悬停查看，不拼入发送正文） */
  textPreview?: string;
}

/** 预加载脚本 preload.ts 通过 window.piShell 暴露给前端的完整 API */
export interface PiShellApi {
  /** 启动或切换工作目录并重启原生 pi --mode rpc */
  startBridge: (cwd?: string, sessionPath?: string) => Promise<BridgeRuntimeInfo>;
  /** 获取当前桥接运行信息 */
  getRuntimeInfo: () => Promise<BridgeRuntimeInfo>;
  /** 发送任意一条 Pi 原生 RPC 指令，并等待同 id 的响应 */
  sendCommand: <T = unknown>(command: Record<string, unknown>) => Promise<T>;
  /** 回复一条阻塞型 Extension UI 弹窗（select/confirm/input/editor） */
  sendExtensionUiResponse: (payload: {
    id: string;
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
  }) => Promise<void>;
  /** 直接扫描磁盘 PI_CODING_AGENT_DIR/sessions/ 获取全部原生历史会话 */
  listNativeSessions: (filterCwd?: string) => Promise<NativeSessionSummary[]>;
  /** 弹出系统原生文件夹选择框，切换项目目录 */
  pickWorkspaceFolder: () => Promise<string | null>;
  /** 弹出外部系统终端窗口运行原生 pi auth login（方便新手一键配置模型账号） */
  openAuthTerminal: () => Promise<void>;
  /** 订阅 Pi 实时流式事件（message_update / tool_execution_* / extension_ui_request 等） */
  onEvent: (listener: (event: Record<string, unknown>) => void) => () => void;
  /** 订阅桥接运行状态变化（连接/断开/stderr 提示） */
  onRuntimeChange: (listener: (info: BridgeRuntimeInfo) => void) => () => void;

  // -------------------- 模型设置中心（原生 auth.json / models.json） --------------------
  /** 读取本机 auth.json、models.json 与环境变量，返回各原生提供商的脱敏配置状态映射 */
  getProviderStatuses: () => Promise<Record<string, ProviderAuthStatus>>;
  /** 将指定提供商的 API Key 写入原生 <agent-dir>/auth.json（保留其他已有凭证并自动同步最新模型目录） */
  saveProviderApiKey: (
    providerId: string,
    apiKey: string
  ) => Promise<{ success: boolean; syncedCount?: number; message?: string; error?: string }>;
  /** 从原生 auth.json（或本地 models.json）移除指定提供商的已存凭证 */
  removeProviderAuth: (providerId: string) => Promise<{ success: boolean; error?: string }>;
  /** 弹出独立终端窗口执行 `pi auth login <providerId>` 完成官方原生 OAuth / 设备码订阅登录 */
  loginProviderOAuth: (providerId: string) => Promise<void>;
  /** 将本地 Ollama / llama.cpp 等 OpenAI 兼容端点写入原生 <agent-dir>/models.json */
  saveLocalProviderEndpoint: (config: {
    providerId: string;
    baseUrl: string;
    modelId: string;
  }) => Promise<{ success: boolean; error?: string }>;
  /** 动态读取 Pi 内置目录 + pi.dev 云端缓存 + 本地 models.json，为全部提供商卡片提供实时最新模型展示 */
  getProviderCatalogPreviews: () => Promise<Record<string, ProviderCatalogPreview>>;
  /** 调用 Pi 原生 `pi update --models` 刷新全部已配置厂商的云端模型目录（含 OpenRouter 密钥个性化列表） */
  refreshPiModelCatalog: () => Promise<RefreshModelCatalogResult>;
  /** 直连厂商官方 /models 接口（或本地 Ollama /v1/models）动态探测最新上线模型，并可按需安全同步至原生 models.json */
  fetchProviderLiveModels: (
    providerId: string,
    options?: { baseUrlOverride?: string; autoSync?: boolean }
  ) => Promise<FetchProviderModelsResult>;
  /** 向指定提供商的原生 models.json 安全添加或移除单个自定义/新发现模型 ID（绝不覆盖 Pi 内置模型元数据） */
  updateProviderCustomModels: (
    providerId: string,
    action: 'add' | 'remove',
    model: {
      id: string;
      name?: string;
      contextWindow?: number;
      maxTokens?: number;
      reasoning?: boolean;
      baseUrl?: string;
      manualContextWindow?: boolean;
    }
  ) => Promise<{ success: boolean; customModelIds: string[]; error?: string }>;

  // -------------------- Pi 内核版本检测与一键更新 --------------------
  /** 检测本机 Pi CLI 当前版本与 npm 官方最新稳定版 */
  checkPiUpdate: () => Promise<PiUpdateStatus>;
  /** 安全暂停当前 RPC 桥接、一键执行 Pi 内核升级并自动热重连 */
  runPiUpdate: () => Promise<PiUpdateRunResult>;
  /** 在 Windows 资源管理器中直接打开指定文件夹或路径 */
  openPathInExplorer: (targetPath: string) => Promise<void>;

  // -------------------- Pi Shell 外壳自身 GitHub 更新与桌面快捷方式 --------------------
  /** 检测 Pi Shell 桌面客户端（外壳）自身的 GitHub 更新状态 */
  checkShellUpdate: () => Promise<ShellUpdateStatus>;
  /** 保存绑定的 GitHub 外壳仓库标识（格式 owner/repo）并立即返回最新更新检测状态 */
  saveShellRepoConfig: (repoSlug: string) => Promise<ShellUpdateStatus>;
  /** 执行 Pi Shell 外壳更新（源码模式自动 git pull + npm run build；安装包模式打开最新 Release） */
  runShellUpdate: () => Promise<ShellUpdateRunResult>;
  /** 一键热重启 Pi Shell 桌面客户端以应用最新外壳更新 */
  relaunchApp: () => Promise<void>;
  /** 在用户真实 Windows 桌面上生成带专属 π 图标的无黑框快捷方式（Pi Shell.lnk） */
  createDesktopShortcut: () => Promise<{ success: boolean; shortcutPath?: string; error?: string }>;

  // -------------------- 对话框原生文件/图片附件与 `@` 工作区检索 --------------------
  /** 弹出系统多选文件对话框，选择图片或代码/文档作为对话框原生附件 */
  pickAttachments: () => Promise<ComposerAttachment[]>;
  /** 将从 Windows 资源管理器拖入窗口的本地文件路径数组解析为附件对象列表 */
  readDroppedFilePaths: (filePaths: string[]) => Promise<ComposerAttachment[]>;
  /** 读取系统剪贴板中复制的本地文件/多文件/文件夹或截图，转为原生附件列表（支持 Ctrl+V 快捷粘贴） */
  readClipboardAttachments?: () => Promise<ComposerAttachment[]>;
  /** 快速扫描当前工作目录（cwd）下的文件相对路径列表，供输入框 `@` 菜单模糊检索 */
  listWorkspaceFiles: (query?: string) => Promise<string[]>;
  /** Electron 32+ WebUtils 辅助方法：从拖拽的浏览器 File 对象提取本地磁盘真实路径（可选） */
  getPathForFile?: (file: File) => string;
  /** Electron preload 暴露的 WebUtils 文件路径提取别名（与 preload.ts 对齐） */
  getFilePath?: (file: File) => string;

  // -------------------- 多工作区管理与会话删除/归档 --------------------
  /** 读取已保存的多工作区目录列表 */
  getWorkspaces: () => Promise<string[]>;
  /** 新增一个工作区目录到收藏列表（返回更新后的完整列表） */
  addWorkspace: (dirPath: string) => Promise<string[]>;
  /** 从多工作区列表中移除指定目录（不删除硬盘文件，返回更新后的完整列表） */
  removeWorkspace: (dirPath: string) => Promise<string[]>;
  /** 归档或取消归档指定原生会话（写入轻量壳子元数据，不修改原始 .jsonl 文件） */
  setSessionArchived: (sessionId: string, archived: boolean) => Promise<{ success: boolean }>;
  /** 删除指定原生会话文件（优先移入 Windows 回收站防误删） */
  deleteNativeSession: (
    filePath: string,
    sessionId: string
  ) => Promise<{ success: boolean; error?: string }>;

  // -------------------- 原生 MCP / Skills / AGENTS.md 观测与管理 --------------------
  /** 扫描当前工作区与 Pi 原生目录，返回第 0 步“开局环境快照”（规则文件、Skills、MCP 清单） */
  getEnvironmentSnapshot: (cwd?: string) => Promise<PiEnvironmentSnapshot>;
  /** 修改全局 <agent-dir>/mcp.json 中指定 MCP 服务的启停状态或工具暴露策略 */
  updateMcpServer: (
    name: string,
    patch: { enabled?: boolean; exposure?: PiMcpExposure; description?: string }
  ) => Promise<{ success: boolean; error?: string }>;
  /** 读取全局 <agent-dir>/AGENTS.md 个人工作习惯规则文件 */
  getGlobalAgentsMd: () => Promise<{ filePath: string; content: string; exists: boolean }>;
  /** 保存全局 <agent-dir>/AGENTS.md 个人工作习惯规则文件 */
  saveGlobalAgentsMd: (
    content: string
  ) => Promise<{ success: boolean; filePath: string; error?: string }>;

  // -------------------- 内置浏览器、外部浏览器打开与右侧文件预览 --------------------
  /** 调用系统默认外部浏览器打开 http(s) / mailto 链接 */
  openExternalUrl: (url: string) => Promise<{ success: boolean; error?: string }>;
  /** 读取本地文件用于右侧预览抽屉展示（支持代码/Markdown/图片/HTML/PDF 与 #L 行号锚点） */
  readFileForPreview: (targetPath: string, cwd?: string) => Promise<FilePreviewResult>;
  /** 在 Windows 资源管理器中定位并选中指定文件 */
  revealFileInExplorer: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  /** 使用系统默认应用程序打开指定本地文件 */
  openFileExternal: (filePath: string) => Promise<{ success: boolean; error?: string }>;
  /** 上报右侧内置浏览器 <webview> 的 webContentsId 供主进程直连执行 JS 与截图 */
  reportBrowserWebContentsId?: (wcId: number) => void;
  /** 通知主进程某次由 Pi 发起的内置浏览器导航已加载完成 */
  reportBrowserLoadDone?: (payload: {
    reqId: string;
    ok: boolean;
    url: string;
    title: string;
    wcId?: number;
    error?: string;
  }) => void;
  /** 订阅由 Pi 扩展发起的内置浏览器自动展开与跳转请求 */
  onBrowserNavigateRequest?: (
    listener: (payload: { reqId: string; url: string }) => void
  ) => () => void;
  /** 订阅由 Pi 扩展发起的关闭内置浏览器面板请求 */
  onBrowserCloseRequest?: (listener: () => void) => () => void;
  /** 将原生键盘焦点显式归还给主渲染进程（防止关闭 webview 后焦点丢失无法打字） */
  focusMainWindow?: () => void;

  // -------------------- 命令行环境探测与原生 shellPath / PowerShell 工具切换 --------------------
  getShellEnvironmentStatus?: () => Promise<ShellEnvironmentStatus>;
  pickBashExecutable?: () => Promise<{
    success: boolean;
    status: ShellEnvironmentStatus;
    error?: string;
    cancelled?: boolean;
  }>;
  setShellToolMode?: (mode: 'bash' | 'powershell') => Promise<{
    success: boolean;
    status: ShellEnvironmentStatus;
    error?: string;
  }>;

  // -------------------- 多会话并发 Worker 池与桌面通知 --------------------
  activateSession?: (opts: {
    cwd: string;
    sessionPath?: string;
    sessionId?: string;
    title?: string;
    isNew?: boolean;
  }) => Promise<BridgeRuntimeInfo>;
  getPoolStatus?: () => Promise<{ activeSessionId: string | null; workers: WorkerSessionBadge[] }>;
  onPoolStatusChange?: (
    listener: (payload: { activeSessionId: string | null; workers: WorkerSessionBadge[] }) => void
  ) => () => void;
  onFocusSessionRequest?: (
    listener: (payload: { sessionId?: string; sessionFile?: string; cwd?: string }) => void
  ) => () => void;
  getDesktopNotifyEnabled?: () => Promise<boolean>;
  setDesktopNotifyEnabled?: (enabled: boolean) => Promise<boolean>;

  // -------------------- 工作区 Git 改动总览、Diff、安全撤销与本地提交 --------------------
  getGitStatus?: (cwd?: string) => Promise<GitWorkspaceStatus>;
  getGitFileDiff?: (
    relPath: string,
    status: GitFileChangeKind,
    cwd?: string,
    oldPath?: string
  ) => Promise<GitFileDiffResult>;
  discardGitFile?: (
    relPath: string,
    status: GitFileChangeKind,
    cwd?: string,
    oldPath?: string
  ) => Promise<{ success: boolean; error?: string }>;
  commitGitChanges?: (
    message: string,
    cwd?: string
  ) => Promise<{ success: boolean; commitHash?: string; error?: string }>;

  // --- 新增：Ctrl+K 全文会话检索、Git 检查点、Worktree 隔离、Prompt 模板与外部工具接力 ---
  searchNativeSessions?: (query: string) => Promise<NativeSessionSearchHit[]>;
  createGitCheckpoint?: (opts: {
    cwd?: string;
    sessionId: string;
    promptPreview: string;
    turnIndex: number;
  }) => Promise<GitCheckpointRecord | null>;
  listGitCheckpoints?: (sessionId: string) => Promise<GitCheckpointRecord[]>;
  restoreGitCheckpoint?: (opts: {
    cwd?: string;
    treeHash: string;
    sessionId?: string;
  }) => Promise<{
    success: boolean;
    restoredFiles?: number;
    trashedNewFiles?: number;
    error?: string;
  }>;
  inspectGitWorktree?: (cwd?: string) => Promise<GitWorktreeInfo>;
  createGitWorktree?: (cwd?: string) => Promise<{
    success: boolean;
    worktreePath?: string;
    branch?: string;
    mainRepoRoot?: string;
    error?: string;
  }>;
  mergeGitWorktreeToMain?: (worktreePath?: string) => Promise<{
    success: boolean;
    mainRepoRoot?: string;
    summary?: string;
    error?: string;
  }>;
  removeGitWorktree?: (worktreePath?: string) => Promise<{
    success: boolean;
    mainRepoRoot?: string;
    error?: string;
  }>;
  listPromptTemplates?: () => Promise<NativePromptTemplate[]>;
  savePromptTemplate?: (
    name: string,
    content: string,
    previousFileName?: string
  ) => Promise<{ success: boolean; template?: NativePromptTemplate; error?: string }>;
  deletePromptTemplate?: (fileName: string) => Promise<{ success: boolean; error?: string }>;
  openInExternalTool?: (
    targetPath: string,
    tool: 'vscode' | 'terminal' | 'explorer'
  ) => Promise<{ success: boolean; error?: string }>;
  getWebSearchConfig?: () => Promise<WebSearchConfigStatus>;
  saveWebSearchConfig?: (opts: {
    provider: 'free' | 'bocha' | 'tavily' | 'brave';
    apiKey?: string;
    clearKey?: boolean;
  }) => Promise<{ success: boolean; status: WebSearchConfigStatus; error?: string }>;

  // --- 新增：Pi 原生增强能力（Codemode 开关 / 自适应自动压缩 / 敏感路径防误写） ---
  getCodemodeStatus: () => Promise<CodemodeStatus>;
  setCodemodeEnabled: (
    enabled: boolean
  ) => Promise<{ success: boolean; enabled: boolean; settingsPath: string; error?: string }>;
  getAutocompactConfig: () => Promise<AutocompactConfig>;
  saveAutocompactConfig: (
    cfg: AutocompactConfig
  ) => Promise<{ success: boolean; config: AutocompactConfig; error?: string }>;
  getProtectedPathsConfig: () => Promise<ProtectedPathsConfig>;
  saveProtectedPathsConfig: (patch: {
    enabled?: boolean;
    paths?: string[];
  }) => Promise<{ success: boolean; config: ProtectedPathsConfig; error?: string }>;

  // --- 新增：会话偏好、按会话隔离「能力」延迟生效装载与左侧「技能」管理库 ---
  getSessionPreferences?: () => Promise<SessionPreferences>;
  saveSessionPreferences?: (
    patch: Partial<SessionPreferences>
  ) => Promise<{
    success: boolean;
    preferences: SessionPreferences;
    nativeSettingsChanged: boolean;
    error?: string;
  }>;

  getActiveLoadout?: () => Promise<{
    activeLoadout: SessionLoadout;
    defaultLoadout: SessionLoadout;
  }>;
  applySessionLoadout?: (
    loadout: SessionLoadout,
    opts?: { cwd?: string; sessionPath?: string; sessionId?: string; title?: string }
  ) => Promise<{ runtime: BridgeRuntimeInfo; loadout: SessionLoadout; reloaded: boolean }>;

  listSkillsLibrary?: (cwd?: string) => Promise<SkillLibraryResponse>;
  readSkillDetail?: (filePath: string, cwd?: string) => Promise<SkillDetailResult>;
  saveSkillDetail?: (
    filePath: string,
    content: string,
    cwd?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  createBlankSkill?: (
    name: string,
    description: string,
    targetRootDir?: string,
    cwd?: string
  ) => Promise<{ ok: boolean; filePath?: string; dirPath?: string; error?: string }>;
  importSkillFromGit?: (
    repoUrl: string,
    targetRootDir?: string
  ) => Promise<{ ok: boolean; importedDir?: string; discoveredCount?: number; error?: string }>;
  pickSkillSourceFolder?: () => Promise<{ picked: string; customSources: string[] } | null>;
  removeSkillSourceFolder?: (dirPath: string) => Promise<string[]>;
  toggleStarSkill?: (skillDirPath: string) => Promise<string[]>;
  deleteSkillFolder?: (
    dirPath: string,
    cwd?: string
  ) => Promise<{ ok: boolean; error?: string }>;

  // -------------------- Antigravity 可插拔可视化管理（未安装插件时上述方法安全缺失） --------------------
  /** 实时检测 Antigravity 插件是否已安装挂载 */
  detectAntigravityPlugin?: () => Promise<AntigravityPluginInfo>;
  /** 读取 Antigravity 完整运行状态（未安装时返回零污染空状态） */
  getAntigravityState?: () => Promise<AntigravityState>;
  /** 一键启用或停用 Antigravity 插件（通过 settings.json 优雅热插拔并空闲时热重载内核） */
  setAntigravityEnabled?: (enabled: boolean) => Promise<AntigravityToggleResult>;
  /** 校验并原子写入 config.json（传输模式 / 权限策略 / 全局代理） */
  updateAntigravityConfig?: (patch: {
    transport?: AntigravityTransportMode;
    permissionMode?: AntigravityPermissionMode;
    proxyUrl?: string;
  }) => Promise<AntigravityState>;
  /** 带锁新增备用隔离账号并创建 .gemini/antigravity-cli 隔离目录 */
  addAntigravityAccount?: (opts: {
    alias: string;
    proxyUrl?: string;
  }) => Promise<AntigravityAddAccountResult>;
  /** 带锁更新账号别名 / 启停 / 代理 */
  updateAntigravityAccount?: (opts: {
    id: string;
    alias?: string;
    enabled?: boolean;
    proxyUrl?: string;
    clearProxy?: boolean;
  }) => Promise<AntigravityState>;
  /** 带锁删除非 primary 备用账号并安全清理隔离目录 */
  removeAntigravityAccount?: (id: string) => Promise<AntigravityState>;
  /** 带锁设置或取消（null）某模型族首选账号 */
  setAntigravityPreferred?: (
    family: AntigravityModelFamily,
    accountId: string | null
  ) => Promise<AntigravityState>;
  /** 带锁清除指定账号（或全部）冷却、TOS 隔离与错误摘要 */
  clearAntigravityCooldown?: (accountId?: string) => Promise<AntigravityState>;
  /** 刷新指定账号或全部已启用账号的 5h/7d 配额并持久化快照 */
  refreshAntigravityQuota?: (accountId?: string) => Promise<AntigravityQuotaRefreshResult>;
  /** 调用官方 agy models 刷新模型目录并原子写入 model-catalog.json */
  refreshAntigravityModels?: () => Promise<AntigravityState>;
  /** 启动可视化 OAuth 官方登录会话（状态通过 onAntigravityLoginEvent 推送） */
  startAntigravityLogin?: (accountId: string) => Promise<AntigravityLoginStartResult>;
  /** 向进行中的登录会话提交授权码或回调 URL */
  submitAntigravityLoginCode?: (
    accountId: string,
    rawCode: string
  ) => Promise<{ ok: boolean; error?: string }>;
  /** 取消指定账号进行中的登录会话并终止进程树 */
  cancelAntigravityLogin?: (accountId: string) => Promise<{ ok: boolean }>;
  /** 订阅 Antigravity 登录会话状态事件（返回取消订阅函数） */
  onAntigravityLoginEvent?: (
    listener: (ev: AntigravityLoginEvent) => void
  ) => () => void;
}

/** 内置扩展工具分组标识（5 大按需能力包） */
export type BuiltinToolGroupId = 'web' | 'browser' | 'codemode' | 'subagent' | 'interactive';

/** 单个会话独立隔离的能力装载清单（对应 Pi 原生 CLI 参数） */
export interface SessionLoadout {
  skills: string[];
  toolGroups: BuiltinToolGroupId[];
  mcpServers: string[];
  contextFiles: boolean;
}

/** 新会话「会话偏好」配置 */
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

/** 技能库来源分类 */
export type SkillSourceKind = 'shared' | 'agent' | 'plugins' | 'workspace' | 'custom';

export interface SkillSourceEntry {
  dirPath: string;
  kind: SkillSourceKind;
  label: string;
  exists: boolean;
  removable: boolean;
  sharedWithExternal?: boolean;
}

/** 技能库单个 Skill 元数据 */
export interface SkillLibraryItem {
  id: string;
  name: string;
  description: string;
  filePath: string;
  dirPath: string;
  sourceKind: SkillSourceKind;
  sourceLabel: string;
  suiteId?: string;
  suiteLabel?: string;
  isSuiteEntry?: boolean;
  bodyChars: number;
  bodyTokensEst: number;
  catalogTokensEst: number;
  assetCount: number;
  starred: boolean;
  sharedWithExternal?: boolean;
}

export interface SkillLibraryResponse {
  skills: SkillLibraryItem[];
  sources: SkillSourceEntry[];
  sharedSkillsDir: string;
}

export interface SkillDetailResult {
  ok: boolean;
  error?: string;
  filePath: string;
  dirPath: string;
  name: string;
  description: string;
  content: string;
  assets: string[];
  sharedWithExternal?: boolean;
}

/** 预加载桥接 API 标准别名 */
export type PiShellBridgeApi = PiShellApi;

/** Pi 原生 Codemode 沙箱编排（builtin:codemode）开关状态 */
export interface CodemodeStatus {
  enabled: boolean;
  settingsPath: string;
}

/** 自适应上下文自动压缩（/autocompact）配置 */
export interface AutocompactConfig {
  mode: 'auto' | 'percent' | 'tokens' | 'off';
  value?: number;
}

/** 敏感路径防误写（protected-paths）配置 */
export interface ProtectedPathsConfig {
  enabled: boolean;
  paths: string[];
  configPath: string;
}

/** 联网搜索可选服务商配置状态（脱敏返回，绝不含明文 Key） */
export interface WebSearchConfigStatus {
  provider: 'free' | 'bocha' | 'tavily' | 'brave';
  configured: boolean;
  maskedKey: string;
  maskedKeys?: Partial<Record<'bocha' | 'tavily' | 'brave', string>>;
  envSource?: string;
  configPath: string;
}

/** 原生 .jsonl 全文检索命中条目 */
export interface NativeSessionSearchHit {
  session: NativeSessionSummary;
  matchType: 'title' | 'content';
  snippet: string;
}

/** 轮次 Git 代码检查点快照 */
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

/** Git Worktree 隔离信息 */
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

/** Pi 原生 Prompt 模板（<agent-dir>/prompts/*.md） */
export interface NativePromptTemplate {
  name: string;
  fileName: string;
  filePath: string;
  description: string;
  content: string;
  updatedAt: number;
}

/** 后台多会话 Worker 运行状态徽章 */
export interface WorkerSessionBadge {
  sessionId: string;
  sessionFile?: string;
  cwd: string;
  title: string;
  status: 'running' | 'completed' | 'attention';
  updatedAt: number;
}

/** 工作区 Git 变更文件状态 */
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

/** 前端正在流式执行的 `!` / `!!` 原生用户命令行实时状态 */
export interface LiveUserBashState {
  command: string;
  excludeFromContext: boolean;
  output: string;
  startedAt: number;
}

/** Windows 命令行环境探测与原生 settings.json 绑定状态 */
export interface ShellEnvironmentStatus {
  mode: 'bash' | 'powershell';
  bashReady: boolean;
  resolvedBashPath: string | null;
  configuredShellPath: string | null;
  minGitOnlyDetected: boolean;
  settingsJsonPath: string;
}

/** 右侧文件预览抽屉加载结果 */
export interface FilePreviewResult {
  ok: boolean;
  error?: string;
  /** 文件规范绝对路径 */
  filePath: string;
  /** 相对于工作区的显示路径 */
  relativePath: string;
  /** 文件名 */
  name: string;
  /** 小写扩展名（如 .tsx / .md / .png） */
  ext: string;
  /** 文件大小（字节） */
  sizeBytes: number;
  /** 最近修改时间戳（毫秒） */
  modifiedAt?: number;
  /** 预览渲染类型 */
  kind: 'text' | 'markdown' | 'html' | 'image' | 'pdf' | 'office' | 'binary';
  /** 文本或源码内容（超过 512KB 时截断） */
  content?: string;
  /** Office 文档（.docx / .xlsx / .pptx）通过本地 OfficeCLI 渲染出的独立安全 HTML 预览 */
  htmlContent?: string;
  officeFormat?: 'docx' | 'xlsx' | 'pptx';
  officeEngine?: string;
  /** 是否因文件较大而截断预览 */
  truncated?: boolean;
  /** 总行数 */
  lineCount?: number;
  /** 图片内联 Data URL */
  dataUrl?: string;
  /** 标准 file:/// URL（供 HTML/PDF 移交内置浏览器查看） */
  fileUrl?: string;
  /** 可选高亮起始行号（来自 #L10-L20 锚点） */
  startLine?: number;
  /** 可选高亮结束行号 */
  endLine?: number;
}

/** Pi 原生 MCP 工具暴露策略（严格对齐 Pi docs/mcp.md） */
export type PiMcpExposure = 'deferred' | 'direct' | 'codemode' | 'hidden';

/** 单条 MCP 服务器配置摘要 */
export interface PiMcpServerItem {
  /** MCP 服务器标识名（如 playwright） */
  name: string;
  /** 作用范围：全局用户级（global）或当前工作区级（project） */
  scope: 'global' | 'project';
  /** 传输协议类型：本地进程 stdio 或远程 http */
  transport: 'stdio' | 'http';
  /** 启动命令或服务 URL 简述 */
  target: string;
  /** 注入给模型的服务用途描述 */
  description?: string;
  /** 是否处于启用状态 */
  enabled: boolean;
  /** 工具暴露模式（deferred / direct / codemode / hidden） */
  exposure: PiMcpExposure;
}

/** 扫描到的原生 Skill 摘要 */
export interface PiSkillItem {
  /** Skill 唯一名称 */
  name: string;
  /** Skill 适用场景描述（来自 SKILL.md frontmatter） */
  description: string;
  /** 作用域：全局（global）或当前工作区（project） */
  scope: 'global' | 'project';
  /** SKILL.md 磁盘绝对路径 */
  filePath: string;
}

/** 扫描到的上下文规则文件（AGENTS.md / CLAUDE.md / .agents/rules/*.md） */
export interface PiContextRuleFile {
  /** 人类可读展示名 */
  label: string;
  /** 作用域：全局或项目 */
  scope: 'global' | 'project';
  /** 磁盘绝对路径 */
  filePath: string;
  /** 文件大小（字节） */
  sizeBytes: number;
}

/** Pi 会话“第 0 步：开局环境快照”（供执行轨迹摘要面板与设置中心共用） */
export interface PiEnvironmentSnapshot {
  /** 当前工作区路径 */
  cwd: string;
  /** Pi 原生配置根目录 */
  agentDir: string;
  /** 发现并自动装配的规则文件列表 */
  ruleFiles: PiContextRuleFile[];
  /** 发现并待命的原生 Skills 列表 */
  skills: PiSkillItem[];
  /** 已配置的 MCP 服务器列表 */
  mcpServers: PiMcpServerItem[];
  /** 全局 AGENTS.md 文件绝对路径 */
  globalAgentsMdPath: string;
  /** 全局 mcp.json 文件绝对路径 */
  globalMcpJsonPath: string;
}

// ============================================================
// 【Antigravity 可插拔可视化管理契约】
// ============================================================

export type AntigravityTransportMode = 'acp' | 'cli';
export type AntigravityPermissionMode =
  | 'follow'
  | 'skip'
  | 'auto'
  | 'accept-edits'
  | 'plan';
export type AntigravityModelFamily = 'gemini' | 'claude';
export type AntigravityEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type AntigravityQuotaWindow = '5h' | '7d';
export type AntigravityLoginStatus =
  | 'starting'
  | 'awaiting_code'
  | 'completing'
  | 'success'
  | 'error'
  | 'cancelled';

export interface AntigravityPluginInfo {
  installed: boolean;
  /** 磁盘上是否仍存在插件目录（停用后为 true，物理删除后为 false） */
  availableOnDisk?: boolean;
  pluginPath: string;
  dataDir: string;
}

export interface AntigravityConfig {
  transport: AntigravityTransportMode;
  permissionMode: AntigravityPermissionMode;
  /** 已脱敏的代理地址（凭证部分以 ***:*** 遮蔽） */
  proxyUrl: string;
  timeoutMs: number;
}

export interface AntigravityQuotaBucket {
  family: AntigravityModelFamily;
  window: AntigravityQuotaWindow;
  /** 剩余额度百分比 0~100 */
  remainingPercent: number;
  resetsAt: string | null;
  label?: string;
}

export interface AntigravityQuotaSnapshot {
  fetchedAt: number;
  buckets: AntigravityQuotaBucket[];
  ok: boolean;
  error?: string;
}

export interface AntigravityFamilyCooldown {
  until: number;
  since: number;
  reason: string;
  consecutiveCount: number;
}

export interface AntigravityAccount {
  id: string;
  alias: string;
  isPrimary: boolean;
  enabled: boolean;
  accountDir?: string;
  /** 已脱敏的账号级代理地址 */
  proxyUrl?: string;
  email?: string;
  authRequired: boolean;
  tosIsolated: boolean;
  tosIsolatedAt?: number;
  tosIsolationReason?: string;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
  lastError?: string;
  lastFailureKind?: string;
  cooldowns: Partial<Record<AntigravityModelFamily, AntigravityFamilyCooldown>>;
  lastQuota?: AntigravityQuotaSnapshot;
  consecutiveQuotaErrors?: number;
}

export interface AntigravityFoldedModel {
  id: string;
  name: string;
  family: AntigravityModelFamily;
  reasoning: boolean;
  contextWindow: number;
  maxTokens: number;
  supportedEfforts: AntigravityEffort[];
  defaultEffort: AntigravityEffort;
  effortToSlug: Partial<Record<AntigravityEffort, string>>;
  rawSlugs: string[];
}

export interface AntigravityModelCatalog {
  models: AntigravityFoldedModel[];
  fetchedAt: number;
  source: 'live' | 'cache' | 'fallback';
  agyVersion?: string;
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
  /** 磁盘上是否仍存在插件目录（停用后为 true，物理删除后为 false） */
  availableOnDisk?: boolean;
  pluginPath: string;
  dataDir: string;
  agyBin: string;
  agyVersion: string;
  config: AntigravityConfig;
  accounts: AntigravityAccount[];
  preferredByFamily: Partial<Record<AntigravityModelFamily, string>>;
  catalog: AntigravityModelCatalog;
  activeLogin: AntigravityActiveLogin | null;
}

export interface AntigravityQuotaAccountResult {
  accountId: string;
  ok: boolean;
  error?: string;
}

export interface AntigravityQuotaRefreshResult {
  ok: boolean;
  state: AntigravityState;
  results: AntigravityQuotaAccountResult[];
}

export interface AntigravityAddAccountResult {
  account: AntigravityAccount;
  state: AntigravityState;
}

export interface AntigravityLoginEvent {
  accountId: string;
  status: AntigravityLoginStatus;
  authUrl?: string | null;
  message?: string;
  email?: string | null;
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

declare global {
  interface Window {
    /** 仅在 Electron 原生桌面壳子内存在；普通浏览器直接打开时为 undefined */
    piShell?: PiShellApi;
  }
}
