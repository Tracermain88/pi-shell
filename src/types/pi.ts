/**
 * ============================================================
 * 【模块说明】Pi v1.9.1 原生 RPC 协议与会话数据类型定义
 * 【职责】
 *   100% 对齐 @earendil-works/pi-coding-agent 官方文档：
 *   - docs/rpc.md & docs/rpc-commands.md（命令与状态）
 *   - docs/json.md（流式事件）
 *   - docs/message-types.md（消息与内容块）
 *   - docs/rpc-extension-ui.md（扩展弹窗与通知子协议）
 *   - docs/session-format.md（树状 JSONL 会话格式）
 * 【新手理解】
 *   这份文件是“桌面前端”和“后台 Pi 内核”之间的统一词典，
 *   两边收发的每一条 JSON 消息都严格按这里的字段名核对，避免拼写错位。
 * ============================================================
 */

/** 模型描述对象（来自 get_state / get_available_models） */
export interface PiModel {
  id: string;
  name: string;
  api: string;
  provider: string;
  baseUrl?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

/** Pi 原生思考强度等级 */
export type PiThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** 会话当前运行状态（来自 get_state） */
export interface PiSessionState {
  model?: PiModel;
  thinkingLevel: PiThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode: 'all' | 'one-at-a-time';
  followUpMode: 'all' | 'one-at-a-time';
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  autoCompactionEnabled: boolean;
  messageCount: number;
  pendingMessageCount: number;
}

/** 会话 Token 与上下文窗口统计（来自 get_session_stats） */
export interface PiSessionStats {
  sessionFile?: string;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
}

/** 可发现的原生斜杠命令 / Skills / 扩展命令（来自 get_commands） */
export interface PiSlashCommand {
  name: string;
  description?: string;
  source?: string;
}

/** 图片附件内容块（透传给 prompt / steer / follow_up） */
export interface PiImageContent {
  type: 'image';
  data: string;
  mimeType: string;
}

/** 文本内容块 */
export interface PiTextContent {
  type: 'text';
  text: string;
}

/** 思考过程内容块 */
export interface PiThinkingContent {
  type: 'thinking';
  thinking: string;
  redacted?: boolean;
}

/** 工具调用内容块（Pi 原生 4 工具 read/write/edit/bash 或扩展/MCP 工具） */
export interface PiToolCallContent {
  type: 'toolCall';
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** 单条对话消息的联合类型（精简保留界面展示所需的标准字段） */
export interface PiAgentMessage {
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
  content?: string | Array<PiTextContent | PiImageContent | PiThinkingContent | PiToolCallContent>;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
  summary?: string;
  tokensBefore?: number;
  provider?: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  customType?: string;
  display?: boolean;
  timestamp?: number;
}

/** 会话分支树节点（来自 get_tree） */
export interface PiTreeNode {
  entry: {
    type: string;
    id: string;
    parentId: string | null;
    timestamp: string;
    message?: PiAgentMessage;
    summary?: string;
    name?: string;
    provider?: string;
    modelId?: string;
    thinkingLevel?: string;
  };
  children: PiTreeNode[];
  label?: string;
}

/** 可用于分叉（Fork）的历史用户消息项（来自 get_fork_messages） */
export interface PiForkMessageItem {
  entryId: string;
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
}

/** Pi 原生 Extension UI 请求（来自 extension_ui_request） */
export interface PiExtensionUiRequest {
  type: 'extension_ui_request';
  id: string;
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
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeout?: number;
  notifyType?: 'info' | 'warning' | 'error';
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: string[];
  widgetPlacement?: 'aboveEditor' | 'belowEditor';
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
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  outputText: string;
  durationMs?: number;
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
}

declare global {
  interface Window {
    /** 仅在 Electron 原生桌面壳子内存在；普通浏览器直接打开时为 undefined */
    piShell?: PiShellApi;
  }
}
