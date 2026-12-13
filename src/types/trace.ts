/**
 * ============================================================
 * 【模块说明】Pi Shell 原生全量分层轨迹 — 核心共享类型契约
 * 【文件位置】src/types/trace.ts
 * 【核心职责】
 *   1. 严格联合定义 Pi v1.9.1 原生全部 11 种持久化 SessionEntry（对齐 docs/session-format.md）；
 *   2. 定义实时遥测状态机（LiveTelemetryStore）对外暴露的不可变快照契约；
 *   3. 定义「从宏观到微观」4 层只读视图模型 SessionTraceModel：
 *      - Layer 0 (loadout): 开局装备底座、System Prompt Replay 与中途热变更 Diff
 *      - Layer 1 (summary): 有效总耗时、总账指标、全口径 Token/缓存省流率与彩色耗时占比条
 *      - Layer 2 (turns / archivedTurns / milestones): 轮次故事卡片、压缩前历史归档与特殊事件横幅
 *      - Layer 3 (nodeMap): O(1) 右侧检查器节点映射（7 类白话详情 + 100% 原生 JSON + 聊天定位锚点）
 * ============================================================
 */

import type {
  PiAgentMessage,
  PiAssistantDiagnostic,
  PiImageContent,
  PiMcpExposure,
  PiNestedToolCallRecord,
  PiTextContent,
  PiThinkingLevel,
  PiToolDeclaration,
  PiUsage,
} from './pi';

// ============================================================
// 一、Pi v1.9.1 原生持久化 SessionEntry（全部 11 种 + Header）
// ============================================================

/** JSONL 首行会话头（非树节点，不含 id/parentId） */
export interface PiSessionHeader {
  type: 'session';
  version?: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

/** 所有树状持久化条目的公共基类 */
export interface PiSessionEntryBase {
  /** 条目类型鉴别字段 */
  type: string;
  /** 节点唯一 ID（通常为 8 位十六进制串，也可能回退为完整 UUID） */
  id: string;
  /** 父节点 ID（根节点为 null；支持 resetLeaf 产生的多根节点树） */
  parentId: string | null;
  /** ISO 8601 落盘时间戳 */
  timestamp: string;
}

/** 1. 对话消息条目（涵盖 system / user / assistant / toolResult / bashExecution / custom 等） */
export interface PiSessionMessageEntry extends PiSessionEntryBase {
  type: 'message';
  message: PiAgentMessage;
}

/** 2. 模型切换条目 */
export interface PiModelChangeEntry extends PiSessionEntryBase {
  type: 'model_change';
  provider: string;
  modelId: string;
}

/** 3. 思考强度切换条目 */
export interface PiThinkingLevelChangeEntry extends PiSessionEntryBase {
  type: 'thinking_level_change';
  thinkingLevel: PiThinkingLevel | string;
}

/** 4. 独立模型计费条目（如后台缓存预热 cache_warm，不参与对话上下文，但计入总账） */
export interface PiUsageEntry extends PiSessionEntryBase {
  type: 'usage';
  /** 操作分类标识（如 "cache_warm" 或扩展自定义类型） */
  kind: string;
  provider: string;
  model: string;
  usage: PiUsage;
  /** 可选人类可读补充说明 */
  note?: string;
}

/** 默认压缩/分支摘要 details 结构 */
export interface PiSummaryDetails {
  readFiles?: string[];
  modifiedFiles?: string[];
  [key: string]: unknown;
}

/** 5. 上下文压缩检查点条目（包含压缩摘要、保留起点与完整 systemMessage 检查点） */
export interface PiCompactionEntry<T = PiSummaryDetails> extends PiSessionEntryBase {
  type: 'compaction';
  summary: string;
  /** 压缩后最早保留的条目 ID（若等于自身 ID 则表示不保留之前任何条目） */
  firstKeptEntryId: string;
  /** 压缩前的上下文 Token 估算值 */
  tokensBefore: number;
  /** 压缩实现附带的扩展元数据（默认包含 readFiles / modifiedFiles） */
  details?: T;
  /** 生成压缩摘要本身的模型消耗（计入整场会话总账） */
  usage?: PiUsage;
  /** 是否由扩展钩子生成 */
  fromHook?: boolean;
  /** 压缩边界处的完整 System Prompt 与工具检查点（旧版会话可能缺省） */
  systemMessage?: PiAgentMessage;
}

/** 6. 仅追加型上下文裁剪/替换条目（不修改原始历史，仅作用于后续模型上下文投影） */
export interface PiContextEditEntry extends PiSessionEntryBase {
  type: 'context_edit';
  /** 被定向编辑的历史条目 ID */
  targetId: string;
  /** null 表示从后续上下文彻底剔除；非 null 表示替换该条目的消息内容 */
  replacement: {
    content: PiAgentMessage['content'];
  } | null;
}

/** 7. 跨分支切换摘要条目（由 /tree 切换分支时生成，保留废弃分支的探索结论） */
export interface PiBranchSummaryEntry<T = PiSummaryDetails> extends PiSessionEntryBase {
  type: 'branch_summary';
  /** 被总结的旧分支原叶子节点 ID */
  fromId: string;
  summary: string;
  details?: T;
  usage?: PiUsage;
  fromHook?: boolean;
}

/** 8. 扩展持久化状态条目（不参与 LLM 上下文，如 pi.virtual-model-state） */
export interface PiCustomEntry<T = unknown> extends PiSessionEntryBase {
  type: 'custom';
  customType: string;
  data?: T;
}

/** 9. 扩展注入上下文消息条目（参与 LLM 上下文，display 控制是否在 TUI 显示） */
export interface PiCustomMessageEntry<T = unknown> extends PiSessionEntryBase {
  type: 'custom_message';
  customType: string;
  content: string | Array<PiTextContent | PiImageContent>;
  details?: T;
  display: boolean;
}

/** 10. 用户书签/标签条目（label 为 undefined 表示清除原标签） */
export interface PiLabelEntry extends PiSessionEntryBase {
  type: 'label';
  targetId: string;
  label: string | undefined;
}

/** 11. 会话元数据条目（如 /name 重命名） */
export interface PiSessionInfoEntry extends PiSessionEntryBase {
  type: 'session_info';
  name?: string;
}

/** Pi v1.9.1 原生全部 11 种树状持久化条目的严格联合类型 */
export type PiSessionEntry =
  | PiSessionMessageEntry
  | PiModelChangeEntry
  | PiThinkingLevelChangeEntry
  | PiUsageEntry
  | PiCompactionEntry
  | PiContextEditEntry
  | PiBranchSummaryEntry
  | PiCustomEntry
  | PiCustomMessageEntry
  | PiLabelEntry
  | PiSessionInfoEntry;

/** 原始 JSONL 文件行条目（含首行 SessionHeader） */
export type PiFileEntry = PiSessionHeader | PiSessionEntry;

// ============================================================
// 二、实时遥测状态机（LiveTelemetryStore）共享快照类型
// ============================================================

/** 单条助手回复的实时精确计时与速率遥测 */
export interface LiveAssistantTelemetry {
  /** 内部匹配唯一键（优先 responseId，其次时间戳键） */
  key: string;
  /** message_start 时的单调时钟（ms） */
  startMono: number;
  /** message_start 时的挂钟时间戳（ms） */
  wallTimestamp: number;
  /** 消息本身携带的 timestamp（若有） */
  messageTimestamp?: number;
  /** 首字到达时间（ms，收到首个 thinking_delta / text_delta / toolcall_start 锁定） */
  ttftMs: number | null;
  /** 思考阶段累计耗时（ms，从 thinking_start 到 thinking_end 累加） */
  thinkingDurationMs: number;
  /** 本条助手回复完整生成耗时（ms） */
  generationDurationMs: number | null;
  /** 输出吞吐速率（tokens / 秒） */
  tokensPerSecond: number | null;
  /** 流式累计字符数（供厂商未实时报 usage.output 时平滑估算） */
  streamCharCount: number;
  /** 当前是否仍在流式输出中 */
  isStreaming: boolean;
  /** 厂商响应 ID（用于与落盘 AssistantMessage 精准缝合） */
  responseId?: string;
  /** 请求模型 ID */
  model?: string;
  /** 最新捕获的 Usage 快照 */
  usage?: PiUsage;
  /** 开始流式时对应的父级 leafId 锚点 */
  anchorAfterEntryId: string | null;
}

/** 单个工具调用的实时精确计时与局部输出遥测 */
export interface LiveToolTelemetry {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  /** tool_execution_start 时的单调时钟（ms） */
  startMono: number;
  /** 挂钟开始时间戳（ms） */
  startedAt: number;
  /** 挂钟结束时间戳（ms） */
  endedAt?: number;
  /** 精确执行耗时（ms，优先使用 Pi 官方 tool_execution_end.durationMs） */
  durationMs?: number;
  /** durationMs 是否直接来自 Pi 官方单调时钟上报 */
  isDurationOfficial: boolean;
  /** 最新局部流式输出文本 */
  partialOutput: string;
  /** 完成后的最终返回对象（保留供检查器查看） */
  finalResult?: unknown;
  /** 是否报错 */
  isError: boolean;
}

/** 不落盘的瞬态运行事件（重试、压缩过程/失败、扩展异常、直接 bash 流更新） */
export type LiveTransientEventKind =
  | 'auto_retry'
  | 'summarization_retry'
  | 'compaction_transient'
  | 'extension_error'
  | 'bash_execution_update';

export interface LiveTransientEvent {
  /** 瞬态事件唯一 ID */
  id: string;
  kind: LiveTransientEventKind;
  /** 事件发生或最近更新的挂钟时间戳（ms） */
  timestamp: number;
  /** 事件发生时对应的最近已落盘 entryId（用于精准锚定进对应轮次） */
  anchorAfterEntryId: string | null;
  /** 当前状态 */
  status: 'running' | 'done' | 'error' | 'warning' | 'info';
  /** 简短人话标题 */
  title: string;
  /** 补充详情说明 */
  detail?: string;
  /** 重试相关字段 */
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
  errorMessage?: string;
  finalError?: string;
  retrySuccess?: boolean;
  /** 压缩相关字段 */
  compactionReason?: 'manual' | 'threshold' | 'overflow' | string;
  estimatedTokensAfter?: number;
  tokensBefore?: number;
  aborted?: boolean;
  willRetry?: boolean;
  /** 摘要重试来源 */
  retrySource?: 'compaction' | 'branchSummary' | string;
  /** 扩展异常字段 */
  extensionPath?: string;
  extensionEvent?: string;
  /** 原始 RPC 事件列表（用于第 3 层 JSON 100% 透传） */
  rawEvents: Array<Record<string, unknown>>;
}

/** 单个会话的实时遥测只读快照 */
export interface SessionLiveTelemetrySnapshot {
  sessionId: string;
  /** 每次状态变更递增，便于 React 轻量判断刷新 */
  version: number;
  /** 当前正在流式输出的助手遥测（无流式时为 null） */
  activeAssistant: LiveAssistantTelemetry | null;
  /** 已完成的助手遥测索引（键可为 responseId 或 ts:<timestamp>） */
  assistantByKey: Record<string, LiveAssistantTelemetry>;
  /** 按时间顺序记录的助手遥测列表（供邻近时间戳兜底缝合） */
  assistantList: LiveAssistantTelemetry[];
  /** 按 toolCallId 索引的工具实时/历史遥测 */
  toolsByCallId: Record<string, LiveToolTelemetry>;
  /** 按发生顺序记录的不落盘瞬态事件列表 */
  transientEvents: LiveTransientEvent[];
}

// ============================================================
// 三、公共基础枚举与通用辅助结构
// ============================================================

/** 压缩区域归属（对齐 Pi buildContextEntries 三段语义） */
export type TraceCompactionRegion =
  | 'archived_before_compaction'
  | 'kept_before_compaction'
  | 'active_after_compaction'
  | 'active';

/** 轨迹来源分类（与简版抽屉 100% 对齐） */
export type TraceNodeCategory = 'pi_core' | 'mcp' | 'skill' | 'rule' | 'extension' | 'system';

/** 彩色耗时占比条 5 类语义分类 */
export type TraceTimeCategory =
  | 'thinking'
  | 'generation'
  | 'core_tool'
  | 'external_tool'
  | 'overhead';

/** 节点大类（第 2/3 层统一分类） */
export type TraceNodeKind =
  | 'system'
  | 'user'
  | 'thinking'
  | 'tool'
  | 'assistant'
  | 'compaction'
  | 'branch_summary'
  | 'state_event'
  | 'bash_execution';

/** 能力点亮状态项（与 traceAnalyzer.ts 保持完全一致的字段结构） */
export interface TraceCapabilityCheckItem {
  id: string;
  kind: 'mcp' | 'skill' | 'rule';
  name: string;
  hint?: string;
  status: 'hit' | 'assembled' | 'standby' | 'disabled';
  hitCount: number;
  meta?: string;
}

/** 上下文裁剪/替换标注（来自 ContextEditEntry 重放） */
export interface TraceContextEditMark {
  mode: 'omitted' | 'replaced';
  editEntryId: string;
  editNodeId?: string;
  editTimestamp?: number;
  replacementPreview?: string;
}

/** 分叉点信息（某节点在完整树中有多个子分支） */
export interface TraceBranchForkInfo {
  /** 该节点的直接子分支总数（>= 2） */
  branchCount: number;
  /** 除当前活跃主线外的旁路分支数量 */
  siblingCount: number;
  /** 旁路兄弟分支的首句预览清单 */
  siblings: Array<{
    entryId: string;
    preview: string;
    timestamp?: number;
  }>;
}

/** 多模态图片轻量描述符（列表层只读 mimeType 与字节估算，选中节点时再解码渲染） */
export interface TraceImageDescriptor {
  mimeType: string;
  /** 纯 Base64 字符串（不带 data: 前缀） */
  data: string;
  /** 估算原始二进制大小（字节） */
  approxBytes: number;
}

/** 文件访问/变更汇总条目（Windows 路径已归一化去重） */
export interface TraceFileSummary {
  /** 保留首次出现的原始展示路径 */
  path: string;
  /** Windows 大小写与斜杠归一化后的唯一键 */
  normalizedKey: string;
  /** 文件名 */
  basename: string;
  /** 操作类型（write > edit > read） */
  action: 'read' | 'write' | 'edit';
  /** 本会话累计命中次数 */
  count: number;
  /** 是否补充自 Compaction/BranchSummary details */
  fromCompactionDetails?: boolean;
}

/** 跳转回主聊天流的精准锚点 */
export interface TraceJumpAnchor {
  toolCallId?: string;
  messageIndex?: number;
  entryId?: string;
  /** 当该节点属于已压缩归档的历史轮次时，指向对应的 CompactionEntry ID */
  compactedIntoEntryId?: string;
  /** 若已知压缩卡片在当前 messages 中的下标，附带此索引 */
  compactionMessageIndex?: number;
}

// ============================================================
// 四、Layer 0：开局与环境底座（Session Loadout & System Replay）
// ============================================================

/** System Prompt 单个命名分段（已完成 XML 外壳自动剥离与中文标题映射） */
export interface TraceSystemSectionItem {
  /** 原生分段键名（如 preamble / tools / rules / docs / model / cwd / project_context / skills / mcp_servers） */
  key: string;
  /** 中文友好分段标题 */
  title: string;
  /** 原始含 XML 标签内容 */
  rawContent: string;
  /** 剥离外层同名 XML 标签后的纯净内容 */
  cleanContent: string;
  /** 字符数 */
  charCount: number;
  /** 估算 Token 数 */
  estimatedTokens: number;
  /** 最近一次写入或更新该段的 entryId */
  sourceEntryId?: string;
}

/** 单次中途 SystemMessage 变更对某一分段造成的前后 Diff */
export interface TraceSystemSectionDiff {
  key: string;
  title: string;
  changeType: 'added' | 'updated' | 'removed';
  beforeCleanContent: string;
  afterCleanContent: string;
  beforeTokens: number;
  afterTokens: number;
}

/** 单次 System Prompt 初始化或中途热变更补丁记录 */
export interface TraceSystemPatchRecord {
  /** 对应 nodeMap 中的 nodeId */
  id: string;
  entryId: string;
  timestamp?: number;
  /** 是否为本会话首次系统声明 */
  isInitial: boolean;
  /** 是否来源于 CompactionEntry.systemMessage 检查点 */
  fromCompactionCheckpoint?: boolean;
  /** 一句话白话变更摘要 */
  summary: string;
  sectionDiffs: TraceSystemSectionDiff[];
  toolsAdded: PiToolDeclaration[];
  toolsRemoved: string[];
}

/** 当前生效的单个工具声明及其调用统计 */
export interface TraceLoadoutToolItem {
  name: string;
  group: 'builtin' | 'mcp' | 'extension';
  /** MCP 服务器名称（仅 group === 'mcp'） */
  serverName?: string;
  /** 暴露策略（如 direct / deferred / codemode） */
  exposure?: PiMcpExposure | 'direct';
  description?: string;
  parameters?: Record<string, unknown>;
  addedAtEntryId?: string;
  /** 在当前活跃轨迹中被调用的次数 */
  hitCount: number;
}

/** 第 0 层完整视图模型：开局与环境底座 */
export interface TraceLoadoutLayer {
  /** 1. 身份与工作区摘要 */
  identity: {
    modelId?: string;
    modelName?: string;
    provider?: string;
    thinkingLevel?: string;
    cwd?: string;
    sessionName?: string;
    sessionId?: string;
  };
  /** 是否从持久化条目中还原出了 SystemMessage */
  hasPersistedSystemMessage: boolean;
  /** 是否使用了 forceSystemPrompt（整体存入 content 而无 sections） */
  isForcedPrompt: boolean;
  forcedPromptContent?: string;
  /** 按序重放后的当前生效全部分段 */
  sections: TraceSystemSectionItem[];
  /** 当前完整 System Prompt 估算总 Token */
  totalPromptEstimatedTokens: number;
  /** 当前生效的全部工具声明（平铺） */
  activeTools: TraceLoadoutToolItem[];
  /** 按内置 / MCP / 扩展分组的工具箱 */
  toolGroups: {
    builtin: TraceLoadoutToolItem[];
    mcp: TraceLoadoutToolItem[];
    extension: TraceLoadoutToolItem[];
  };
  /** AGENTS.md / Skills / MCP 交叉印证能力点亮矩阵 */
  capabilities: TraceCapabilityCheckItem[];
  /** 2. 遵守的规矩（规则文件清单） */
  ruleFiles: Array<{
    label: string;
    filePath: string;
    scope: 'global' | 'project';
    inSystemPrompt: boolean;
    hitCount: number;
  }>;
  /** 3. 外部连接器（MCP 清单，含白话策略说明） */
  mcpServers: Array<{
    name: string;
    enabled: boolean;
    exposure: PiMcpExposure;
    exposureLabel: string;
    description?: string;
    hitCount: number;
    activeToolCount: number;
  }>;
  /** 4. 待命技能包（Skills 清单） */
  skills: Array<{
    name: string;
    scope: 'global' | 'project';
    description?: string;
    filePath: string;
    inSystemPrompt: boolean;
    hitCount: number;
  }>;
  /** 所有 SystemMessage 声明与中途热更新补丁（按时间序） */
  patches: TraceSystemPatchRecord[];
  /** 开局系统节点 ID（供点击装备栏直接打开第 3 层检查器） */
  initialSystemNodeId?: string;
}

// ============================================================
// 五、Layer 1：整场总账与交互式彩色耗时占比条
// ============================================================

/** 彩色耗时占比条上的单个时间切片（按时间先后顺序排列） */
export interface TraceTimeBarSegment {
  id: string;
  /** 对应的 nodeMap 节点 ID（点击即可平滑滚动至第 2 层并在第 3 层打开详情） */
  nodeId: string;
  turnNo?: number;
  category: TraceTimeCategory;
  /** 悬停提示文案（如 "第 3 轮 · 跑命令 npm run build"） */
  label: string;
  /** 该切片耗时（ms） */
  durationMs: number;
  /** 是否由历史时间戳推算（UI 展示 ~ 前缀） */
  isEstimated: boolean;
  /** 占有效总耗时的百分比（0~100） */
  percent: number;
  status: 'running' | 'done' | 'error' | 'info' | 'warning';
}

/** 耗时条下方的 5 类分类汇总图例项 */
export interface TraceTimeCategoryLegend {
  category: TraceTimeCategory;
  label: string;
  durationMs: number;
  percent: number;
  count: number;
}

/** 全口径 Token 与缓存省流率及费用汇总 */
export interface TraceTokenTotals {
  input: number;
  /** 输出 Token 总量（已包含 reasoning，绝不二次相加！） */
  output: number;
  /** 思考推理 Token 总量（output 的子集，仅供占比展示，严禁与 output 叠加） */
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  totalTokens: number;
  /** 缓存省流率：cacheRead / (input + cacheRead) 的百分比（0~100），无输入时为 null */
  cacheHitRate: number | null;
  /** 累计估算费用（美元） */
  costUsd: number;
  /** 费用是否大于 0（为 false 时 UI 隐藏金额避免 $0.000 噪音） */
  showCost: boolean;
  /** 各类来源的 Token 分项统计 */
  breakdown: {
    assistantTokens: number;
    nestedToolTokens: number;
    summaryTokens: number;
    standaloneUsageTokens: number;
  };
}

/** 第 1 层完整视图模型：整场总账与耗时分布 */
export interface TraceSummaryLayer {
  /** 有效执行总耗时（ms，按轮次分段求和，严格剔除用户空闲停顿） */
  activeDurationMs: number;
  /** 有效总耗时中是否包含历史推算成分 */
  isDurationEstimated: boolean;
  /** 总轮次数（归档 + 活跃） */
  turnCount: number;
  /** 当前活跃上下文轮次数 */
  activeTurnCount: number;
  /** 压缩前已归档轮次数 */
  archivedTurnCount: number;
  /** 思考推理块总次数 */
  thinkingCount: number;
  /** 工具动手总次数 */
  toolCallCount: number;
  /** 报错总次数（含工具失败、模型报错、扩展异常） */
  errorCount: number;
  /** 自动重试总次数 */
  retryCount: number;
  /** 读取过的文件汇总 */
  readFiles: TraceFileSummary[];
  /** 新建或修改过的文件汇总 */
  modifiedFiles: TraceFileSummary[];
  /** 全口径 Token 与费用汇总 */
  tokens: TraceTokenTotals;
  /** 当前上下文脑容量水位与压缩次数 */
  contextUsage: {
    tokens: number | null;
    contextWindow: number | null;
    percent: number | null;
    compactionCount: number;
  };
  /** 按时间顺序切分的彩色耗时占比条切片 */
  timeBarSegments: TraceTimeBarSegment[];
  /** 5 类语义耗时百分比汇总图例 */
  timeBarLegend: TraceTimeCategoryLegend[];
  /** 最近一次测得的输出速率（tok/s） */
  latestTps: number | null;
  /** 最近一次测得的精确首字延迟（ms，历史重载无实时缓存时诚实为 null） */
  latestTtftMs: number | null;
}

// ============================================================
// 六、Layer 2：按轮次故事线卡片与轮次间里程碑横幅
// ============================================================

/** 嵌套子工具调用展示记录 */
export interface TraceNestedCallItem extends PiNestedToolCallRecord {
  /** 翻译后的简洁中文人话描述 */
  humanTitle: string;
}

/** 轮次故事卡片内部的一条时间线事件（AI 想 / AI 做 / AI 答 / 瞬态微条等） */
export interface TraceTimelineItem {
  /** 节点全局唯一 ID（与 nodeMap[id] 一一对应） */
  id: string;
  kind:
    | 'thinking'
    | 'tool'
    | 'assistant'
    | 'system_patch'
    | 'retry'
    | 'extension_error'
    | 'bash_execution'
    | 'custom_message'
    | 'state_change'
    | 'usage_notice'
    | 'custom_state';
  category: TraceNodeCategory;
  timeCategory: TraceTimeCategory;
  /** 极简短来源标（如 Pi / MCP·playwright / Skill / 规则 / 扩展 / 模型 / 内核） */
  originTag: string;
  /** 动作微色标（如 读文件 / 改代码 / 跑命令 / 浏览器 / 思考 / 回复） */
  actionBadge: string;
  /** 完整来源描述 */
  sourceLabel: string;
  /** 单行人话动作摘要 */
  title: string;
  /** 副标题或辅助路径/参数信息 */
  subtitle?: string;
  status: 'running' | 'done' | 'error' | 'info' | 'warning';
  timestamp?: number;
  durationMs?: number;
  /** 耗时是否由历史时间戳推算（UI 显示 ~ 前缀） */
  isDurationEstimated?: boolean;
  isStreaming?: boolean;
  /** 是否属于默认隐藏的底层 custom 状态持久化记录 */
  isLowLevelCustom?: boolean;
  entryId?: string;
  toolCallId?: string;
  messageIndex?: number;
  compactionRegion: TraceCompactionRegion;
  /** LabelEntry 书签文本 */
  label?: string;
  /** ContextEditEntry 裁剪/替换标注 */
  contextEdit?: TraceContextEditMark;
  /** 分叉点标记 */
  branchFork?: TraceBranchForkInfo;
  /** 代码修改红绿行统计（仅 edit / write） */
  diffStat?: { added: number; removed: number; isEstimated?: boolean };
  /** 思考节点摘要元信息 */
  thinkingMeta?: {
    charCount: number;
    redacted: boolean;
    hasEncryptedSignature: boolean;
    intent: string;
  };
  /** 助手回复摘要元信息 */
  assistantMeta?: {
    preview: string;
    stopReason?: string;
    stopReasonLabel?: string;
    model?: string;
    responseModel?: string;
    tokensPerSecond?: number | null;
    ttftMs?: number | null;
    totalTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
  };
  /** 工具内部嵌套子调用树（ToolResultMessage.nestedCalls） */
  nestedCalls?: {
    calls: TraceNestedCallItem[];
    complete: boolean;
    nestedUsage?: PiUsage;
  };
  /** 报错精简首行摘要 */
  errorSnippet?: string;
  /** 同类连续动作折叠后的计数（默认 1，>1 时可点击展开明细） */
  repeatCount: number;
  /** 当 repeatCount > 1 时保留全部原始子步骤，供全景展开明细 */
  collapsedChildren?: TraceTimelineItem[];
  /** 关联文件路径（便于快捷预览） */
  filePath?: string;
  /** 结果中是否包含内联图片（如浏览器截图） */
  hasInlineImages?: boolean;
  /** custom_message 且 display === false 时的隐式注入标记 */
  isHiddenFromTui?: boolean;
  /** bashExecution 且 excludeFromContext === true 时的仅本地标记 */
  excludeFromContext?: boolean;
}

/** 单轮用户提问故事卡片（你问 → AI 想 → AI 做 → AI 答） */
export interface TraceTurnCard {
  id: string;
  /** 全会话顺序轮次编号（从 1 开始） */
  turnNo: number;
  /** 用户提问节点在 nodeMap 中的 ID（若本轮非用户提问开头则为 undefined） */
  userNodeId?: string;
  userEntryId?: string;
  /** 用户提问首行白话预览 */
  userPreview: string;
  /** 用户提问完整正文 */
  userFullText: string;
  /** 用户提问附带的图片或工作区文件胶囊 */
  userAttachments: Array<{
    kind: 'image' | 'file';
    label: string;
    filePath?: string;
    approxBytes?: number;
  }>;
  timestamp?: number;
  endTimestamp?: number;
  /** 本轮有效执行总耗时（ms） */
  durationMs: number;
  isDurationEstimated: boolean;
  /** 本轮主响应模型名称 */
  modelLabel?: string;
  /** 本轮使用的思考强度 */
  thinkingLevel?: string;
  status: 'running' | 'done' | 'error' | 'aborted';
  isStreaming?: boolean;
  compactionRegion: TraceCompactionRegion;
  /** 若该轮次已被压缩归档，指向对应的 CompactionEntry ID */
  compactedIntoEntryId?: string;
  /** 挂在用户提问节点上的书签 */
  label?: string;
  /** 挂在用户提问节点上的上下文裁剪/替换标注 */
  contextEdit?: TraceContextEditMark;
  /** 用户提问节点或其父处的分叉信息 */
  branchFork?: TraceBranchForkInfo;
  /** 完整未折叠时间线明细 */
  items: TraceTimelineItem[];
  /** 同类连续动作折叠后的紧凑时间线（保留 collapsedChildren 以便按需展开） */
  collapsedItems: TraceTimelineItem[];
  /** 本轮汇总计数 */
  counts: {
    thinking: number;
    tools: number;
    errors: number;
    retries: number;
  };
  /** 本轮 Token 与费用汇总（reasoning 不重复计入 totalTokens） */
  tokens: {
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    costUsd: number;
  };
  jumpAnchor?: TraceJumpAnchor;
}

/** 轮次间纤薄中轴横幅（独立压缩 / 分支摘要 / 后台缓存预热 / 切模型 / 重命名 / 底层 custom 等） */
export interface TraceMilestoneBanner {
  /** 与 nodeMap[id] 一一对应 */
  id: string;
  kind:
    | 'compaction'
    | 'branch_summary'
    | 'model_thinking_change'
    | 'usage'
    | 'system_patch'
    | 'session_info'
    | 'custom_message'
    | 'custom_state'
    | 'bash_execution'
    | 'retry'
    | 'extension_error';
  orderIndex: number;
  title: string;
  subtitle?: string;
  badge?: string;
  tone: 'amber' | 'teal' | 'blue' | 'zinc' | 'rose' | 'violet';
  timestamp?: number;
  entryId?: string;
  isLowLevelCustom?: boolean;
  compactionRegion: TraceCompactionRegion;
  label?: string;
  branchFork?: TraceBranchForkInfo;
  compactionMeta?: {
    tokensBefore: number;
    estimatedTokensAfter?: number;
    savedPercent?: number;
    firstKeptEntryId: string;
    archivedTurnCount: number;
    readFiles: string[];
    modifiedFiles: string[];
  };
  jumpAnchor?: TraceJumpAnchor;
}

/** 第 2 层故事流统一排布元素（已按真实时序混排） */
export type TraceStoryElement =
  | { kind: 'turn'; turn: TraceTurnCard }
  | { kind: 'milestone'; milestone: TraceMilestoneBanner };

/** 压缩前归档分组箱摘要 */
export interface TraceArchivedCompactionInfo {
  entryId: string;
  nodeId: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
  savedPercent?: number;
  archivedTurnCount: number;
  firstKeptEntryId: string;
  summaryPreview: string;
  timestamp?: number;
}

// ============================================================
// 七、Layer 3：右侧详情检查器节点契约（7 类白话详情 + 原生 JSON）
// ============================================================

/** 单次 edit 替换对（供 UI 配合 diffLines 渲染带阈值保护的红绿 Diff） */
export interface TraceEditPair {
  oldText: string;
  newText: string;
  addedLines: number;
  removedLines: number;
  /** oldText + newText 总行数，用于 UI 超过 1200 行时自动折叠或降级 */
  totalLines: number;
  isLargeDiff: boolean;
}

/** 白话详情 1：开局 / System 热更新节点 */
export interface TraceSystemPlainDetail {
  kind: 'system';
  summary: string;
  isInitial: boolean;
  fromCompactionCheckpoint: boolean;
  sections: TraceSystemSectionItem[];
  sectionDiffs: TraceSystemSectionDiff[];
  toolsAdded: PiToolDeclaration[];
  toolsRemoved: string[];
  forcedPromptContent?: string;
}

/** 白话详情 2：用户提问节点 */
export interface TraceUserPlainDetail {
  kind: 'user';
  text: string;
  images: TraceImageDescriptor[];
  attachedFiles: Array<{ path: string; basename: string }>;
  explicitSkillName?: string;
}

/** 白话详情 3：AI 思考推理节点 */
export interface TraceThinkingPlainDetail {
  kind: 'thinking';
  intent: string;
  thinkingText: string;
  redacted: boolean;
  hasEncryptedSignature: boolean;
  charCount: number;
  durationMs?: number;
  isDurationEstimated?: boolean;
}

/** 白话详情 4：AI 动手（工具调用 + 结果配对）与直接终端命令节点 */
export interface TraceToolPlainDetail {
  kind: 'tool';
  toolName: string;
  toolCallId?: string;
  category: TraceNodeCategory;
  sourceLabel: string;
  actionSummary: string;
  status: 'running' | 'done' | 'error';
  durationMs?: number;
  isDurationEstimated?: boolean;
  resultBytes: number;
  resultLineCount: number;
  args: Record<string, unknown>;
  /** 扁平化的结构化参数键值表（便于白话渲染，告别裸 JSON 花括号） */
  argEntries: Array<{ key: string; valuePreview: string; isLong: boolean }>;
  filePath?: string;
  /** edit 专属：保留原始 oldText / newText 替换对（兼容单段与 edits[] 多段） */
  editPairs?: TraceEditPair[];
  /** write 专属：写入内容轻量预览 */
  writePreview?: {
    content: string;
    lineCount: number;
    byteSize: number;
    truncated: boolean;
  };
  /** bash / bashExecution 专属字段 */
  bashCommand?: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  fullOutputPath?: string;
  excludeFromContext?: boolean;
  /** 工具返回文本（保留完整引用 + 安全预览切片） */
  resultText: string;
  resultPreviewText: string;
  isResultLarge: boolean;
  isError: boolean;
  errorMessage?: string;
  /** 工具返回中包含的内联多模态图片（如 playwright 截图） */
  inlineImages: TraceImageDescriptor[];
  /** 工具内部嵌套子调用树 */
  nestedCalls?: {
    calls: TraceNestedCallItem[];
    complete: boolean;
  };
  nestedUsage?: PiUsage;
  details?: unknown;
}

/** 白话详情 5：AI 回复正文与账单节点 */
export interface TraceAssistantPlainDetail {
  kind: 'assistant';
  text: string;
  model?: string;
  responseModel?: string;
  provider?: string;
  api?: string;
  thinkingLevel?: string;
  providerThinkingLevel?: string;
  stopReason?: string;
  stopReasonLabel: string;
  rawStopReason?: string;
  errorMessage?: string;
  diagnostics?: PiAssistantDiagnostic[];
  usage?: PiUsage;
  tokensPerSecond?: number | null;
  ttftMs?: number | null;
  durationMs?: number;
  isDurationEstimated?: boolean;
  cacheHitRate?: number | null;
  /** reasoning 在 output 中的占比（0~100），明确提醒它已包含在 output 中 */
  reasoningPercentOfOutput?: number | null;
}

/** 白话详情 6：上下文压缩 / 分支摘要检查点节点 */
export interface TraceSummaryPlainDetail {
  kind: 'summary';
  summaryType: 'compaction' | 'branch_summary';
  summaryText: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
  savedPercent?: number;
  firstKeptEntryId?: string;
  fromId?: string;
  fromHook?: boolean;
  readFiles: string[];
  modifiedFiles: string[];
  usage?: PiUsage;
}

/** 白话详情 7：状态变更 / Usage / CustomMessage / ContextEdit / 重试 / 扩展异常节点 */
export interface TraceEventPlainDetail {
  kind: 'event';
  eventType: string;
  /** 三行大白话之一：为什么触发 */
  triggerReason: string;
  /** 三行大白话之二：对 AI 记忆（上下文）的影响 */
  contextImpact: string;
  /** 三行大白话之三：是否产生 Token / 费用开销 */
  tokenImpact: string;
  beforeValue?: string;
  afterValue?: string;
  targetEntryId?: string;
  targetNodeId?: string;
  contentText?: string;
  inlineImages?: TraceImageDescriptor[];
  usage?: PiUsage;
  metaPairs: Array<{ label: string; value: string }>;
}

/** 7 类节点白话详情的严格判别联合 */
export type TracePlainDetail =
  | TraceSystemPlainDetail
  | TraceUserPlainDetail
  | TraceThinkingPlainDetail
  | TraceToolPlainDetail
  | TraceAssistantPlainDetail
  | TraceSummaryPlainDetail
  | TraceEventPlainDetail;

/** Layer 3 节点索引记录（供 TraceInspectorPanel 按 nodeId O(1) 读取） */
export interface TraceNodeRecord {
  id: string;
  kind: TraceNodeKind;
  title: string;
  subtitle?: string;
  badge: string;
  category: TraceNodeCategory;
  status: 'running' | 'done' | 'error' | 'info' | 'warning';
  timestamp?: number;
  durationMs?: number;
  isDurationEstimated?: boolean;
  entryId?: string;
  turnId?: string;
  turnNo?: number;
  compactionRegion: TraceCompactionRegion;
  label?: string;
  contextEdit?: TraceContextEditMark;
  branchFork?: TraceBranchForkInfo;
  filePath?: string;
  /** 结构化白话详情（7 类定制视图） */
  plainDetail: TracePlainDetail;
  /** 100% 原始原生 Entry + 配对块 + 实时遥测快照（零删减、零改名） */
  rawJsonPayload: unknown;
  /** 点击「定位到对话」时使用的精准跳转锚点 */
  jumpAnchor?: TraceJumpAnchor;
}

// ============================================================
// 八、JSON 预览脱敏折叠结果与顶层 SessionTraceModel
// ============================================================

/** JSON 预览中被自动折叠的大字段元信息（支持点击单项按需展开） */
export interface CollapsedJsonField {
  /** JSON 路径（如 "$.toolResultEntry.message.content[1].data"） */
  path: string;
  kind: 'base64_image' | 'long_text';
  mimeType?: string;
  byteLength: number;
  lineCount?: number;
  placeholder: string;
  originalValue: string;
}

/** sanitizeLargeJsonForPreview 的返回结果 */
export interface SanitizedJsonResult {
  /** 折叠大字段后的安全可序列化对象 */
  sanitized: unknown;
  /** 格式化后的安全 JSON 字符串 */
  jsonText: string;
  /** 被自动折叠的大字段列表 */
  collapsedFields: CollapsedJsonField[];
  /** 原始估算总字节数 */
  approxRawBytes: number;
}

/** 完整 4 层只读会话轨迹视图模型（简版抽屉与主画布全景共用单源真相） */
export interface SessionTraceModel {
  sessionId: string;
  leafId: string | null;
  /** 数据构建来源：权威 entries / 降级 messages / 空会话 */
  sourceMode: 'entries' | 'fallback_messages' | 'empty';
  /** 当前是否处于实时流式输出中 */
  isLiveStreaming: boolean;
  /** 原始持久化条目总数 */
  entryCount: number;
  /** 当前活跃主线上的条目总数 */
  activePathLength: number;
  /** 活跃主线上存在的分叉点总数 */
  branchPointCount: number;
  /** 底层 custom 状态持久化记录数量（供“显示底层状态记录 (N)”微开关） */
  lowLevelCustomCount: number;
  /** Layer 0：开局装备底座与 System Prompt Replay */
  loadout: TraceLoadoutLayer;
  /** Layer 1：整场总账与彩色耗时占比条 */
  summary: TraceSummaryLayer;
  /** Layer 2a：当前活跃轮次列表 */
  turns: TraceTurnCard[];
  /** Layer 2b：压缩归档前的早期历史轮次列表（无损保留） */
  archivedTurns: TraceTurnCard[];
  /** 压缩归档箱元数据（仅当存在归档轮次时存在） */
  archivedCompaction?: TraceArchivedCompactionInfo;
  /** Layer 2c：全量轮次间特殊事件横幅 */
  milestones: TraceMilestoneBanner[];
  /** Layer 2d：当前活跃区按真实时序排布好的轮次+横幅混合流 */
  storyStream: TraceStoryElement[];
  /** Layer 2e：压缩前归档区按真实时序排布好的轮次+横幅混合流 */
  archivedStoryStream: TraceStoryElement[];
  /** Layer 3：右侧检查器 O(1) 节点字典 */
  nodeMap: Record<string, TraceNodeRecord>;
  /** 默认推荐选中的节点 ID（如最新动作或开局系统节点） */
  defaultSelectedNodeId?: string;
}
