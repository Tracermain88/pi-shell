/**
 * ============================================================
 * 【模块说明】Pi Shell 原生全量分层轨迹 — 单源归并纯函数引擎
 * 【文件位置】src/utils/sessionTraceBuilder.ts
 * 【核心职责】
 *   1. buildPersistedSessionTrace：消费权威持久化 entries + leafId + envSnapshot +
 *      sessionStats + sessionState（并支持 fallbackMessages 优雅降级），输出完整 4 层
 *      SessionTraceModel；
 *   2. overlayLiveStreamingTrace（别名 mergeLiveTraceOverlay）：极轻量流式叠加层，
 *      仅增量更新末尾正在流式跳动的轮次卡片与节点，避免高频 delta 重算整场历史；
 *   3. sanitizeLargeJsonForPreview：对 >16KB 文本与 Base64 大图自动折叠保护，杜绝大 JSON 卡顿；
 *   4. toSimpleDrawerReport：将 4 层统一模型无损适配为简版抽屉所需的 ExecutionTraceReport；
 * 【严格遵守的 6 条红线】
 *   1. Usage.reasoning 已包含在 Usage.output 中，绝不执行 output + reasoning 二次相加；
 *   2. 落盘主构建与流式叠加彻底解耦，流式高频更新不重跑历史树回溯；
 *   3. 会话有效总耗时按轮次与步骤分段累加，严禁 lastEntry - firstEntry 把用户空闲算进去；
 *   4. 活跃路径严格从 leafId 沿 parentId 回溯，绝不混入废弃分支；
 *   5. 大 Diff（>1200 行）与大 JSON（>16KB / Base64）全链路保护，不阻塞主线程；
 *   6. Windows 路径统一斜杠、小写并剥离 file:/// 与 #L 行号锚点后再去重与匹配。
 * ============================================================
 */

import { diffLines } from 'diff';
import type {
  LiveToolExecution,
  PiAgentMessage,
  PiContextRuleFile,
  PiEnvironmentSnapshot,
  PiImageContent,
  PiMcpExposure,
  PiMcpServerItem,
  PiNestedToolCallRecord,
  PiSessionState,
  PiSessionStats,
  PiSkillItem,
  PiThinkingContent,
  PiToolCallContent,
  PiToolDeclaration,
  PiUsage,
  SessionLoadout,
} from '../types/pi';
import type {
  CollapsedJsonField,
  LiveAssistantTelemetry,
  LiveToolTelemetry,
  LiveTransientEvent,
  PiBranchSummaryEntry,
  PiCompactionEntry,
  PiContextEditEntry,
  PiCustomEntry,
  PiCustomMessageEntry,
  PiLabelEntry,
  PiModelChangeEntry,
  PiSessionEntry,
  PiSessionInfoEntry,
  PiSessionMessageEntry,
  PiSummaryDetails,
  PiThinkingLevelChangeEntry,
  PiUsageEntry,
  SanitizedJsonResult,
  SessionLiveTelemetrySnapshot,
  SessionTraceModel,
  TraceArchivedCompactionInfo,
  TraceBranchForkInfo,
  TraceCapabilityCheckItem,
  TraceCompactionRegion,
  TraceContextEditMark,
  TraceEditPair,
  TraceFileSummary,
  TraceImageDescriptor,
  TraceJumpAnchor,
  TraceLoadoutLayer,
  TraceLoadoutToolItem,
  TraceMilestoneBanner,
  TraceNestedCallItem,
  TraceNodeCategory,
  TraceNodeRecord,
  TraceStoryElement,
  TraceSummaryLayer,
  TraceSystemPatchRecord,
  TraceSystemSectionDiff,
  TraceSystemSectionItem,
  TraceTimeBarSegment,
  TraceTimeCategory,
  TraceTimeCategoryLegend,
  TraceTimelineItem,
  TraceTokenTotals,
  TraceTurnCard,
} from '../types/trace';
import {
  describeMcpAction,
  extractBriefThinkingIntent,
  extractResultText,
  extractUserMessageText,
  getBaseName,
  PI_CORE_TOOLS,
  PLAN_TOOLS,
  type ExecutionTraceReport,
  type TraceFileEntry,
  type TracePhaseGroup,
  type TraceStepItem,
} from './traceAnalyzer';

// ============================================================
// 一、外部调用输入接口
// ============================================================

/** 持久化主构建函数输入（仅在 entries / leafId / envSnapshot / stats 变化时重新执行） */
export interface BuildPersistedTraceInput {
  /** 会话唯一 ID（缺省时取 sessionState/sessionStats） */
  sessionId?: string;
  /** 来自 Pi RPC `get_entries` 的全量持久化树条目 */
  entries?: PiSessionEntry[];
  /** 当前活跃叶子节点 ID（来自 `get_entries.leafId`） */
  leafId?: string | null;
  /** 开局环境快照（规则文件 / Skills / MCP 清单） */
  envSnapshot?: PiEnvironmentSnapshot | null;
  /** 会话统计摘要（来自 `get_session_stats`） */
  sessionStats?: PiSessionStats | null;
  /** 会话运行状态（来自 `get_state`） */
  sessionState?: PiSessionState | null;
  /** 预览态或无 entries 时的降级消息数组（来自 `get_messages`） */
  fallbackMessages?: PiAgentMessage[];
  /** 已捕获的实时遥测快照（仅用于为已落盘节点补充精确 TTFT/耗时与瞬态重试留痕） */
  liveTelemetry?: SessionLiveTelemetrySnapshot | null;
  /** 当前会话已提交生效的能力装载清单（供尚无持久化 system 条目的空白新会话精准过滤展示） */
  committedLoadout?: SessionLoadout | null;
}

/** 流式轻量叠加函数输入（允许高频调用，绝不重跑历史树回溯） */
export interface LiveStreamingOverlayInput {
  /** 当前正在流式吐字的助手消息 */
  streamingMessage?: PiAgentMessage | null;
  /** 实时执行中的工具表 */
  liveTools?: Record<string, LiveToolExecution>;
  /** 实时遥测快照 */
  liveTelemetry?: SessionLiveTelemetrySnapshot | null;
  /** 可选环境快照（用于识别流式中刚调用的 Skill/MCP） */
  envSnapshot?: PiEnvironmentSnapshot | null;
  /** 前端最新消息列表（用于在增量 get_entries 尚未拉回新 user 条目时开启新轮次，防串入上一轮） */
  latestMessages?: PiAgentMessage[];
  /** 显式传入的待落盘新一轮用户消息（优先于 latestMessages 探测） */
  pendingUserMessage?: PiAgentMessage | null;
}

// ============================================================
// 二、常量与路径/文本/JSON 安全辅助函数
// ============================================================

const SYSTEM_SECTION_TITLES: Record<string, string> = {
  preamble: '核心身份与定位',
  tools: '可用工具说明',
  rules: '核心操作准则',
  docs: 'Pi 文档索引',
  model: '当前运行模型',
  cwd: '工作区目录',
  project_context: '项目规则 (AGENTS.md)',
  skills: '可用技能包 (Skills)',
  mcp_servers: 'MCP 外部服务',
  codemode: '脚本组合 (Codemode)',
  addendum: '附加自定义指令',
  append_system_prompt: '附加自定义指令',
};

const TIME_CATEGORY_LABELS: Record<TraceTimeCategory, string> = {
  thinking: 'AI 思考',
  generation: 'AI 生成与响应',
  core_tool: '内置读写与命令',
  external_tool: 'MCP / 浏览器 / 扩展',
  overhead: '重试 / 压缩 / 异常',
};

const MAX_DIFF_LINES_FOR_EXACT = 1200;
const MAX_RESULT_PREVIEW_CHARS = 4000;
const MAX_WRITE_PREVIEW_CHARS = 8000;
const MAX_ESTIMATED_SINGLE_STEP_MS = 10 * 60 * 1000; // 单步历史推算上限 10 分钟，防止休眠时钟漂移失真

/**
 * 展示/预览用途的跨平台路径归一化纯函数：
 * 1. 处理 file:// 与 file:/// URL（兼容 file:///D:/...），解码 %xx；
 * 2. 剥离 Windows 盘符路径前导斜杠 /D:/... -> D:/...，避免预览拼出 D:\D:\...；
 * 3. 保留原始大小写，供 UI 展示与 onPreviewFile 使用。
 */
export function normalizeDisplayPath(raw: string): string {
  if (!raw) return '';
  let s = raw.trim();
  if (!s) return '';

  if (/^file:\/\//i.test(s)) {
    s = s.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
    try {
      s = decodeURIComponent(s);
    } catch {
      // 含非法百分号编码时保留原串
    }
  }

  // 兼容 Windows 下 /D:/foo 或 /D:\\foo 前导斜杠
  s = s.replace(/^\/([A-Za-z]:[\\/])/, '$1');
  return s;
}

/**
 * Windows 路径大小写与斜杠归一化工具：
 * 1. 剥离 file:/// 与 file:// 前缀并解码；
 * 2. 剥离 #L10 / #L10-L20 行号锚点；
 * 3. 反斜杠转正斜杠、去除末尾斜杠并整体转小写。
 */
export function normalizeWinPath(rawPath: string): string {
  if (!rawPath) return '';
  let s = normalizeDisplayPath(rawPath);
  if (!s) return '';

  // 剥离 #L12 或 #L12-L34 行号锚点
  s = s.replace(/#L\d+(?:-L?\d+)?$/i, '');

  // 统一斜杠方向与大小写
  s = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (s.length > 3 || !/^[a-zA-Z]:\/$/.test(s)) {
    s = s.replace(/\/+$/, '');
  }
  return s.toLowerCase();
}

/** 估算中英文混合文本的 Token 数量（轻量、零依赖） */
function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjkCount += 1;
  }
  const nonCjk = text.length - cjkCount;
  return Math.max(1, Math.round(cjkCount * 0.65 + nonCjk * 0.28));
}

/** 剥离 Pi System Prompt 分段外层的同名 XML 标签（如 <tools>...</tools>） */
function stripSectionXmlWrapper(key: string, raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || key === 'preamble') return trimmed;
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^<${escapedKey}(?:\\s[^>]*)?>\\s*([\\s\\S]*?)\\s*</${escapedKey}>$`, 'i');
  const match = trimmed.match(pattern);
  return match ? match[1].trim() : trimmed;
}

/** 获取 System Prompt 分段的中文友好标题 */
function getSectionChineseTitle(key: string): string {
  return SYSTEM_SECTION_TITLES[key] || `系统段落 (${key})`;
}

/** 格式化 MCP 暴露策略为小白可读文案 */
function formatMcpExposureLabel(exposure: PiMcpExposure): string {
  switch (exposure) {
    case 'direct':
      return '直连可用 (direct)';
    case 'deferred':
      return '按需检索解锁 (deferred)';
    case 'codemode':
      return '脚本组合调用 (codemode)';
    case 'hidden':
      return '已隐藏 (hidden)';
    default:
      return String(exposure);
  }
}

/** 还原 Pi XML 分段中的常见转义字符（&amp; / &lt; / &gt; / &quot; / &apos;） */
function unescapeXmlEntities(text: string): string {
  if (!text || !text.includes('&')) return text;
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 归一化 MCP 服务名（兼容连字符与下划线等价规则，如 chrome-devtools <-> chrome_devtools） */
function normalizeMcpServerKey(name: string): string {
  return (name || '').trim().toLowerCase().replace(/-/g, '_');
}

/** 从持久化 sections.skills 解析出的单条真实注入 Skill */
export interface ParsedPersistedSkillItem {
  name: string;
  description: string;
  filePath: string;
}

/**
 * 从 Pi 持久化的 `sections.skills` 段落中精准解析实际注入给模型的 `<skill>` 清单：
 * - 兼容 XML 缩进、空白与多行描述；
 * - 支持有或无 `<available_skills>` 外层包裹的容错格式；
 * - 自动还原 XML 实体转义并按归一化路径/名称去重。
 */
export function parsePersistedSkillsFromSection(skillsSection: string): ParsedPersistedSkillItem[] {
  if (!skillsSection || !skillsSection.trim()) return [];
  const results: ParsedPersistedSkillItem[] = [];
  const seenKeys = new Set<string>();
  const skillBlockRegex = /<skill\b[^>]*>([\s\S]*?)<\/skill>/gi;

  let match: RegExpExecArray | null;
  while ((match = skillBlockRegex.exec(skillsSection)) !== null) {
    const block = match[1] || '';
    const nameMatch = block.match(/<name\b[^>]*>([\s\S]*?)<\/name>/i);
    const descMatch = block.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i);
    const locMatch =
      block.match(/<location\b[^>]*>([\s\S]*?)<\/location>/i) ||
      block.match(/<path\b[^>]*>([\s\S]*?)<\/path>/i);

    let rawFilePath = locMatch ? unescapeXmlEntities(locMatch[1]).trim() : '';
    if (/^file:\/\//i.test(rawFilePath)) {
      rawFilePath = rawFilePath.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
      try {
        rawFilePath = decodeURIComponent(rawFilePath);
      } catch {
        // 含非法百分号编码时保留原串
      }
      if (/^\/[a-zA-Z]:[\\/]/.test(rawFilePath)) {
        rawFilePath = rawFilePath.slice(1);
      }
    }
    let name = nameMatch ? unescapeXmlEntities(nameMatch[1]).replace(/\s+/g, ' ').trim() : '';
    const description = descMatch
      ? unescapeXmlEntities(descMatch[1]).replace(/\r?\n\s*/g, ' ').trim()
      : '';

    if (!name && rawFilePath) {
      const cleaned = rawFilePath.replace(/\\/g, '/').replace(/\/+$/, '');
      const parts = cleaned.split('/').filter(Boolean);
      if (parts.length >= 2 && parts[parts.length - 1].toLowerCase() === 'skill.md') {
        name = parts[parts.length - 2];
      } else {
        name = getBaseName(rawFilePath);
      }
    }

    if (!name && !rawFilePath) continue;
    const dedupKey = rawFilePath ? `path:${normalizeWinPath(rawFilePath)}` : `name:${name.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    results.push({
      name: name || 'skill',
      description,
      filePath: rawFilePath,
    });
  }

  return results;
}

/** 从持久化 sections.mcp_servers 解析出的单条真实挂载 MCP 服务 */
export interface ParsedPersistedMcpServerItem {
  name: string;
  rawMode?: string;
  exposure?: PiMcpExposure;
  description?: string;
}

/**
 * 从 Pi 持久化的 `sections.mcp_servers` 段落中精准解析实际挂载的 MCP 服务列表：
 * - 标准格式：`- mcp__<name> (<mode>): <desc>`（如 `(tool_search)` / `(codemode)`）；
 * - 容错支持无冒号（`- mcp__<name> (<mode>)`）、无括号（`- mcp__<name>: <desc>`）或纯名称（`- mcp__<name>`）。
 */
export function parsePersistedMcpServersFromSection(
  mcpSection: string
): ParsedPersistedMcpServerItem[] {
  if (!mcpSection || !mcpSection.trim()) return [];
  const byCanon = new Map<string, ParsedPersistedMcpServerItem>();
  const lineRegex = /^\s*[-*]\s+`?mcp__([a-zA-Z0-9_.-]+)`?(?:\s*\(([^)]*)\))?(?:\s*:\s*(.*))?$/;

  for (const rawLine of mcpSection.split(/\r?\n/)) {
    const m = rawLine.match(lineRegex);
    if (!m) continue;
    const rawIdentifier = (m[1] || '').trim();
    if (!rawIdentifier) continue;
    // 若误包含具体工具后缀 mcp__<server>__<tool>，仅截取服务名部分
    const sepIdx = rawIdentifier.indexOf('__');
    const serverName = sepIdx >= 0 ? rawIdentifier.slice(0, sepIdx) : rawIdentifier;
    if (!serverName) continue;

    const rawMode = m[2]?.trim() || undefined;
    const rawDesc = m[3]?.trim() || '';
    const description = rawDesc ? unescapeXmlEntities(rawDesc) : undefined;
    let exposure: PiMcpExposure | undefined;
    if (rawMode) {
      const modeLower = rawMode.toLowerCase();
      if (modeLower === 'tool_search' || modeLower === 'deferred') {
        exposure = 'deferred';
      } else if (modeLower === 'codemode' || modeLower === 'codemode-deferred') {
        exposure = 'codemode';
      } else if (modeLower === 'direct') {
        exposure = 'direct';
      } else if (modeLower === 'hidden') {
        exposure = 'hidden';
      }
    }

    const canonKey = normalizeMcpServerKey(serverName);
    const existing = byCanon.get(canonKey);
    if (!existing) {
      byCanon.set(canonKey, { name: serverName, rawMode, exposure, description });
    } else {
      if (!existing.exposure && exposure) existing.exposure = exposure;
      if (!existing.rawMode && rawMode) existing.rawMode = rawMode;
      if (!existing.description && description) existing.description = description;
    }
  }

  return Array.from(byCanon.values());
}

/**
 * 合并采集 `sections.mcp_servers` 与 `sections.codemode` 中的全部真实挂载 MCP 服务：
 * - Pi 开启 `+codemode` 时，内置 `codemode` 扩展会将连接中/已连接的 `codemode`/`deferred` MCP 命名空间写入
 *   `sections.codemode`（格式 `- mcp__<name>: <desc>` 或 `- mcp__<name> (connecting: ...): <desc>`），
 *   随后内置 `mcp` 扩展会 `delete sections["mcp_servers"]`；
 * - 统一重放合并两段，确保 `+codemode` 常开时既不漏报已启用 MCP，又能在热切换关闭 MCP 时随段落清空动态归零。
 */
function collectPersistedMcpServers(
  mcpServersSection: string,
  codemodeSection: string
): Array<ParsedPersistedMcpServerItem & { fromCodemode?: boolean }> {
  const byCanon = new Map<string, ParsedPersistedMcpServerItem & { fromCodemode?: boolean }>();

  for (const item of parsePersistedMcpServersFromSection(mcpServersSection)) {
    const canon = normalizeMcpServerKey(item.name);
    if (!canon) continue;
    byCanon.set(canon, { ...item, fromCodemode: false });
  }

  for (const item of parsePersistedMcpServersFromSection(codemodeSection)) {
    const canon = normalizeMcpServerKey(item.name);
    if (!canon) continue;
    const existing = byCanon.get(canon);
    if (!existing) {
      byCanon.set(canon, { ...item, fromCodemode: true });
    } else {
      if (!existing.exposure && item.exposure) existing.exposure = item.exposure;
      if (!existing.rawMode && item.rawMode) existing.rawMode = item.rawMode;
      if (!existing.description && item.description) existing.description = item.description;
    }
  }

  return Array.from(byCanon.values());
}

/** 从 Pi `sections.project_context` 提取 `<project_instructions path="...">` 真实加载的规则文件路径 */
function parsePersistedRulePathsFromSection(projectContextSection: string): string[] {
  if (!projectContextSection || !projectContextSection.trim()) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const tagRegex = /<project_instructions\b[^>]*\bpath=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRegex.exec(projectContextSection)) !== null) {
    const rawPath = unescapeXmlEntities(m[1] || '').trim();
    if (!rawPath) continue;
    const norm = normalizeWinPath(rawPath);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    paths.push(rawPath);
  }
  return paths;
}

/** 格式化字节大小（B / KB / MB） */
function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 解析 ISO 时间戳为毫秒时间戳 */
function parseIsoTimestamp(iso?: string): number | undefined {
  if (!iso) return undefined;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** 根据 Base64 字符串估算原始字节数 */
function estimateBase64Bytes(base64: string): number {
  const len = base64.length;
  if (len === 0) return 0;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

/** 统计字符串行数 */
function countLines(text: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

/** 将停止原因翻译成清晰中文标签 */
function translateStopReason(stopReason?: string): string {
  switch (stopReason) {
    case 'stop':
      return '正常完成';
    case 'toolUse':
      return '请求调用工具';
    case 'length':
      return '达到最大输出上限（被截断）';
    case 'aborted':
      return '已被用户中止';
    case 'error':
      return '模型接口报错';
    case 'deferred':
      return '异步挂起等待恢复';
    case 'pending':
      return '正在流式生成中';
    default:
      return stopReason ? `结束 (${stopReason})` : '已完成';
  }
}

/** 提取用户消息中的工作区附件文件路径列表 */
function extractAttachedWorkspaceFiles(msg: PiAgentMessage): Array<{ path: string; basename: string }> {
  const raw =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
        : '';
  const match = raw.match(/^Attached files in workspace \(read as needed\):\r?\n([\s\S]*?)\r?\n\r?\n/);
  if (!match?.[1]) return [];
  return match[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
    .map((p) => ({ path: p, basename: getBaseName(p) }));
}

/** 提取消息中的图片内容块为轻量描述符列表 */
function extractImageDescriptors(msg?: PiAgentMessage): TraceImageDescriptor[] {
  if (!msg || !Array.isArray(msg.content)) return [];
  const images: TraceImageDescriptor[] = [];
  for (const block of msg.content) {
    if (block && block.type === 'image') {
      const img = block as PiImageContent;
      if (typeof img.data === 'string' && img.data.length > 0) {
        images.push({
          mimeType: img.mimeType || 'image/png',
          data: img.data,
          approxBytes: estimateBase64Bytes(img.data),
        });
      }
    }
  }
  return images;
}

/**
 * 对任意原生 JSON 载荷执行大字段折叠脱敏保护，供第 3 层 JSON 查看器 0 卡顿渲染：
 * - 自动识别 Base64 图片字段并折叠为 "[Base64 Image: image/png, ~340 KB — 点击展开原始字符串]"
 * - 自动折叠超过 maxStringBytes（默认 16KB）的长字符串
 * - 支持传入 expandedPaths 按需单项展开
 */
export function sanitizeLargeJsonForPreview(
  value: unknown,
  options?: {
    maxStringBytes?: number;
    maxDepth?: number;
    expandedPaths?: Set<string>;
  }
): SanitizedJsonResult {
  const maxStringBytes = options?.maxStringBytes ?? 16384;
  const maxDepth = options?.maxDepth ?? 20;
  const expandedPaths = options?.expandedPaths;
  const collapsedFields: CollapsedJsonField[] = [];
  let approxRawBytes = 0;

  const isLikelyBase64 = (str: string): boolean => {
    if (str.length < 256) return false;
    const sample = str.slice(0, 256).replace(/\s+/g, '');
    return /^[A-Za-z0-9+/=]+$/.test(sample);
  };

  const walk = (
    node: unknown,
    path: string,
    depth: number,
    parentObj?: Record<string, unknown>,
    propKey?: string
  ): unknown => {
    if (node === null || node === undefined) {
      approxRawBytes += 4;
      return node;
    }

    if (typeof node === 'string') {
      const byteLength = node.length;
      approxRawBytes += byteLength;

      if (expandedPaths?.has(path)) {
        return node;
      }

      // 1. 优先检测 Base64 图片（Pi ImageContent: { type: 'image', mimeType, data } 或 data URI）
      const isImageBlockData =
        propKey === 'data' &&
        parentObj &&
        (parentObj.type === 'image' || typeof parentObj.mimeType === 'string');
      const isDataUriImage = /^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(node);

      if (
        (isImageBlockData && byteLength > 256) ||
        (isDataUriImage && byteLength > 256) ||
        (propKey === 'data' && byteLength > 4096 && isLikelyBase64(node))
      ) {
        const mime =
          (typeof parentObj?.mimeType === 'string' && parentObj.mimeType) ||
          (node.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i)?.[1] ?? 'image/*');
        const approxImgBytes = estimateBase64Bytes(
          isDataUriImage ? node.slice(node.indexOf(',') + 1) : node
        );
        const placeholder = `[Base64 Image: ${mime}, ~${formatByteSize(approxImgBytes)} — 点击展开原始字符串]`;
        collapsedFields.push({
          path,
          kind: 'base64_image',
          mimeType: mime,
          byteLength: approxImgBytes,
          placeholder,
          originalValue: node,
        });
        return placeholder;
      }

      // 2. 折叠超过阈值（默认 16KB）的大文本（或超长加密 thinkingSignature > 4KB）
      const signatureLimit = propKey === 'thinkingSignature' ? 4096 : maxStringBytes;
      if (byteLength > signatureLimit) {
        const lines = countLines(node);
        const placeholder = `[已折叠长文本: ~${formatByteSize(byteLength)}, ${lines} 行 — 点击展开完整内容]`;
        collapsedFields.push({
          path,
          kind: 'long_text',
          byteLength,
          lineCount: lines,
          placeholder,
          originalValue: node,
        });
        return placeholder;
      }

      return node;
    }

    if (typeof node === 'number' || typeof node === 'boolean') {
      approxRawBytes += 8;
      return node;
    }

    if (depth >= maxDepth) {
      return '[已达到最大展示深度]';
    }

    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${path}[${idx}]`, depth + 1));
    }

    if (typeof node === 'object') {
      const obj = node as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        out[k] = walk(v, `${path}.${k}`, depth + 1, obj, k);
      }
      return out;
    }

    return String(node);
  };

  const sanitized = walk(value, '$', 0);
  let jsonText = '';
  try {
    jsonText = JSON.stringify(sanitized, null, 2);
  } catch {
    jsonText = String(sanitized);
  }

  return {
    sanitized,
    jsonText,
    collapsedFields,
    approxRawBytes,
  };
}

// ============================================================
// 三、工具分类、edit Diff 统计与嵌套调用翻译
// ============================================================

const EDIT_PAIR_OLD_KEYS = [
  'TargetContent',
  'Target',
  'oldText',
  'old_text',
  'old_string',
  'oldString',
];
const EDIT_PAIR_NEW_KEYS = [
  'ReplacementContent',
  'Replacement',
  'newText',
  'new_text',
  'new_string',
  'newString',
];

function pickEditPairField(source: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = source[key];
    if (typeof val === 'string' && val.length > 0) return val;
  }
  return '';
}

/** 从单条记录中提取 oldText/newText（兼容 TargetContent/Target 等字段） */
function extractRawEditPairFromRecord(
  rec: Record<string, unknown>
): { oldText: string; newText: string } | null {
  const oldText = pickEditPairField(rec, EDIT_PAIR_OLD_KEYS);
  const newText = pickEditPairField(rec, EDIT_PAIR_NEW_KEYS);
  if (!oldText && !newText) return null;
  return { oldText, newText };
}

/**
 * 提取 edit 工具的全部替换对（有序）：
 * - 多段数组：ReplacementChunks / Edits / edits；
 * - 单段：TargetContent+ReplacementContent、Target+Replacement、oldText/newText。
 */
function extractRawEditPairs(
  args: Record<string, unknown>
): Array<{ oldText: string; newText: string }> {
  const rawPairs: Array<{ oldText: string; newText: string }> = [];

  for (const key of ['ReplacementChunks', 'Edits', 'edits']) {
    const rawList = args[key];
    if (!Array.isArray(rawList)) continue;
    const pairsInList: Array<{ oldText: string; newText: string }> = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const pair = extractRawEditPairFromRecord(item as Record<string, unknown>);
      if (pair) pairsInList.push(pair);
    }
    if (pairsInList.length > 0) {
      rawPairs.push(...pairsInList);
      break;
    }
  }

  if (rawPairs.length === 0) {
    const singlePair = extractRawEditPairFromRecord(args);
    if (singlePair) rawPairs.push(singlePair);
  }

  return rawPairs;
}

function extractEditPairs(args: Record<string, unknown>): TraceEditPair[] {
  return extractRawEditPairs(args).map(({ oldText, newText }) => {
    const oldLines = countLines(oldText);
    const newLines = countLines(newText);
    const totalLines = oldLines + newLines;
    // 红线 5：超过 1200 行自动跳过耗时 LCS Diff，降级为快速估算保护主线程
    if (totalLines > MAX_DIFF_LINES_FOR_EXACT) {
      const addedLines = Math.max(0, newLines - oldLines);
      const removedLines = Math.max(0, oldLines - newLines);
      return {
        oldText,
        newText,
        addedLines: addedLines || (newLines > 0 ? Math.min(newLines, 1) : 0),
        removedLines: removedLines || (oldLines > 0 ? Math.min(oldLines, 1) : 0),
        totalLines,
        isLargeDiff: true,
      };
    }

    const parts = diffLines(oldText, newText);
    let addedLines = 0;
    let removedLines = 0;
    for (const part of parts) {
      const partCount = part.count ?? countLines(part.value.replace(/\n$/, ''));
      if (part.added) addedLines += partCount;
      else if (part.removed) removedLines += partCount;
    }
    return {
      oldText,
      newText,
      addedLines,
      removedLines,
      totalLines,
      isLargeDiff: false,
    };
  });
}

/** 提取工具参数中的目标文件路径（归一化 file:// 与 Windows 前导斜杠） */
function extractTargetPath(args: Record<string, unknown>): string {
  const candidates = [
    args.path,
    args.file_path,
    args.filePath,
    args.file,
    args.FilePath,
    args.TargetFile,
    args.File,
    args.AbsolutePath,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return normalizeDisplayPath(val.trim());
  }
  return '';
}

/** 仅目录检索工具的摘要展示使用，绝不写入 filePath 触发文件预览 */
function extractDirectorySearchPath(args: Record<string, unknown>): string {
  for (const key of ['DirectoryPath', 'SearchDirectory']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return normalizeDisplayPath(val.trim());
  }
  return '';
}

/** 根据归一化路径匹配已持久化技能列表或环境快照中的 Skill 名称（兼容 D:\aiwork\agent-shared\skills 等跨目录公共库） */
function matchSkillNameNormalized(
  rawPath: string,
  envSnapshot: PiEnvironmentSnapshot | null,
  knownSkills?: ReadonlyArray<{ name: string; filePath: string }>
): string {
  const normTarget = normalizeWinPath(rawPath);
  if (knownSkills && knownSkills.length > 0) {
    const matchedPersisted = knownSkills.find((s) => {
      const sNorm = normalizeWinPath(s.filePath);
      return (
        (Boolean(sNorm) && sNorm === normTarget) ||
        normTarget.endsWith(`/${s.name.toLowerCase()}/skill.md`)
      );
    });
    if (matchedPersisted) return matchedPersisted.name;
  }
  if (envSnapshot?.skills) {
    const matched = envSnapshot.skills.find((s) => {
      const sNorm = normalizeWinPath(s.filePath);
      return sNorm === normTarget || normTarget.endsWith(`/${s.name.toLowerCase()}/skill.md`);
    });
    if (matched) return matched.name;
  }
  const parts = normTarget.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1] === 'skill.md') {
    // 剥离 file:///、URL 编码与 #L 行号锚点后，返回保留原始大小写的父目录名
    let cleanRaw = rawPath.trim();
    if (/^file:\/\//i.test(cleanRaw)) {
      cleanRaw = cleanRaw.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
      try {
        cleanRaw = decodeURIComponent(cleanRaw);
      } catch {
        // 保留原串
      }
    }
    cleanRaw = cleanRaw.replace(/#L\d+(?:-L?\d+)?$/i, '').replace(/\\/g, '/');
    const rawParts = cleanRaw.split('/').filter(Boolean);
    return rawParts[rawParts.length - 2] || parts[parts.length - 2];
  }
  return getBaseName(rawPath);
}

type AgyTraceDisplayType =
  | 'read'
  | 'write'
  | 'edit'
  | 'terminal'
  | 'search'
  | 'web_search'
  | 'web'
  | 'subagent'
  | 'fallback';

interface UnwrappedAgyTraceCall {
  innerTool: string;
  innerInput: Record<string, unknown>;
  kind: string;
  title: string;
  pathHint: string;
  displayType: AgyTraceDisplayType;
  path: string;
  /** 路径是否仅来源于目录字段（DirectoryPath / SearchDirectory），严禁触发文件预览 */
  pathFromDirectoryField: boolean;
  command: string;
  query: string;
  url: string;
  editArgs: Record<string, unknown> | null;
}

function pickAgyString(source: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = source[key];
    if (typeof val === 'string' && val.trim()) return val;
  }
  return '';
}

function pickAgyPathInfo(
  innerInput: Record<string, unknown>,
  pathHint: string
): { path: string; fromDirectoryField: boolean } {
  const filePath = pickAgyString(innerInput, [
    'Path',
    'AbsolutePath',
    'path',
    'file_path',
    'FilePath',
    'TargetFile',
    'File',
  ]);
  if (filePath) {
    return { path: normalizeDisplayPath(filePath), fromDirectoryField: false };
  }
  const directoryPath = pickAgyString(innerInput, ['DirectoryPath', 'SearchDirectory']);
  if (directoryPath) {
    return { path: normalizeDisplayPath(directoryPath), fromDirectoryField: true };
  }
  return { path: normalizeDisplayPath(pathHint), fromDirectoryField: false };
}

/** 被动解包 Antigravity (`agy_tool`) 调用参数（不依赖插件，其他工具不会被调用） */
function unwrapAgyToolCall(args: Record<string, unknown>): UnwrappedAgyTraceCall {
  const innerTool = String(args.tool || '');
  const innerInput =
    args.input && typeof args.input === 'object'
      ? (args.input as Record<string, unknown>)
      : {};
  const kind = String(args.kind || '');
  const title = String(args.title || '');
  const pathHint = String(args.path || '');
  const lowerTool = innerTool.toLowerCase();
  const pathInfo = pickAgyPathInfo(innerInput, pathHint);
  const path = pathInfo.path;
  const command = pickAgyString(innerInput, ['CommandLine', 'command', 'Command', 'cmd']);
  const query = pickAgyString(innerInput, [
    'Query',
    'query',
    'Pattern',
    'pattern',
    'SearchPath',
    'searchPath',
  ]);
  const url = pickAgyString(innerInput, ['Url', 'URL', 'url', 'Uri', 'uri']);

  let displayType: AgyTraceDisplayType = 'fallback';
  if (lowerTool === 'invoke_subagent' || lowerTool === 'browser_subagent') {
    displayType = 'subagent';
  } else if (lowerTool === 'search_web') {
    displayType = 'web_search';
  } else if (
    lowerTool === 'read_url_content' ||
    lowerTool === 'open_browser_url' ||
    lowerTool.startsWith('browser_')
  ) {
    displayType = 'web';
  } else if (
    lowerTool === 'read_file' ||
    lowerTool === 'view_file' ||
    lowerTool === 'view_file_outline' ||
    lowerTool === 'view_code_item'
  ) {
    displayType = 'read';
  } else if (
    lowerTool === 'write_to_file' ||
    lowerTool === 'write_file' ||
    lowerTool === 'write'
  ) {
    displayType = 'write';
  } else if (
    lowerTool === 'replace_file_content' ||
    lowerTool === 'multi_replace_file_content' ||
    lowerTool === 'edit_file' ||
    lowerTool === 'edit' ||
    lowerTool === 'sed_file'
  ) {
    displayType = 'edit';
  } else if (
    lowerTool === 'run_command' ||
    lowerTool === 'send_command_input' ||
    lowerTool === 'command_status'
  ) {
    displayType = 'terminal';
  } else if (
    lowerTool === 'grep_search' ||
    lowerTool === 'find_by_name' ||
    lowerTool === 'list_dir'
  ) {
    displayType = 'search';
  } else if (kind === 'read') {
    displayType = 'read';
  } else if (kind === 'write') {
    displayType = 'write';
  } else if (kind === 'edit') {
    displayType = 'edit';
  } else if (kind === 'execute') {
    displayType = 'terminal';
  } else if (kind === 'search') {
    displayType = 'search';
  } else if (kind === 'web' || kind === 'fetch') {
    displayType = 'web';
  }

  const editArgs: Record<string, unknown> | null =
    displayType === 'edit' ? innerInput : null;

  return {
    innerTool,
    innerInput,
    kind,
    title,
    pathHint,
    displayType,
    path,
    pathFromDirectoryField: pathInfo.fromDirectoryField,
    command,
    query,
    url,
    editArgs,
  };
}

/** 获取用于展示与参数表的有效工具参数（agy_tool 解包为 innerInput） */
function getTraceToolArgs(toolName: string, args: Record<string, unknown>): Record<string, unknown> {
  if (toolName !== 'agy_tool') return args;
  return unwrapAgyToolCall(args).innerInput;
}

/** 获取终端命令（兼容 agy_tool 解包后的 run_command 等） */
function getTraceBashCommand(
  toolName: string,
  args: Record<string, unknown>
): string | undefined {
  if (toolName === 'bash' && typeof args.command === 'string') return args.command;
  if (toolName === 'agy_tool') {
    const agy = unwrapAgyToolCall(args);
    if (agy.displayType === 'terminal' && agy.command) return agy.command;
  }
  return undefined;
}

/** 获取 edit 提取源参数（兼容原生 edit 与 agy_tool 解包后的单段/多段编辑字段） */
function getTraceEditArgs(
  toolName: string,
  args: Record<string, unknown>
): Record<string, unknown> | null {
  if (
    toolName === 'edit' ||
    toolName === 'replace_file_content' ||
    toolName === 'multi_replace_file_content' ||
    toolName === 'edit_file' ||
    toolName === 'sed_file'
  ) {
    return args;
  }
  if (toolName === 'agy_tool') return unwrapAgyToolCall(args).editArgs;
  return null;
}

/** 获取写入工具的内容（兼容原生 write 与 agy_tool write_to_file / write_file / kind=write） */
function getTraceWriteContent(
  toolName: string,
  args: Record<string, unknown>
): string | undefined {
  if (toolName === 'write' && typeof args.content === 'string') return args.content;
  if (toolName === 'agy_tool') {
    const agy = unwrapAgyToolCall(args);
    const lowerTool = agy.innerTool.toLowerCase();
    const isWriteTool =
      agy.displayType === 'write' ||
      agy.kind === 'write' ||
      lowerTool === 'write_to_file' ||
      lowerTool === 'write_file' ||
      lowerTool === 'write';
    if (!isWriteTool) return undefined;
    for (const key of ['CodeContent', 'Content', 'content']) {
      const val = agy.innerInput[key];
      if (typeof val === 'string') return val;
    }
  }
  return undefined;
}

/**
 * 构建工具节点的 Diff / 写入预览 / 终端命令等通用增强字段，
 * 供持久化主构建与实时流式叠加共用，确保两者 100% 对齐。
 */
function buildTraceToolExtras(
  toolName: string,
  args: Record<string, unknown>,
  options?: { isLiveRunning?: boolean }
): {
  editPairs?: TraceEditPair[];
  diffStat?: TraceTimelineItem['diffStat'];
  writePreview?: {
    content: string;
    lineCount: number;
    byteSize: number;
    truncated: boolean;
  };
  bashCommand?: string;
} {
  let editPairs: TraceEditPair[] | undefined;
  let diffStat: TraceTimelineItem['diffStat'];
  const editSourceArgs = getTraceEditArgs(toolName, args);
  if (editSourceArgs) {
    if (options?.isLiveRunning) {
      // 流式运行中参数持续变化：跳过昂贵 LCS diffLines，仅用 countLines 轻量估算改动行数
      const rawPairs = extractRawEditPairs(editSourceArgs);
      if (rawPairs.length > 0) {
        let added = 0;
        let removed = 0;
        for (const { oldText, newText } of rawPairs) {
          const oldLines = countLines(oldText);
          const newLines = countLines(newText);
          added += Math.max(0, newLines - oldLines) || (newLines > 0 ? Math.min(newLines, 1) : 0);
          removed += Math.max(0, oldLines - newLines) || (oldLines > 0 ? Math.min(oldLines, 1) : 0);
        }
        diffStat = { added, removed, isEstimated: true };
      }
    } else {
      editPairs = extractEditPairs(editSourceArgs);
      if (editPairs.length > 0) {
        const added = editPairs.reduce((acc, p) => acc + p.addedLines, 0);
        const removed = editPairs.reduce((acc, p) => acc + p.removedLines, 0);
        diffStat = {
          added,
          removed,
          isEstimated: editPairs.some((p) => p.isLargeDiff),
        };
      }
    }
  }

  let writePreview:
    | { content: string; lineCount: number; byteSize: number; truncated: boolean }
    | undefined;
  const writeContent = getTraceWriteContent(toolName, args);
  if (writeContent !== undefined) {
    const lineCount = countLines(writeContent);
    writePreview = {
      content:
        writeContent.length > MAX_WRITE_PREVIEW_CHARS
          ? writeContent.slice(0, MAX_WRITE_PREVIEW_CHARS)
          : writeContent,
      lineCount,
      byteSize: writeContent.length,
      truncated: writeContent.length > MAX_WRITE_PREVIEW_CHARS,
    };
    diffStat = { added: lineCount, removed: 0 };
  }

  return {
    editPairs,
    diffStat,
    writePreview,
    bashCommand: getTraceBashCommand(toolName, args),
  };
}

interface ClassifiedToolAction {
  category: TraceNodeCategory;
  timeCategory: TraceTimeCategory;
  originTag: string;
  actionBadge: string;
  sourceLabel: string;
  title: string;
  subtitle?: string;
  filePath?: string;
  fileAction?: 'read' | 'write' | 'edit';
  mcpServerHit?: string;
  skillHit?: string;
  skillHitPath?: string;
  ruleHitPath?: string;
}

/** 将任意工具调用统一归类并生成清晰小白中文描述 */
function classifyToolAction(
  name: string,
  args: Record<string, unknown>,
  envSnapshot: PiEnvironmentSnapshot | null,
  knownSkills?: ReadonlyArray<{ name: string; filePath: string }>
): ClassifiedToolAction {
  const targetPath = extractTargetPath(args);
  const normTargetPath = normalizeWinPath(targetPath);

  // 1. MCP 工具（mcp__<server>__<subTool>）
  if (name.startsWith('mcp__')) {
    const rest = name.slice('mcp__'.length);
    const sepIdx = rest.indexOf('__');
    const server = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
    const subTool = sepIdx >= 0 ? rest.slice(sepIdx + 2) : name;
    const desc = describeMcpAction(server, subTool, args);
    return {
      category: 'mcp',
      timeCategory: 'external_tool',
      originTag: `MCP·${server}`,
      actionBadge: desc.actionBadge,
      sourceLabel: `MCP · ${server}`,
      title: desc.summary,
      subtitle: desc.detail,
      mcpServerHit: server.toLowerCase(),
    };
  }

  // 1b. Antigravity 可插拔插件（仅 agy_tool 触发，被动解包展示）
  if (name === 'agy_tool') {
    const agy = unwrapAgyToolCall(args);
    const displayTool = agy.innerTool || 'agy_tool';
    const common = {
      category: 'extension' as const,
      timeCategory: 'external_tool' as const,
      originTag: 'AGY',
      sourceLabel: `Antigravity · ${displayTool}`,
    };
    const baseName = agy.path ? getBaseName(agy.path) : '';
    // 仅真实文件路径允许进入 filePath/fileAction（触发预览）；目录字段来源绝不渲染文件预览
    const previewablePath =
      agy.path && !agy.pathFromDirectoryField ? agy.path : undefined;

    if (agy.displayType === 'read') {
      return {
        ...common,
        actionBadge: '读文件',
        title: baseName ? `读取 ${baseName}` : '读取文件',
        subtitle: agy.path || agy.title || undefined,
        filePath: previewablePath,
        fileAction: previewablePath ? 'read' : undefined,
      };
    }
    if (agy.displayType === 'write') {
      return {
        ...common,
        actionBadge: '写文件',
        title: baseName ? `写入 ${baseName}` : '写入文件',
        subtitle: agy.path || agy.title || undefined,
        filePath: previewablePath,
        fileAction: previewablePath ? 'write' : undefined,
      };
    }
    if (agy.displayType === 'edit') {
      return {
        ...common,
        actionBadge: '改代码',
        title: baseName ? `修改 ${baseName}` : '编辑文件',
        subtitle: agy.path || agy.title || undefined,
        filePath: previewablePath,
        fileAction: previewablePath ? 'edit' : undefined,
      };
    }
    if (agy.displayType === 'terminal') {
      const cmd = agy.command.trim();
      return {
        ...common,
        actionBadge: '跑命令',
        title: cmd ? `$ ${cmd.slice(0, 56)}` : '执行终端命令',
        subtitle: cmd || agy.title || undefined,
      };
    }
    if (agy.displayType === 'search') {
      const q = agy.query.slice(0, 42);
      const lowerTool = agy.innerTool.toLowerCase();
      const title =
        lowerTool === 'list_dir' && baseName
          ? `查看目录 ${baseName}`
          : q
            ? `检索 ${q}`
            : baseName
              ? `检索 ${baseName}`
              : '检索工作区文件';
      return {
        ...common,
        actionBadge: '查目录',
        title,
        subtitle: agy.path || agy.query || agy.title || undefined,
      };
    }
    if (agy.displayType === 'web_search') {
      const q = agy.query.slice(0, 36);
      return {
        ...common,
        actionBadge: '搜网页',
        title: q ? `联网搜索「${q}」` : '联网搜索资料',
        subtitle: agy.query || agy.title || undefined,
      };
    }
    if (agy.displayType === 'web') {
      return {
        ...common,
        actionBadge: '搜网页',
        title: agy.url ? `读取网页 ${agy.url.slice(0, 56)}` : '访问网页内容',
        subtitle: agy.url || agy.title || undefined,
      };
    }
    if (agy.displayType === 'subagent') {
      const prompt = pickAgyString(agy.innerInput, ['Prompt', 'prompt', 'Role', 'role']);
      return {
        ...common,
        actionBadge: '工具',
        title: agy.title || `委派子代理 ${displayTool}`,
        subtitle: prompt || agy.path || undefined,
      };
    }
    return {
      ...common,
      actionBadge: '工具',
      title: agy.title || `调用 ${displayTool}`,
      subtitle: agy.path || agy.query || undefined,
    };
  }

  // 2. 读取 Skill 指南（基于归一化路径匹配，兼容 Windows 大小写、共享技能库、file:/// 与 #L 行号锚点）
  if (name === 'read' && /(^|\/)skill\.md$/.test(normTargetPath)) {
    const skillName = matchSkillNameNormalized(targetPath, envSnapshot, knownSkills);
    return {
      category: 'skill',
      timeCategory: 'core_tool',
      originTag: 'Skill',
      actionBadge: '读 Skill',
      sourceLabel: `Skill · ${skillName}`,
      title: `查阅技能 ${skillName}`,
      subtitle: targetPath,
      filePath: targetPath,
      fileAction: 'read',
      skillHit: skillName.toLowerCase(),
      skillHitPath: normTargetPath,
    };
  }

  // 3. 读取规则文件（AGENTS.md / CLAUDE.md / .agents/rules/*）
  if (
    name === 'read' &&
    (/(^|\/)(agents|claude)\.md$/.test(normTargetPath) ||
      /\/\.agents\/rules\//.test(normTargetPath))
  ) {
    const base = getBaseName(normTargetPath || targetPath);
    return {
      category: 'rule',
      timeCategory: 'core_tool',
      originTag: '规则',
      actionBadge: '读规则',
      sourceLabel: 'Pi 内置 · read',
      title: `查阅规则 ${base}`,
      subtitle: targetPath,
      filePath: targetPath,
      fileAction: 'read',
      ruleHitPath: targetPath,
    };
  }

  // 4. tool_search
  if (name === 'tool_search') {
    const q =
      typeof args.query === 'string'
        ? args.query
        : typeof args.pattern === 'string'
          ? args.pattern
          : '';
    return {
      category: 'pi_core',
      timeCategory: 'core_tool',
      originTag: 'Pi',
      actionBadge: '检索',
      sourceLabel: 'Pi 内置 · tool_search',
      title: q ? `检索工具「${q.slice(0, 32)}」` : '按需检索延迟工具',
      subtitle: q || undefined,
    };
  }

  // 5. codemode 组合脚本
  if (name === 'codemode') {
    return {
      category: 'pi_core',
      timeCategory: 'external_tool',
      originTag: 'Pi',
      actionBadge: '脚本',
      sourceLabel: 'Pi 内置 · codemode',
      title: '执行组合工具脚本',
    };
  }

  // 6. Pi 内置工具
  if (PI_CORE_TOOLS.has(name)) {
    if (name === 'read') {
      return {
        category: 'pi_core',
        timeCategory: 'core_tool',
        originTag: 'Pi',
        actionBadge: '读文件',
        sourceLabel: 'Pi 内置 · read',
        title: targetPath ? `读取 ${getBaseName(targetPath)}` : '读取文件',
        subtitle: targetPath || undefined,
        filePath: targetPath || undefined,
        fileAction: targetPath ? 'read' : undefined,
      };
    }
    if (name === 'write') {
      return {
        category: 'pi_core',
        timeCategory: 'core_tool',
        originTag: 'Pi',
        actionBadge: '写文件',
        sourceLabel: 'Pi 内置 · write',
        title: targetPath ? `写入 ${getBaseName(targetPath)}` : '写入文件',
        subtitle: targetPath || undefined,
        filePath: targetPath || undefined,
        fileAction: targetPath ? 'write' : undefined,
      };
    }
    if (name === 'edit') {
      return {
        category: 'pi_core',
        timeCategory: 'core_tool',
        originTag: 'Pi',
        actionBadge: '改代码',
        sourceLabel: 'Pi 内置 · edit',
        title: targetPath ? `修改 ${getBaseName(targetPath)}` : '编辑文件',
        subtitle: targetPath || undefined,
        filePath: targetPath || undefined,
        fileAction: targetPath ? 'edit' : undefined,
      };
    }
    if (name === 'bash') {
      const cmd = typeof args.command === 'string' ? args.command.trim() : '';
      return {
        category: 'pi_core',
        timeCategory: 'core_tool',
        originTag: 'Pi',
        actionBadge: '跑命令',
        sourceLabel: 'Pi 内置 · bash',
        title: cmd ? `$ ${cmd.slice(0, 56)}` : '执行终端命令',
        subtitle: cmd || undefined,
      };
    }
    const q =
      typeof args.pattern === 'string'
        ? args.pattern
        : typeof args.query === 'string'
          ? args.query
          : targetPath;
    return {
      category: 'pi_core',
      timeCategory: 'core_tool',
      originTag: 'Pi',
      actionBadge: '查目录',
      sourceLabel: `Pi 内置 · ${name}`,
      title: q ? `${name}: ${q.slice(0, 42)}` : `检索工作区 (${name})`,
      subtitle: targetPath || q || undefined,
    };
  }

  // 7. Pi Shell 客户端内置浏览器工具
  if (name.startsWith('builtin_browser_')) {
    let title = '操作右侧内置浏览器';
    if (name === 'builtin_browser_open') {
      const target =
        (typeof args.filePath === 'string' && getBaseName(args.filePath)) ||
        (typeof args.url === 'string' && args.url) ||
        '页面';
      title = `在内置浏览器打开 ${target}`;
    } else if (name === 'builtin_browser_eval') {
      title = '在内置浏览器执行脚本';
    } else if (name === 'builtin_browser_screenshot') {
      title = '截取内置浏览器画面';
    } else if (name === 'builtin_browser_console') {
      title = '读取内置浏览器控制台';
    } else if (name === 'builtin_browser_close') {
      title = '关闭右侧内置浏览器';
    }
    return {
      category: 'extension',
      timeCategory: 'external_tool',
      originTag: '内置浏览器',
      actionBadge: '内置浏览器',
      sourceLabel: `Pi Shell · ${name}`,
      title,
    };
  }

  // 8. 其他扩展自定义工具
  const lowerName = name.toLowerCase();
  const isDirectoryTool =
    lowerName === 'list_dir' || lowerName === 'find_by_name' || lowerName === 'grep_search';
  const directorySearchPath = isDirectoryTool ? extractDirectorySearchPath(args) : '';
  return {
    category: 'extension',
    timeCategory: 'external_tool',
    originTag: '扩展',
    actionBadge: '扩展',
    sourceLabel: `扩展 · ${name}`,
    title: `调用 ${name}`,
    subtitle: targetPath || directorySearchPath || undefined,
    // 目录工具路径仅用于摘要展示，绝不写入 filePath 触发文件预览
    filePath: isDirectoryTool ? undefined : targetPath || undefined,
  };
}

/** 构造结构化参数键值预览表（供第 3 层白话视图清晰展示） */
function buildArgEntries(args: Record<string, unknown>): Array<{
  key: string;
  valuePreview: string;
  isLong: boolean;
}> {
  const entries: Array<{ key: string; valuePreview: string; isLong: boolean }> = [];
  for (const [key, val] of Object.entries(args || {})) {
    let rawStr = '';
    if (typeof val === 'string') {
      rawStr = val;
    } else {
      try {
        rawStr = JSON.stringify(val);
      } catch {
        rawStr = String(val);
      }
    }
    const isLong = rawStr.length > 240 || rawStr.includes('\n');
    const preview =
      rawStr.length > 240 ? `${rawStr.slice(0, 240)}…（共 ${rawStr.length} 字）` : rawStr;
    entries.push({ key, valuePreview: preview, isLong });
  }
  return entries;
}

/** 翻译 nestedCalls 里的每条子工具调用 */
function decorateNestedCalls(
  calls: PiNestedToolCallRecord[],
  envSnapshot: PiEnvironmentSnapshot | null,
  knownSkills?: ReadonlyArray<{ name: string; filePath: string }>
): TraceNestedCallItem[] {
  return calls.map((call) => {
    const cls = classifyToolAction(call.name, call.arguments || {}, envSnapshot, knownSkills);
    return {
      ...call,
      humanTitle: cls.title,
    };
  });
}

// ============================================================
// 四、树拓扑回溯、压缩区间与条目预览工具
// ============================================================

/** 为旁路兄弟分支生成一句简洁中文预览 */
function summarizeEntryForBranchPreview(entry: PiSessionEntry): string {
  switch (entry.type) {
    case 'message': {
      const m = entry.message;
      if (m.role === 'user') {
        const txt = extractUserMessageText(m);
        return txt ? txt.slice(0, 48) : '（用户消息）';
      }
      if (m.role === 'assistant') {
        const txt = extractResultText(m);
        return txt ? `AI: ${txt.slice(0, 44)}` : '（AI 响应）';
      }
      if (m.role === 'toolResult') {
        return `工具返回: ${m.toolName || 'tool'}`;
      }
      if (m.role === 'bashExecution') {
        return `$ ${(m.command || '').slice(0, 42)}`;
      }
      return `消息 (${m.role})`;
    }
    case 'branch_summary':
      return `分支摘要: ${(entry.summary || '').slice(0, 40)}`;
    case 'compaction':
      return `上下文压缩 (${entry.tokensBefore} tokens)`;
    case 'model_change':
      return `切换模型至 ${entry.modelId}`;
    case 'thinking_level_change':
      return `思考强度 → ${entry.thinkingLevel}`;
    case 'custom_message':
      return `扩展消息 (${entry.customType})`;
    default:
      return entry.type;
  }
}

/** 将 Token Usage 累加进全口径总账（严格遵守 reasoning 已包含在 output 中，绝不重复相加！） */
function accumulateUsage(
  target: {
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
    totalTokens: number;
    costUsd: number;
  },
  usage?: PiUsage
): number {
  if (!usage) return 0;
  const input = typeof usage.input === 'number' && Number.isFinite(usage.input) ? usage.input : 0;
  const output =
    typeof usage.output === 'number' && Number.isFinite(usage.output) ? usage.output : 0;
  const reasoning =
    typeof usage.reasoning === 'number' && Number.isFinite(usage.reasoning) ? usage.reasoning : 0;
  const cacheRead =
    typeof usage.cacheRead === 'number' && Number.isFinite(usage.cacheRead) ? usage.cacheRead : 0;
  const cacheWrite =
    typeof usage.cacheWrite === 'number' && Number.isFinite(usage.cacheWrite)
      ? usage.cacheWrite
      : 0;
  const cacheWrite1h =
    typeof usage.cacheWrite1h === 'number' && Number.isFinite(usage.cacheWrite1h)
      ? usage.cacheWrite1h
      : 0;
  // 严格遵守：若 usage.totalTokens 缺失，则用 input + output + cacheRead + cacheWrite（绝不 + reasoning！）
  const entryTotal =
    typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)
      ? usage.totalTokens
      : input + output + cacheRead + cacheWrite;
  const cost =
    usage.cost && typeof usage.cost.total === 'number' && Number.isFinite(usage.cost.total)
      ? usage.cost.total
      : 0;

  target.input += input;
  target.output += output;
  target.reasoning += reasoning;
  target.cacheRead += cacheRead;
  target.cacheWrite += cacheWrite;
  target.cacheWrite1h += cacheWrite1h;
  target.totalTokens += entryTotal;
  target.costUsd += cost;
  return entryTotal;
}

/** 对轮次内部连续同类动作执行折叠，并保留 collapsedChildren 以便全景按需展开明细 */
function collapseTurnTimelineItems(items: TraceTimelineItem[]): TraceTimelineItem[] {
  const result: TraceTimelineItem[] = [];
  for (const item of items) {
    const prev = result[result.length - 1];
    const canCollapse =
      prev &&
      item.kind === 'tool' &&
      prev.kind === 'tool' &&
      prev.category === item.category &&
      prev.originTag === item.originTag &&
      prev.actionBadge === item.actionBadge &&
      prev.title === item.title &&
      prev.status === item.status &&
      prev.status !== 'running' &&
      !prev.nestedCalls?.calls.length &&
      !item.nestedCalls?.calls.length &&
      !prev.label &&
      !item.label &&
      !prev.contextEdit &&
      !item.contextEdit;

    if (canCollapse) {
      const children = prev.collapsedChildren
        ? [...prev.collapsedChildren, item]
        : [{ ...prev, collapsedChildren: undefined, repeatCount: 1 }, item];
      prev.repeatCount = children.length;
      prev.collapsedChildren = children;
      if (typeof prev.durationMs === 'number' || typeof item.durationMs === 'number') {
        prev.durationMs = (prev.durationMs || 0) + (item.durationMs || 0);
      }
      if (item.isDurationEstimated) prev.isDurationEstimated = true;
      if (item.errorSnippet) prev.errorSnippet = item.errorSnippet;
      if (item.toolCallId) prev.toolCallId = item.toolCallId;
      if (typeof item.messageIndex === 'number') prev.messageIndex = item.messageIndex;
    } else {
      result.push({ ...item, repeatCount: item.repeatCount || 1 });
    }
  }
  return result;
}

/** 在实时遥测快照中为某条落盘 AssistantMessage 寻找最匹配的精确遥测 */
function matchAssistantTelemetry(
  msg: PiAgentMessage,
  liveTelemetry?: SessionLiveTelemetrySnapshot | null
): LiveAssistantTelemetry | undefined {
  if (!liveTelemetry) return undefined;
  if (typeof msg.responseId === 'string' && msg.responseId.trim()) {
    const byResp = liveTelemetry.assistantByKey[msg.responseId.trim()];
    if (byResp) return byResp;
  }
  if (typeof msg.timestamp === 'number') {
    const byTs = liveTelemetry.assistantByKey[`ts:${msg.timestamp}`];
    if (byTs) return byTs;
    // 兜底：在 ±3000ms 窗口内匹配最近一条同模型遥测
    let best: LiveAssistantTelemetry | undefined;
    let bestDelta = 3001;
    for (const candidate of liveTelemetry.assistantList) {
      const refTs = candidate.messageTimestamp ?? candidate.wallTimestamp;
      const delta = Math.abs(refTs - msg.timestamp);
      if (delta < bestDelta && (!msg.model || !candidate.model || candidate.model === msg.model)) {
        best = candidate;
        bestDelta = delta;
      }
    }
    return best;
  }
  return undefined;
}

/** 将 fallbackMessages 优雅降级合成为兼容 PiSessionEntry[] 线性链（供预览态或无 entries 时使用） */
function synthesizeEntriesFromFallbackMessages(messages: PiAgentMessage[]): PiSessionEntry[] {
  const entries: PiSessionEntry[] = [];
  let prevId: string | null = null;
  const baseTs = Date.now() - messages.length * 1000;

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const id = `fallback-${i}`;
    const tsMs = typeof msg.timestamp === 'number' ? msg.timestamp : baseTs + i * 1000;
    const iso = new Date(tsMs).toISOString();

    if (msg.role === 'compactionSummary') {
      entries.push({
        type: 'compaction',
        id,
        parentId: prevId,
        timestamp: iso,
        summary: msg.summary || extractResultText(msg) || '上下文已压缩',
        firstKeptEntryId: id,
        tokensBefore: typeof msg.tokensBefore === 'number' ? msg.tokensBefore : 0,
      });
    } else if (msg.role === 'branchSummary') {
      entries.push({
        type: 'branch_summary',
        id,
        parentId: prevId,
        timestamp: iso,
        fromId: msg.fromId || '',
        summary: msg.summary || extractResultText(msg) || '分支摘要',
      });
    } else if (msg.role === 'custom') {
      entries.push({
        type: 'custom_message',
        id,
        parentId: prevId,
        timestamp: iso,
        customType: msg.customType || 'custom',
        content:
          typeof msg.content === 'string'
            ? msg.content
            : Array.isArray(msg.content)
              ? (msg.content.filter(
                  (b) => b.type === 'text' || b.type === 'image'
                ) as Array<{ type: 'text'; text: string } | PiImageContent>)
              : '',
        display: msg.display !== false,
        details: msg.details,
      });
    } else {
      entries.push({
        type: 'message',
        id,
        parentId: prevId,
        timestamp: iso,
        message: msg,
      });
    }
    prevId = id;
  }

  return entries;
}

/** 按时间切片数组计算占比百分比与 5 类图例统计 */
function finalizeTimeBar(rawSegments: TraceTimeBarSegment[]): {
  segments: TraceTimeBarSegment[];
  legend: TraceTimeCategoryLegend[];
  totalSegmentMs: number;
} {
  const validSegments = rawSegments.filter((s) => s.durationMs > 0);
  const totalSegmentMs = validSegments.reduce((acc, s) => acc + s.durationMs, 0);

  const segments = validSegments.map((seg) => ({
    ...seg,
    percent: totalSegmentMs > 0 ? Math.round((seg.durationMs / totalSegmentMs) * 1000) / 10 : 0,
  }));

  const categories: TraceTimeCategory[] = [
    'thinking',
    'generation',
    'core_tool',
    'external_tool',
    'overhead',
  ];
  const legend: TraceTimeCategoryLegend[] = categories
    .map((cat) => {
      const matched = segments.filter((s) => s.category === cat);
      const dur = matched.reduce((acc, s) => acc + s.durationMs, 0);
      return {
        category: cat,
        label: TIME_CATEGORY_LABELS[cat],
        durationMs: dur,
        percent: totalSegmentMs > 0 ? Math.round((dur / totalSegmentMs) * 1000) / 10 : 0,
        count: matched.length,
      };
    })
    .filter((item) => item.count > 0);

  return { segments, legend, totalSegmentMs };
}

// ============================================================
// 五、核心入口 1：buildPersistedSessionTrace（仅消费已落盘与环境快照）
// ============================================================

/**
 * 构建完整 4 层持久化会话轨迹模型（纯函数，建议在 React useMemo 中仅依赖 entries / leafId / envSnapshot）
 */
export function buildPersistedSessionTrace(input: BuildPersistedTraceInput): SessionTraceModel {
  const {
    envSnapshot = null,
    sessionStats = null,
    sessionState = null,
    fallbackMessages = [],
    liveTelemetry = null,
    committedLoadout = null,
  } = input;

  const sessionId =
    input.sessionId || sessionState?.sessionId || sessionStats?.sessionId || 'session';
  const rawEntries = Array.isArray(input.entries) ? input.entries : [];

  // 决定数据源模式：权威 entries / 降级 fallbackMessages / 空会话
  const sourceMode: SessionTraceModel['sourceMode'] =
    rawEntries.length > 0
      ? 'entries'
      : fallbackMessages.length > 0
        ? 'fallback_messages'
        : 'empty';

  const workingEntries: PiSessionEntry[] =
    sourceMode === 'entries'
      ? rawEntries
      : sourceMode === 'fallback_messages'
        ? synthesizeEntriesFromFallbackMessages(fallbackMessages)
        : [];

  // ------------------------------------------------------------
  // 1. O(N) 树拓扑索引 + 严格沿 leafId -> parentId 回溯唯一活跃主线
  // ------------------------------------------------------------
  const byId = new Map<string, PiSessionEntry>();
  const childrenById = new Map<string | null, PiSessionEntry[]>();
  for (const entry of workingEntries) {
    byId.set(entry.id, entry);
    const parentKey = entry.parentId ?? null;
    const list = childrenById.get(parentKey);
    if (list) list.push(entry);
    else childrenById.set(parentKey, [entry]);
  }

  let effectiveLeafId: string | null = null;
  if (sourceMode === 'entries' && input.leafId === null) {
    // 严格对齐 Pi buildSessionPath：显式 leafId === null（如 resetLeaf()）表示位于根之前，活跃路径为空
    effectiveLeafId = null;
  } else if (typeof input.leafId === 'string' && byId.has(input.leafId)) {
    effectiveLeafId = input.leafId;
  } else if (workingEntries.length > 0) {
    // 仅在未传 leafId（undefined，如 fallback_messages 模式）或目标 ID 不在 entries 中时回退到末尾
    effectiveLeafId = workingEntries[workingEntries.length - 1].id;
  }

  const activePath: PiSessionEntry[] = [];
  if (effectiveLeafId) {
    const visited = new Set<string>();
    let cursor: string | null = effectiveLeafId;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const entry = byId.get(cursor);
      if (!entry) break;
      activePath.push(entry);
      cursor = entry.parentId ?? null;
    }
    activePath.reverse();
  }

  const activePathIds = new Set(activePath.map((e) => e.id));
  const activePathIndexById = new Map<string, number>();
  activePath.forEach((e, idx) => activePathIndexById.set(e.id, idx));

  // 计算活跃路径上的分叉点信息（绝不混入废弃分支的内容，仅记录旁路分支数与首句预览）
  const branchForkById = new Map<string, TraceBranchForkInfo>();
  let branchPointCount = 0;
  for (let i = 0; i < activePath.length; i++) {
    const entry = activePath[i];
    const children = childrenById.get(entry.id) || [];
    if (children.length > 1) {
      const siblings = children
        .filter((child) => !activePathIds.has(child.id))
        .map((child) => ({
          entryId: child.id,
          preview: summarizeEntryForBranchPreview(child),
          timestamp: parseIsoTimestamp(child.timestamp),
        }));
      if (siblings.length > 0) {
        branchPointCount += 1;
        branchForkById.set(entry.id, {
          branchCount: children.length,
          siblingCount: siblings.length,
          siblings,
        });
      }
    }
  }

  // ------------------------------------------------------------
  // 2. 压缩边界三段标注（对齐 Pi buildContextEntries）
  // ------------------------------------------------------------
  let lastCompactionIdx = -1;
  let lastCompactionEntry: PiCompactionEntry | null = null;
  let compactionCount = 0;
  for (let i = 0; i < activePath.length; i++) {
    if (activePath[i].type === 'compaction') {
      compactionCount += 1;
      lastCompactionIdx = i;
      lastCompactionEntry = activePath[i] as PiCompactionEntry;
    }
  }

  let firstKeptIdx = -1;
  if (lastCompactionEntry && lastCompactionIdx >= 0) {
    if (lastCompactionEntry.firstKeptEntryId === lastCompactionEntry.id) {
      firstKeptIdx = lastCompactionIdx;
    } else {
      const idx = activePathIndexById.get(lastCompactionEntry.firstKeptEntryId);
      firstKeptIdx = idx !== undefined ? idx : lastCompactionIdx;
    }
  }

  const getCompactionRegion = (pathIdx: number): TraceCompactionRegion => {
    if (lastCompactionIdx < 0) return 'active';
    if (pathIdx < firstKeptIdx) return 'archived_before_compaction';
    if (pathIdx < lastCompactionIdx) return 'kept_before_compaction';
    return 'active_after_compaction';
  };

  // ------------------------------------------------------------
  // 3. 重放活跃路径上的 LabelEntry / SessionInfoEntry / ContextEditEntry
  // ------------------------------------------------------------
  const labelsByTargetId = new Map<string, string>();
  const contextEditsByTargetId = new Map<string, TraceContextEditMark>();
  let latestSessionName: string | undefined = sessionState?.sessionName;

  for (const entry of activePath) {
    if (entry.type === 'label') {
      const le = entry as PiLabelEntry;
      if (le.label === undefined || le.label === '') {
        labelsByTargetId.delete(le.targetId);
      } else {
        labelsByTargetId.set(le.targetId, le.label);
      }
    } else if (entry.type === 'session_info') {
      const se = entry as PiSessionInfoEntry;
      latestSessionName = se.name || undefined;
    } else if (entry.type === 'context_edit') {
      const ce = entry as PiContextEditEntry;
      let replacementPreview: string | undefined;
      if (ce.replacement !== null) {
        const c = ce.replacement.content;
        const txt =
          typeof c === 'string'
            ? c
            : Array.isArray(c)
              ? c
                  .map((b) => (b.type === 'text' ? b.text : `[${b.type}]`))
                  .join(' ')
              : '';
        replacementPreview = txt.slice(0, 120);
      }
      contextEditsByTargetId.set(ce.targetId, {
        mode: ce.replacement === null ? 'omitted' : 'replaced',
        editEntryId: ce.id,
        editNodeId: `ctx-edit-${ce.id}`,
        editTimestamp: parseIsoTimestamp(ce.timestamp),
        replacementPreview,
      });
    }
  }

  // ------------------------------------------------------------
  // 4. 计算投影消息下标（用于定位主聊天流 [data-trace-msg-index]）
  // ------------------------------------------------------------
  const projectedMsgIndexByEntryId = new Map<string, number>();
  let compactionMessageIndex: number | undefined;
  let projectedCursor = 0;

  if (lastCompactionEntry && lastCompactionIdx >= 0) {
    // 对齐 buildSessionContext：若 compaction 有 systemMessage，投影时会先输出 1 条 system 消息，再输出 compactionSummary
    if (lastCompactionEntry.systemMessage) {
      projectedCursor += 1;
    }
    compactionMessageIndex = projectedCursor;
    projectedMsgIndexByEntryId.set(lastCompactionEntry.id, projectedCursor);
    projectedCursor += 1;

    // 保留区（跳过旧 system 消息）
    for (let i = firstKeptIdx; i < lastCompactionIdx; i++) {
      const e = activePath[i];
      if (contextEditsByTargetId.get(e.id)?.mode === 'omitted') continue;
      if (e.type === 'message' && e.message.role === 'system') continue;
      if (
        e.type === 'message' ||
        (e.type === 'branch_summary' && Boolean(e.summary)) ||
        e.type === 'custom_message'
      ) {
        projectedMsgIndexByEntryId.set(e.id, projectedCursor++);
      }
    }
    // 压缩后新增区
    for (let i = lastCompactionIdx + 1; i < activePath.length; i++) {
      const e = activePath[i];
      if (contextEditsByTargetId.get(e.id)?.mode === 'omitted') continue;
      if (
        e.type === 'message' ||
        (e.type === 'branch_summary' && Boolean(e.summary)) ||
        e.type === 'custom_message'
      ) {
        projectedMsgIndexByEntryId.set(e.id, projectedCursor++);
      }
    }
  } else {
    for (let i = 0; i < activePath.length; i++) {
      const e = activePath[i];
      if (contextEditsByTargetId.get(e.id)?.mode === 'omitted') continue;
      if (
        e.type === 'message' ||
        (e.type === 'branch_summary' && Boolean(e.summary)) ||
        e.type === 'custom_message'
      ) {
        projectedMsgIndexByEntryId.set(e.id, projectedCursor++);
      }
    }
  }

  // 如果外部传入了真实的 fallbackMessages（主聊天消息数组），为未命中者用 timestamp/toolCallId 校准一次下标
  if (fallbackMessages.length > 0 && lastCompactionEntry) {
    const compactIdx = fallbackMessages.findIndex((m) => m.role === 'compactionSummary');
    if (compactIdx >= 0) {
      compactionMessageIndex = compactIdx;
    }
  }

  // ------------------------------------------------------------
  // 5. 预扫描活跃路径中的 ToolResult（按 toolCallId 建立 O(1) 配对表）
  // ------------------------------------------------------------
  const toolResultByCallId = new Map<
    string,
    { entry: PiSessionMessageEntry; msg: PiAgentMessage; pathIdx: number }
  >();
  for (let i = 0; i < activePath.length; i++) {
    const e = activePath[i];
    if (e.type === 'message' && e.message.role === 'toolResult' && e.message.toolCallId) {
      toolResultByCallId.set(e.message.toolCallId, {
        entry: e,
        msg: e.message,
        pathIdx: i,
      });
    }
  }

  // ------------------------------------------------------------
  // 6. 准备瞬态事件锚点索引（按 anchorAfterEntryId 挂载到对应轮次）
  // ------------------------------------------------------------
  const transientByAnchor = new Map<string, LiveTransientEvent[]>();
  const unanchoredTransients: LiveTransientEvent[] = [];
  const compactionTransientMetaByTs: LiveTransientEvent[] = [];

  if (liveTelemetry?.transientEvents?.length) {
    for (const ev of liveTelemetry.transientEvents) {
      if (ev.kind === 'compaction_transient' && ev.status === 'done') {
        // 成功的压缩瞬态记录用于给落盘 CompactionEntry 补充 reason / estimatedTokensAfter
        compactionTransientMetaByTs.push(ev);
        continue;
      }
      if (ev.kind === 'bash_execution_update') {
        // 已落盘阶段跳过中间输出碎片，仅留给流式叠加态展示
        continue;
      }
      if (ev.anchorAfterEntryId && activePathIds.has(ev.anchorAfterEntryId)) {
        const list = transientByAnchor.get(ev.anchorAfterEntryId);
        if (list) list.push(ev);
        else transientByAnchor.set(ev.anchorAfterEntryId, [ev]);
      } else {
        unanchoredTransients.push(ev);
      }
    }
  }

  // ------------------------------------------------------------
  // 7. 主遍历状态容器初始化（单次线性扫描构建全部 4 层模型）
  // ------------------------------------------------------------
  const nodeMap: Record<string, TraceNodeRecord> = {};
  const allTurns: TraceTurnCard[] = [];
  const allMilestones: TraceMilestoneBanner[] = [];
  const activeStoryStream: TraceStoryElement[] = [];
  const archivedStoryStream: TraceStoryElement[] = [];
  const rawTimeSegments: TraceTimeBarSegment[] = [];

  // Layer 0 System Prompt Replay 状态
  const replayedSections = new Map<string, TraceSystemSectionItem>();
  const replayedTools = new Map<string, { decl: PiToolDeclaration; addedAtEntryId: string }>();
  const systemPatches: TraceSystemPatchRecord[] = [];
  let hasPersistedSystemMessage = false;
  let isForcedPrompt = false;
  let forcedPromptContent: string | undefined;
  let initialSystemNodeId: string | undefined;

  // 初始模型 / 思考强度（首轮前捕获用于 Layer 0，不刷噪音横幅）
  let currentModelId: string | undefined = sessionState?.model?.id;
  let currentModelName: string | undefined = sessionState?.model?.name;
  let currentProvider: string | undefined = sessionState?.model?.provider;
  let currentThinkingLevel: string | undefined = sessionState?.thinkingLevel;
  let hasSeenFirstUserTurn = false;

  // 命中计数与文件汇总（使用归一化 Windows 路径作为唯一键）
  const mcpHits = new Map<string, number>();
  const mcpHitsByCanon = new Map<string, number>();
  const skillHits = new Map<string, number>();
  const skillPathHits = new Map<string, number>();
  const ruleHits = new Map<string, number>(); // key 为归一化路径或小写文件名
  const toolHitsByName = new Map<string, number>();
  const readFileMap = new Map<string, TraceFileSummary>();
  const modifiedFileMap = new Map<string, TraceFileSummary>();
  let currentPersistedSkills: ParsedPersistedSkillItem[] = [];
  let currentPersistedMcps: ParsedPersistedMcpServerItem[] = [];

  const recordFileAccess = (
    rawPath: string,
    action: 'read' | 'write' | 'edit',
    fromCompactionDetails = false
  ) => {
    const clean = rawPath.trim();
    if (!clean) return;
    const normalizedKey = normalizeWinPath(clean);
    if (!normalizedKey) return;
    const targetMap = action === 'read' ? readFileMap : modifiedFileMap;
    const prev = targetMap.get(normalizedKey);
    if (prev) {
      if (!fromCompactionDetails) prev.count += 1;
      if (action === 'write') prev.action = 'write';
    } else {
      targetMap.set(normalizedKey, {
        path: clean,
        normalizedKey,
        basename: getBaseName(clean),
        action,
        count: fromCompactionDetails ? 0 : 1,
        fromCompactionDetails,
      });
    }
  };

  // 全口径 Token 与计费账本（严守红线 1：reasoning 不二次相加）
  const tokenLedger = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    totalTokens: 0,
    costUsd: 0,
  };
  const tokenBreakdown = {
    assistantTokens: 0,
    nestedToolTokens: 0,
    summaryTokens: 0,
    standaloneUsageTokens: 0,
  };

  let totalThinkingCount = 0;
  let totalToolCallCount = 0;
  let totalErrorCount = 0;
  let totalRetryCount = 0;
  let lowLevelCustomCount = 0;
  let latestTps: number | null = null;
  let latestTtftMs: number | null = null;
  let globalOrderIndex = 0;
  let turnCounter = 0;

  let currentTurn: TraceTurnCard | null = null;
  let currentTurnExtraPlanMs = 0;
  let currentTurnExtraPlanEstimated = false;
  let lastTurnAnchorTs: number | undefined;
  let prevModelLabel: string | undefined;
  let prevThinkingLabel: string | undefined;

  const pushToRegionStream = (region: TraceCompactionRegion, elem: TraceStoryElement) => {
    if (region === 'archived_before_compaction') {
      archivedStoryStream.push(elem);
    } else {
      activeStoryStream.push(elem);
    }
  };

  const makeJumpAnchor = (
    entryId: string | undefined,
    region: TraceCompactionRegion,
    toolCallId?: string
  ): TraceJumpAnchor => {
    if (region === 'archived_before_compaction' && lastCompactionEntry) {
      return {
        entryId,
        toolCallId,
        compactedIntoEntryId: lastCompactionEntry.id,
        compactionMessageIndex,
      };
    }
    return {
      entryId,
      toolCallId,
      messageIndex: entryId ? projectedMsgIndexByEntryId.get(entryId) : undefined,
    };
  };

  const finalizeCurrentTurn = () => {
    if (!currentTurn) return;
    currentTurn.collapsedItems = collapseTurnTimelineItems(currentTurn.items);
    // 计算本轮有效执行总耗时：包含轮内步骤耗时 + 纯工具调度回合的模型决策耗时，与顶部耗时条 100% 严格对齐
    const itemsDurationSum = currentTurn.items.reduce((acc, it) => acc + (it.durationMs || 0), 0);
    currentTurn.durationMs = itemsDurationSum + currentTurnExtraPlanMs;
    currentTurn.isDurationEstimated =
      currentTurn.items.some((it) => (it.durationMs || 0) > 0 && it.isDurationEstimated) ||
      (currentTurnExtraPlanMs > 0 && currentTurnExtraPlanEstimated);
    if (currentTurn.items.some((it) => it.status === 'running')) {
      currentTurn.status = 'running';
    } else if (currentTurn.items.some((it) => it.kind === 'assistant' && it.assistantMeta?.stopReason === 'aborted')) {
      currentTurn.status = 'aborted';
    } else if (currentTurn.counts.errors > 0 && !currentTurn.items.some((it) => it.kind === 'assistant' && it.status === 'done')) {
      currentTurn.status = 'error';
    } else {
      currentTurn.status = 'done';
    }
    currentTurn = null;
    currentTurnExtraPlanMs = 0;
    currentTurnExtraPlanEstimated = false;
  };

  /** 重放单条 SystemMessage 并返回补丁记录（同时更新 Layer 0 状态） */
  const applySystemMessageReplay = (
    sysMsg: PiAgentMessage,
    entryId: string,
    rawEntry: unknown,
    timestamp: number | undefined,
    region: TraceCompactionRegion,
    fromCompactionCheckpoint: boolean
  ): TraceSystemPatchRecord | null => {
    const isInitial = !hasPersistedSystemMessage;
    hasPersistedSystemMessage = true;

    const sectionDiffs: TraceSystemSectionDiff[] = [];
    const toolsAdded: PiToolDeclaration[] = Array.isArray(sysMsg.toolsAdded)
      ? sysMsg.toolsAdded.filter((t): t is PiToolDeclaration => Boolean(t && typeof t.name === 'string'))
      : [];
    const toolsRemoved: string[] = Array.isArray(sysMsg.toolsRemoved)
      ? sysMsg.toolsRemoved
          .map((t) => (typeof t === 'string' ? t : t?.name))
          .filter((n): n is string => Boolean(n))
      : [];

    // 若存在 sections 字段，按命名段重放（压缩检查点为全量快照，需清理不在快照中的旧分段）
    if (sysMsg.sections && typeof sysMsg.sections === 'object') {
      isForcedPrompt = false;

      if (fromCompactionCheckpoint) {
        for (const [oldKey, prevSec] of Array.from(replayedSections.entries())) {
          if (
            !Object.prototype.hasOwnProperty.call(sysMsg.sections, oldKey) ||
            sysMsg.sections[oldKey] === null
          ) {
            replayedSections.delete(oldKey);
            sectionDiffs.push({
              key: oldKey,
              title: prevSec.title,
              changeType: 'removed',
              beforeCleanContent: prevSec.cleanContent,
              afterCleanContent: '',
              beforeTokens: prevSec.estimatedTokens,
              afterTokens: 0,
            });
          }
        }
      }

      for (const [key, rawVal] of Object.entries(sysMsg.sections)) {
        const prev = replayedSections.get(key);
        if (rawVal === null) {
          if (prev) {
            replayedSections.delete(key);
            sectionDiffs.push({
              key,
              title: prev.title,
              changeType: 'removed',
              beforeCleanContent: prev.cleanContent,
              afterCleanContent: '',
              beforeTokens: prev.estimatedTokens,
              afterTokens: 0,
            });
          }
          continue;
        }
        const rawStr = typeof rawVal === 'string' ? rawVal : String(rawVal);
        const cleanStr = stripSectionXmlWrapper(key, rawStr);
        const tokens = estimateTokens(cleanStr);
        const title = getSectionChineseTitle(key);
        const nextSection: TraceSystemSectionItem = {
          key,
          title,
          rawContent: rawStr,
          cleanContent: cleanStr,
          charCount: cleanStr.length,
          estimatedTokens: tokens,
          sourceEntryId: entryId,
        };
        replayedSections.set(key, nextSection);

        if (!prev) {
          sectionDiffs.push({
            key,
            title,
            changeType: 'added',
            beforeCleanContent: '',
            afterCleanContent: cleanStr,
            beforeTokens: 0,
            afterTokens: tokens,
          });
        } else if (prev.cleanContent !== cleanStr) {
          sectionDiffs.push({
            key,
            title,
            changeType: 'updated',
            beforeCleanContent: prev.cleanContent,
            afterCleanContent: cleanStr,
            beforeTokens: prev.estimatedTokens,
            afterTokens: tokens,
          });
        }
      }
    } else {
      // forceSystemPrompt 场景：整段存在 content 中
      const forcedText = extractResultText(sysMsg).trim();
      if (forcedText) {
        if (fromCompactionCheckpoint) {
          for (const [oldKey, prevSec] of Array.from(replayedSections.entries())) {
            replayedSections.delete(oldKey);
            sectionDiffs.push({
              key: oldKey,
              title: prevSec.title,
              changeType: 'removed',
              beforeCleanContent: prevSec.cleanContent,
              afterCleanContent: '',
              beforeTokens: prevSec.estimatedTokens,
              afterTokens: 0,
            });
          }
        }
        const prevText = forcedPromptContent || '';
        isForcedPrompt = true;
        forcedPromptContent = forcedText;
        if (prevText !== forcedText) {
          sectionDiffs.push({
            key: 'forced_prompt',
            title: '完整系统提示词 (Forced)',
            changeType: prevText ? 'updated' : 'added',
            beforeCleanContent: prevText,
            afterCleanContent: forcedText,
            beforeTokens: estimateTokens(prevText),
            afterTokens: estimateTokens(forcedText),
          });
        }
      }
    }

    // 工具增删重放（压缩检查点中 toolsAdded 代表该边界的完整工具集合，需清理不在快照中的旧工具）
    if (fromCompactionCheckpoint && Array.isArray(sysMsg.toolsAdded)) {
      const checkpointToolNames = new Set(toolsAdded.map((t) => t.name));
      for (const existingName of Array.from(replayedTools.keys())) {
        if (!checkpointToolNames.has(existingName)) {
          replayedTools.delete(existingName);
          if (!toolsRemoved.includes(existingName)) {
            toolsRemoved.push(existingName);
          }
        }
      }
    }
    const effectiveToolsAdded: PiToolDeclaration[] = [];
    for (const tool of toolsAdded) {
      const existed = replayedTools.has(tool.name);
      replayedTools.set(tool.name, { decl: tool, addedAtEntryId: entryId });
      if (!fromCompactionCheckpoint || !existed) {
        effectiveToolsAdded.push(tool);
      }
    }
    for (const removedName of toolsRemoved) {
      replayedTools.delete(removedName);
    }

    // 构造人话摘要
    let summary = '';
    if (isInitial) {
      const secCount = replayedSections.size;
      const toolCount = replayedTools.size;
      summary = isForcedPrompt
        ? `开局装载自定义系统提示词与 ${toolCount} 个工具`
        : `开局装配 ${secCount} 段系统提示与 ${toolCount} 个工具`;
    } else {
      const parts: string[] = [];
      if (effectiveToolsAdded.length > 0) {
        const previewNames = effectiveToolsAdded
          .slice(0, 3)
          .map((t) => t.name)
          .join('、');
        parts.push(
          `动态解锁 ${effectiveToolsAdded.length} 个新工具（${previewNames}${effectiveToolsAdded.length > 3 ? ' 等' : ''}）`
        );
      }
      if (toolsRemoved.length > 0) {
        parts.push(`移除 ${toolsRemoved.length} 个工具`);
      }
      if (sectionDiffs.length > 0) {
        const titles = sectionDiffs
          .slice(0, 2)
          .map((d) => d.title)
          .join('、');
        parts.push(
          `更新 ${sectionDiffs.length} 段系统提示（${titles}${sectionDiffs.length > 2 ? ' 等' : ''}）`
        );
      }
      if (parts.length === 0) {
        // 压缩检查点与当前完全一致时，不产生冗余热变更节点
        if (fromCompactionCheckpoint) return null;
        summary = '同步系统提示词快照';
      } else {
        summary = parts.join('，');
      }
    }

    const nodeId = fromCompactionCheckpoint ? `sys-cp-${entryId}` : `sys-${entryId}`;
    const patch: TraceSystemPatchRecord = {
      id: nodeId,
      entryId,
      timestamp,
      isInitial,
      fromCompactionCheckpoint,
      summary,
      sectionDiffs,
      toolsAdded: effectiveToolsAdded,
      toolsRemoved,
    };
    systemPatches.push(patch);

    if (isInitial) {
      initialSystemNodeId = nodeId;
    }

    // 实时同步当前分支重放后的权威 Skills / MCP 清单，供后续轮次工具调用精准匹配名称与点亮计数
    currentPersistedSkills = parsePersistedSkillsFromSection(
      replayedSections.get('skills')?.cleanContent || (isForcedPrompt ? forcedPromptContent || '' : '')
    );
    currentPersistedMcps = collectPersistedMcpServers(
      replayedSections.get('mcp_servers')?.cleanContent || '',
      replayedSections.get('codemode')?.cleanContent || ''
    );

    const snapshotSections = Array.from(replayedSections.values());
    nodeMap[nodeId] = {
      id: nodeId,
      kind: 'system',
      title: isInitial ? '开局系统提示词与工具箱' : summary,
      subtitle: isInitial ? `${snapshotSections.length} 段提示 · ${replayedTools.size} 个工具` : undefined,
      badge: isInitial ? '开局装配' : '环境热更新',
      category: 'system',
      status: 'info',
      timestamp,
      entryId,
      compactionRegion: region,
      label: labelsByTargetId.get(entryId),
      branchFork: branchForkById.get(entryId),
      plainDetail: {
        kind: 'system',
        summary,
        isInitial,
        fromCompactionCheckpoint,
        sections: snapshotSections,
        sectionDiffs,
        toolsAdded,
        toolsRemoved,
        forcedPromptContent: isForcedPrompt ? forcedPromptContent : undefined,
      },
      rawJsonPayload: {
        entry: rawEntry,
        replayedSectionKeys: snapshotSections.map((s) => s.key),
      },
      jumpAnchor: makeJumpAnchor(entryId, region),
    };

    return patch;
  };

  /** 把锚定在某 entryId 之后的瞬态事件（自动重试 / 扩展报错 / 压缩失败）挂载到故事线 */
  const flushTransientEvents = (events: LiveTransientEvent[], region: TraceCompactionRegion) => {
    for (const ev of events) {
      const nodeId = `live-ev-${ev.id}`;
      const isErr = ev.status === 'error';
      if (ev.kind === 'auto_retry' || ev.kind === 'summarization_retry') {
        totalRetryCount += 1;
        if (currentTurn) currentTurn.counts.retries += 1;
      }
      if (isErr) {
        totalErrorCount += 1;
        if (currentTurn) currentTurn.counts.errors += 1;
      }

      const waitDuration =
        typeof ev.delayMs === 'number' && ev.delayMs > 0 ? Math.round(ev.delayMs) : undefined;
      if (waitDuration) {
        rawTimeSegments.push({
          id: `seg-${nodeId}`,
          nodeId,
          turnNo: currentTurn?.turnNo,
          category: 'overhead',
          label: `${currentTurn ? `第 ${currentTurn.turnNo} 轮 · ` : ''}${ev.title}`,
          durationMs: waitDuration,
          isEstimated: false,
          percent: 0,
          status: ev.status,
        });
      }

      const metaPairs: Array<{ label: string; value: string }> = [];
      if (ev.attempt !== undefined) {
        metaPairs.push({
          label: '重试次数',
          value: ev.maxAttempts ? `${ev.attempt} / ${ev.maxAttempts}` : `${ev.attempt}`,
        });
      }
      if (ev.delayMs !== undefined) {
        metaPairs.push({ label: '退避等待', value: `${ev.delayMs} ms` });
      }
      if (ev.extensionPath) metaPairs.push({ label: '扩展路径', value: ev.extensionPath });
      if (ev.extensionEvent) metaPairs.push({ label: '触发钩子', value: ev.extensionEvent });
      if (ev.errorMessage) metaPairs.push({ label: '异常原文', value: ev.errorMessage });
      if (ev.finalError) metaPairs.push({ label: '最终错误', value: ev.finalError });

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title: ev.title,
        subtitle: ev.detail,
        badge:
          ev.kind === 'extension_error'
            ? '扩展异常'
            : ev.kind === 'compaction_transient'
              ? '压缩事件'
              : '自动重试',
        category: 'system',
        status: ev.status,
        timestamp: ev.timestamp,
        durationMs: waitDuration,
        isDurationEstimated: false,
        turnId: currentTurn?.id,
        turnNo: currentTurn?.turnNo,
        compactionRegion: region,
        plainDetail: {
          kind: 'event',
          eventType: ev.kind,
          triggerReason:
            ev.kind === 'extension_error'
              ? `扩展钩子 ${ev.extensionEvent || 'runtime'} 执行抛出未捕获异常。`
              : ev.kind === 'compaction_transient'
                ? `上下文压缩流程状态变更（${ev.compactionReason || '自动'}）。`
                : `模型服务接口临时限流或网络波动（${ev.errorMessage || '连接异常'}），Pi 内核触发自动退避重试。`,
          contextImpact: '该事件为运行期瞬态状态，不会写入持久化会话历史，不影响模型上下文内容。',
          tokenImpact: '重试等待本身不额外计费；成功后的正式模型回复会正常计入账单。',
          contentText: ev.detail,
          metaPairs,
        },
        rawJsonPayload: {
          transientEvent: ev,
          rawRpcEvents: ev.rawEvents,
        },
      };

      if (currentTurn) {
        currentTurn.items.push({
          id: nodeId,
          kind: ev.kind === 'extension_error' ? 'extension_error' : 'retry',
          category: 'system',
          timeCategory: 'overhead',
          originTag: ev.kind === 'extension_error' ? '扩展' : '内核',
          actionBadge: ev.kind === 'extension_error' ? '异常' : '重试',
          sourceLabel:
            ev.kind === 'extension_error' ? 'Pi 扩展运行时' : 'Pi 内核 · 自动容错',
          title: ev.title,
          subtitle: ev.detail,
          status: ev.status,
          timestamp: ev.timestamp,
          durationMs: waitDuration,
          isDurationEstimated: false,
          compactionRegion: region,
          errorSnippet: isErr ? (ev.finalError || ev.errorMessage || ev.detail)?.slice(0, 140) : undefined,
          repeatCount: 1,
        });
      } else {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: ev.kind === 'extension_error' ? 'extension_error' : 'retry',
          orderIndex: ++globalOrderIndex,
          title: ev.title,
          subtitle: ev.detail,
          badge: ev.kind === 'extension_error' ? '扩展报错' : '自动重试',
          tone: isErr ? 'rose' : 'amber',
          timestamp: ev.timestamp,
          compactionRegion: region,
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }
    }
  };

  // ------------------------------------------------------------
  // 8. 顺序遍历活跃主线 activePath，构建 4 层完整故事线与节点索引
  // ------------------------------------------------------------
  for (let i = 0; i < activePath.length; i++) {
    const entry = activePath[i];
    const region = getCompactionRegion(i);
    const entryTs = parseIsoTimestamp(entry.timestamp);
    const label = labelsByTargetId.get(entry.id);
    const contextEdit = contextEditsByTargetId.get(entry.id);
    const branchFork = branchForkById.get(entry.id);

    // -------------------- 8.1 model_change & thinking_level_change --------------------
    if (entry.type === 'model_change' || entry.type === 'thinking_level_change') {
      const nextEntry = activePath[i + 1];

      if (!hasSeenFirstUserTurn) {
        // 开局首轮前的初始参数声明直接归入 Layer 0 装备栏（消灭开头噪音）
        if (entry.type === 'model_change') {
          const mc = entry as PiModelChangeEntry;
          currentProvider = mc.provider;
          currentModelId = mc.modelId;
          prevModelLabel = mc.provider ? `${mc.provider}/${mc.modelId}` : mc.modelId;
        } else {
          const tc = entry as PiThinkingLevelChangeEntry;
          currentThinkingLevel = tc.thinkingLevel;
          prevThinkingLabel = tc.thinkingLevel;
        }
        const anchored = transientByAnchor.get(entry.id);
        if (anchored) flushTransientEvents(anchored, region);
        continue;
      }

      // 中途切换：若紧邻着另一条参数切换（如先换模型再调思考），自动合并为一条优雅微胶囊！
      let combinedNext: PiModelChangeEntry | PiThinkingLevelChangeEntry | null = null;
      if (
        nextEntry &&
        ((entry.type === 'model_change' && nextEntry.type === 'thinking_level_change') ||
          (entry.type === 'thinking_level_change' && nextEntry.type === 'model_change')) &&
        getCompactionRegion(i + 1) === region
      ) {
        combinedNext = nextEntry as PiModelChangeEntry | PiThinkingLevelChangeEntry;
        i += 1; // 消费下一条
      }

      const oldModel = prevModelLabel;
      const oldThinking = prevThinkingLabel;
      const entriesBundle: PiSessionEntry[] = combinedNext ? [entry, combinedNext] : [entry];
      const titleParts: string[] = [];

      for (const item of entriesBundle) {
        if (item.type === 'model_change') {
          currentProvider = item.provider;
          currentModelId = item.modelId;
          prevModelLabel = item.provider ? `${item.provider}/${item.modelId}` : item.modelId;
          titleParts.push(`切换模型至 ${item.modelId}`);
        } else if (item.type === 'thinking_level_change') {
          currentThinkingLevel = item.thinkingLevel;
          prevThinkingLabel = item.thinkingLevel;
          titleParts.push(`思考强度 → ${item.thinkingLevel}`);
        }
      }

      const title = titleParts.join(' · ');
      const nodeId = `state-${entry.id}`;
      const beforeVal = [oldModel, oldThinking ? `思考:${oldThinking}` : ''].filter(Boolean).join(' · ');
      const afterVal = [prevModelLabel, prevThinkingLabel ? `思考:${prevThinkingLabel}` : '']
        .filter(Boolean)
        .join(' · ');

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title,
        subtitle: afterVal,
        badge: '参数切换',
        category: 'system',
        status: 'info',
        timestamp: entryTs,
        entryId: entry.id,
        compactionRegion: region,
        label,
        branchFork,
        plainDetail: {
          kind: 'event',
          eventType: combinedNext ? 'model_and_thinking_change' : entry.type,
          triggerReason: '用户在会话中途切换了大模型或思考推理档位。',
          contextImpact: '保留全部已有上下文，从下一次对话请求起按新模型/新思考强度执行。',
          tokenImpact: '切换参数本身不消耗 Token（但换用不同模型可能重置 Prompt 缓存命中）。',
          beforeValue: beforeVal || undefined,
          afterValue: afterVal || undefined,
          metaPairs: [
            ...(currentProvider ? [{ label: '提供商', value: currentProvider }] : []),
            ...(currentModelId ? [{ label: '目标模型', value: currentModelId }] : []),
            ...(currentThinkingLevel ? [{ label: '思考档位', value: currentThinkingLevel }] : []),
          ],
        },
        rawJsonPayload: combinedNext ? { entries: entriesBundle } : { entry },
        jumpAnchor: makeJumpAnchor(entry.id, region),
      };

      // 若在轮次外则输出中轴横幅，在轮次内则作为轻量状态项
      if (currentTurn) {
        currentTurn.items.push({
          id: nodeId,
          kind: 'state_change',
          category: 'system',
          timeCategory: 'overhead',
          originTag: '状态',
          actionBadge: '参数',
          sourceLabel: 'Pi 会话状态',
          title,
          status: 'info',
          timestamp: entryTs,
          entryId: entry.id,
          compactionRegion: region,
          label,
          branchFork,
          repeatCount: 1,
        });
      } else {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: 'model_thinking_change',
          orderIndex: ++globalOrderIndex,
          title,
          badge: '参数切换',
          tone: 'blue',
          timestamp: entryTs,
          entryId: entry.id,
          compactionRegion: region,
          label,
          branchFork,
          jumpAnchor: makeJumpAnchor(entry.id, region),
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }

      for (const b of entriesBundle) {
        const anchored = transientByAnchor.get(b.id);
        if (anchored) flushTransientEvents(anchored, region);
      }
      continue;
    }

    // -------------------- 8.2 compaction 上下文压缩检查点 --------------------
    if (entry.type === 'compaction') {
      finalizeCurrentTurn();
      const ce = entry as PiCompactionEntry;
      const details = (ce.details || {}) as PiSummaryDetails;
      const readFiles = Array.isArray(details.readFiles) ? details.readFiles : [];
      const modifiedFiles = Array.isArray(details.modifiedFiles) ? details.modifiedFiles : [];
      readFiles.forEach((p) => recordFileAccess(p, 'read', true));
      modifiedFiles.forEach((p) => recordFileAccess(p, 'edit', true));

      if (ce.usage) {
        tokenBreakdown.summaryTokens += accumulateUsage(tokenLedger, ce.usage);
      }

      // 尝试匹配实时捕获的 compaction_end 以获取精确 estimatedTokensAfter 与 reason
      const matchedLiveCompaction = compactionTransientMetaByTs.find(
        (ev) => !entryTs || Math.abs(ev.timestamp - entryTs) < 15000
      );
      const estimatedTokensAfter =
        matchedLiveCompaction?.estimatedTokensAfter ??
        (ce.summary ? estimateTokens(ce.summary) : undefined);
      const savedPercent =
        ce.tokensBefore > 0 && estimatedTokensAfter !== undefined
          ? Math.max(0, Math.min(99, Math.round(((ce.tokensBefore - estimatedTokensAfter) / ce.tokensBefore) * 100)))
          : undefined;

      // 若包含 systemMessage 检查点，同步进 Layer 0（作为检查点不制造多余热更新噪音）
      if (ce.systemMessage) {
        applySystemMessageReplay(ce.systemMessage, ce.id, ce, entryTs, region, true);
      }

      const nodeId = `compact-${ce.id}`;
      const beforeK = ce.tokensBefore >= 1000 ? `${Math.round(ce.tokensBefore / 1000)}k` : `${ce.tokensBefore}`;
      const afterK =
        estimatedTokensAfter !== undefined
          ? estimatedTokensAfter >= 1000
            ? `~${Math.round(estimatedTokensAfter / 1000)}k`
            : `~${estimatedTokensAfter}`
          : '';
      const title = afterK
        ? `上下文瘦身：${beforeK} → ${afterK} tokens${savedPercent !== undefined ? `（省出 ${savedPercent}% 空间）` : ''}`
        : `上下文瘦身：压缩前 ${beforeK} tokens`;

      const archivedTurnsSoFar = allTurns.filter(
        (t) => t.compactionRegion === 'archived_before_compaction'
      ).length;

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'compaction',
        title,
        subtitle: ce.fromHook ? '由扩展钩子执行' : 'Pi 原生上下文压缩',
        badge: '上下文瘦身',
        category: 'system',
        status: 'info',
        timestamp: entryTs,
        entryId: ce.id,
        compactionRegion: region,
        label,
        branchFork,
        plainDetail: {
          kind: 'summary',
          summaryType: 'compaction',
          summaryText: ce.summary || '',
          tokensBefore: ce.tokensBefore,
          estimatedTokensAfter,
          savedPercent,
          firstKeptEntryId: ce.firstKeptEntryId,
          fromHook: ce.fromHook,
          readFiles,
          modifiedFiles,
          usage: ce.usage,
        },
        rawJsonPayload: {
          entry: ce,
          liveCompactionMeta: matchedLiveCompaction,
        },
        jumpAnchor: {
          entryId: ce.id,
          messageIndex: compactionMessageIndex ?? projectedMsgIndexByEntryId.get(ce.id),
        },
      };

      const banner: TraceMilestoneBanner = {
        id: nodeId,
        kind: 'compaction',
        orderIndex: ++globalOrderIndex,
        title,
        subtitle: ce.summary ? ce.summary.replace(/\s+/g, ' ').slice(0, 96) : undefined,
        badge: '上下文瘦身',
        tone: 'amber',
        timestamp: entryTs,
        entryId: ce.id,
        compactionRegion: region,
        label,
        branchFork,
        compactionMeta: {
          tokensBefore: ce.tokensBefore,
          estimatedTokensAfter,
          savedPercent,
          firstKeptEntryId: ce.firstKeptEntryId,
          archivedTurnCount: archivedTurnsSoFar,
          readFiles,
          modifiedFiles,
        },
        jumpAnchor: {
          entryId: ce.id,
          messageIndex: compactionMessageIndex ?? projectedMsgIndexByEntryId.get(ce.id),
        },
      };
      allMilestones.push(banner);
      pushToRegionStream(region, { kind: 'milestone', milestone: banner });

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.3 branch_summary 跨分支切换摘要 --------------------
    if (entry.type === 'branch_summary') {
      finalizeCurrentTurn();
      const bse = entry as PiBranchSummaryEntry;
      const details = (bse.details || {}) as PiSummaryDetails;
      const readFiles = Array.isArray(details.readFiles) ? details.readFiles : [];
      const modifiedFiles = Array.isArray(details.modifiedFiles) ? details.modifiedFiles : [];
      readFiles.forEach((p) => recordFileAccess(p, 'read', true));
      modifiedFiles.forEach((p) => recordFileAccess(p, 'edit', true));

      if (bse.usage) {
        tokenBreakdown.summaryTokens += accumulateUsage(tokenLedger, bse.usage);
      }

      const nodeId = `branch-sum-${bse.id}`;
      const title = '分支切换摘要：继承了旧分支的探索结论';
      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'branch_summary',
        title,
        subtitle: bse.fromId ? `来源叶子 ${bse.fromId}` : undefined,
        badge: '分支摘要',
        category: 'system',
        status: 'info',
        timestamp: entryTs,
        entryId: bse.id,
        compactionRegion: region,
        label,
        branchFork,
        plainDetail: {
          kind: 'summary',
          summaryType: 'branch_summary',
          summaryText: bse.summary || '',
          fromId: bse.fromId,
          fromHook: bse.fromHook,
          readFiles,
          modifiedFiles,
          usage: bse.usage,
        },
        rawJsonPayload: { entry: bse },
        jumpAnchor: makeJumpAnchor(bse.id, region),
      };

      const banner: TraceMilestoneBanner = {
        id: nodeId,
        kind: 'branch_summary',
        orderIndex: ++globalOrderIndex,
        title,
        subtitle: bse.summary ? bse.summary.replace(/\s+/g, ' ').slice(0, 96) : undefined,
        badge: '分支摘要',
        tone: 'teal',
        timestamp: entryTs,
        entryId: bse.id,
        compactionRegion: region,
        label,
        branchFork,
        jumpAnchor: makeJumpAnchor(bse.id, region),
      };
      allMilestones.push(banner);
      pushToRegionStream(region, { kind: 'milestone', milestone: banner });

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.4 usage 独立计费条目（如 cache_warm） --------------------
    if (entry.type === 'usage') {
      const ue = entry as PiUsageEntry;
      const addedTokens = accumulateUsage(tokenLedger, ue.usage);
      tokenBreakdown.standaloneUsageTokens += addedTokens;

      const nodeId = `usage-${ue.id}`;
      const kindLabel = ue.kind === 'cache_warm' ? '后台缓存预热' : `后台模型操作 (${ue.kind})`;
      const tokText =
        addedTokens >= 1000 ? `${(addedTokens / 1000).toFixed(1)}k tokens` : `${addedTokens} tokens`;
      const title = `${kindLabel} (${ue.kind}) · ${tokText}`;

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title,
        subtitle: ue.note || `${ue.provider}/${ue.model}`,
        badge: '后台计费',
        category: 'system',
        status: 'info',
        timestamp: entryTs,
        entryId: ue.id,
        compactionRegion: region,
        label,
        branchFork,
        plainDetail: {
          kind: 'event',
          eventType: `usage:${ue.kind}`,
          triggerReason:
            ue.kind === 'cache_warm'
              ? 'Pi 后台提前预热 Prompt 缓存，加速后续主对话首字响应并节省输入成本。'
              : `Pi 内核或扩展执行了独立模型操作（kind: ${ue.kind}）。`,
          contextImpact: '仅记录后台用量，不会向主对话记忆注入任何消息。',
          tokenImpact: `消耗 ${tokText}${ue.usage.cost?.total > 0 ? `（约 $${ue.usage.cost.total.toFixed(4)}）` : ''}，已自动计入整场总账。`,
          usage: ue.usage,
          metaPairs: [
            { label: '操作类型', value: ue.kind },
            { label: '模型', value: `${ue.provider}/${ue.model}` },
            ...(ue.note ? [{ label: '备注', value: ue.note }] : []),
          ],
        },
        rawJsonPayload: { entry: ue },
        jumpAnchor: makeJumpAnchor(ue.id, region),
      };

      if (currentTurn) {
        currentTurn.items.push({
          id: nodeId,
          kind: 'usage_notice',
          category: 'system',
          timeCategory: 'overhead',
          originTag: '内核',
          actionBadge: '计费',
          sourceLabel: `Pi · ${ue.kind}`,
          title,
          subtitle: ue.note,
          status: 'info',
          timestamp: entryTs,
          entryId: ue.id,
          compactionRegion: region,
          label,
          repeatCount: 1,
        });
      } else {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: 'usage',
          orderIndex: ++globalOrderIndex,
          title,
          subtitle: ue.note,
          badge: ue.kind === 'cache_warm' ? '缓存预热' : '后台计费',
          tone: 'zinc',
          timestamp: entryTs,
          entryId: ue.id,
          compactionRegion: region,
          label,
          branchFork,
          jumpAnchor: makeJumpAnchor(ue.id, region),
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.5 custom_message 扩展上下文注入 --------------------
    if (entry.type === 'custom_message') {
      const cme = entry as PiCustomMessageEntry;
      const contentText =
        typeof cme.content === 'string'
          ? cme.content
          : Array.isArray(cme.content)
            ? cme.content
                .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                .map((b) => b.text)
                .join('\n')
            : '';
      const inlineImages: TraceImageDescriptor[] = Array.isArray(cme.content)
        ? cme.content
            .filter((b): b is PiImageContent => b.type === 'image')
            .map((img) => ({
              mimeType: img.mimeType || 'image/png',
              data: img.data,
              approxBytes: estimateBase64Bytes(img.data),
            }))
        : [];
      const isHiddenFromTui = cme.display === false;
      const nodeId = `custom-msg-${cme.id}`;
      const title = `扩展注入提示 (${cme.customType})${isHiddenFromTui ? ' · 隐式注入·AI 可见' : ''}`;

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title,
        subtitle: contentText.slice(0, 80),
        badge: isHiddenFromTui ? '隐式上下文' : '扩展消息',
        category: 'extension',
        status: 'info',
        timestamp: entryTs,
        entryId: cme.id,
        compactionRegion: region,
        label,
        contextEdit,
        branchFork,
        plainDetail: {
          kind: 'event',
          eventType: `custom_message:${cme.customType}`,
          triggerReason: `扩展 (${cme.customType}) 通过 Pi 扩展接口向对话流注入了上下文提示。`,
          contextImpact: isHiddenFromTui
            ? '虽然在聊天界面中隐藏（display: false），但该内容会实际进入模型记忆并影响后续回答。'
            : '该消息同时显示在对话流中并参与后续模型上下文记忆。',
          tokenImpact: `预计占用上下文约 ~${estimateTokens(contentText)} tokens（随后续请求计入输入）。`,
          contentText,
          inlineImages,
          metaPairs: [
            { label: '扩展标识', value: cme.customType },
            { label: '界面可见', value: cme.display ? '是 (display: true)' : '否 (隐式注入)' },
          ],
        },
        rawJsonPayload: { entry: cme },
        jumpAnchor: makeJumpAnchor(cme.id, region),
      };

      if (currentTurn) {
        currentTurn.items.push({
          id: nodeId,
          kind: 'custom_message',
          category: 'extension',
          timeCategory: 'overhead',
          originTag: '扩展',
          actionBadge: isHiddenFromTui ? '隐式注入' : '扩展消息',
          sourceLabel: `扩展 · ${cme.customType}`,
          title,
          subtitle: contentText.slice(0, 80),
          status: 'info',
          timestamp: entryTs,
          entryId: cme.id,
          messageIndex: projectedMsgIndexByEntryId.get(cme.id),
          compactionRegion: region,
          label,
          contextEdit,
          branchFork,
          isHiddenFromTui,
          hasInlineImages: inlineImages.length > 0,
          repeatCount: 1,
        });
      } else {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: 'custom_message',
          orderIndex: ++globalOrderIndex,
          title,
          subtitle: contentText.slice(0, 96),
          badge: isHiddenFromTui ? '隐式注入·AI 可见' : '扩展注入',
          tone: 'violet',
          timestamp: entryTs,
          entryId: cme.id,
          compactionRegion: region,
          label,
          branchFork,
          jumpAnchor: makeJumpAnchor(cme.id, region),
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.6 custom 扩展底层状态记录（默认受微开关折叠） --------------------
    if (entry.type === 'custom') {
      const cust = entry as PiCustomEntry;
      lowLevelCustomCount += 1;
      const nodeId = `custom-state-${cust.id}`;
      const title = `底层状态记录 (${cust.customType})`;

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title,
        subtitle: '扩展持久化状态，不进入模型上下文',
        badge: '底层状态',
        category: 'extension',
        status: 'info',
        timestamp: entryTs,
        entryId: cust.id,
        compactionRegion: region,
        label,
        branchFork,
        plainDetail: {
          kind: 'event',
          eventType: `custom:${cust.customType}`,
          triggerReason: `扩展或内核组件 (${cust.customType}) 持久化了内部运行状态。`,
          contextImpact: '绝不进入大模型上下文（LLM 不可见），仅用于重载会话时恢复扩展状态。',
          tokenImpact: '零 Token 开销。',
          metaPairs: [
            { label: '状态类型', value: cust.customType },
            { label: '条目 ID', value: cust.id },
          ],
        },
        rawJsonPayload: { entry: cust },
      };

      if (currentTurn) {
        currentTurn.items.push({
          id: nodeId,
          kind: 'custom_state',
          category: 'extension',
          timeCategory: 'overhead',
          originTag: '底层',
          actionBadge: '状态',
          sourceLabel: `扩展状态 · ${cust.customType}`,
          title,
          status: 'info',
          timestamp: entryTs,
          entryId: cust.id,
          compactionRegion: region,
          isLowLevelCustom: true,
          label,
          repeatCount: 1,
        });
      } else {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: 'custom_state',
          orderIndex: ++globalOrderIndex,
          title,
          badge: '底层状态',
          tone: 'zinc',
          timestamp: entryTs,
          entryId: cust.id,
          isLowLevelCustom: true,
          compactionRegion: region,
          label,
          branchFork,
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.7 context_edit 上下文裁剪/替换条目 --------------------
    if (entry.type === 'context_edit') {
      const cedit = entry as PiContextEditEntry;
      const nodeId = `ctx-edit-${cedit.id}`;
      const isOmit = cedit.replacement === null;
      const title = isOmit
        ? `已从后续上下文剔除条目 ${cedit.targetId}`
        : `已替换条目 ${cedit.targetId} 的上下文内容`;
      const mark = contextEditsByTargetId.get(cedit.targetId);

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title,
        subtitle: mark?.replacementPreview,
        badge: isOmit ? '上下文剔除' : '上下文替换',
        category: 'system',
        status: 'info',
        timestamp: entryTs,
        entryId: cedit.id,
        compactionRegion: region,
        label,
        branchFork,
        plainDetail: {
          kind: 'event',
          eventType: 'context_edit',
          triggerReason: '通过追加型 context_edit 对早期某条上下文消息进行了裁剪或内容改写。',
          contextImpact: isOmit
            ? `目标条目 ${cedit.targetId} 仍完整保存在原始历史中，但从此刻起不再发送给大模型。`
            : `目标条目 ${cedit.targetId} 的原始记录保持不变，后续请求将改为发送替换后的内容。`,
          tokenImpact: isOmit ? '可减少后续请求的输入 Token 占用。' : '按替换后内容长度影响后续输入 Token。',
          targetEntryId: cedit.targetId,
          contentText: mark?.replacementPreview,
          metaPairs: [
            { label: '目标条目 ID', value: cedit.targetId },
            { label: '编辑方式', value: isOmit ? '剔除 (replacement: null)' : '内容替换' },
          ],
        },
        rawJsonPayload: { entry: cedit },
      };

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.8 label（已映射为目标节点右上角书签） --------------------
    if (entry.type === 'label') {
      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.9 session_info 会话重命名 --------------------
    if (entry.type === 'session_info') {
      const si = entry as PiSessionInfoEntry;
      const nodeId = `session-info-${si.id}`;
      const title = si.name ? `会话重命名为「${si.name}」` : '清除了会话自定义标题';
      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'state_event',
        title,
        badge: '会话命名',
        category: 'system',
        status: 'info',
        timestamp: entryTs,
        entryId: si.id,
        compactionRegion: region,
        label,
        plainDetail: {
          kind: 'event',
          eventType: 'session_info',
          triggerReason: '用户通过 /name 或客户端界面修改了会话显示标题。',
          contextImpact: '仅改变会话列表展示名称，不影响 AI 记忆与对话上下文。',
          tokenImpact: '零 Token 开销。',
          afterValue: si.name || '（已清空）',
          metaPairs: [{ label: '最新名称', value: si.name || '（未命名）' }],
        },
        rawJsonPayload: { entry: si },
      };

      if (hasSeenFirstUserTurn) {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: 'session_info',
          orderIndex: ++globalOrderIndex,
          title,
          badge: '重命名',
          tone: 'zinc',
          timestamp: entryTs,
          entryId: si.id,
          compactionRegion: region,
          label,
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }
      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // -------------------- 8.10 message 对话消息（核心主干） --------------------
    if (entry.type !== 'message') continue;
    const msgEntry = entry as PiSessionMessageEntry;
    const msg = msgEntry.message;
    const msgTs = typeof msg.timestamp === 'number' ? msg.timestamp : entryTs;

    // 8.10a SystemMessage：按序重放并记录中途热变更
    if (msg.role === 'system') {
      const patch = applySystemMessageReplay(msg, msgEntry.id, msgEntry, msgTs, region, false);
      if (patch && !patch.isInitial) {
        if (currentTurn) {
          currentTurn.items.push({
            id: patch.id,
            kind: 'system_patch',
            category: 'system',
            timeCategory: 'overhead',
            originTag: '环境',
            actionBadge: '热更新',
            sourceLabel: 'Pi 内核 · System Replay',
            title: patch.summary,
            status: 'info',
            timestamp: msgTs,
            entryId: msgEntry.id,
            compactionRegion: region,
            label,
            branchFork,
            repeatCount: 1,
          });
        } else {
          const banner: TraceMilestoneBanner = {
            id: patch.id,
            kind: 'system_patch',
            orderIndex: ++globalOrderIndex,
            title: patch.summary,
            badge: '环境热更新',
            tone: 'blue',
            timestamp: msgTs,
            entryId: msgEntry.id,
            compactionRegion: region,
            label,
            branchFork,
          };
          allMilestones.push(banner);
          pushToRegionStream(region, { kind: 'milestone', milestone: banner });
        }
      }
      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // 8.10b ToolResultMessage：已通过 toolResultByCallId 与对应 ToolCall 配对合并，不重复渲染孤立行
    if (msg.role === 'toolResult') {
      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // 8.10c UserMessage：开启新一轮 TraceTurnCard
    if (msg.role === 'user') {
      finalizeCurrentTurn();
      hasSeenFirstUserTurn = true;
      turnCounter += 1;

      const cleanText = extractUserMessageText(msg);
      const images = extractImageDescriptors(msg);
      const attachedFiles = extractAttachedWorkspaceFiles(msg);
      const firstLine = cleanText.split(/\r?\n/).find((l) => l.trim())?.trim() || cleanText;
      const preview =
        firstLine.length > 96
          ? `${firstLine.slice(0, 96)}…`
          : firstLine || (images.length > 0 ? `[发送了 ${images.length} 张图片]` : '（空提问）');

      const explicitSkillMatch = cleanText.match(/^\/skill:([a-zA-Z0-9_-]+)/);
      const explicitSkillName = explicitSkillMatch?.[1];
      if (explicitSkillName) {
        skillHits.set(
          explicitSkillName.toLowerCase(),
          (skillHits.get(explicitSkillName.toLowerCase()) || 0) + 1
        );
      }

      const turnId = `turn-${turnCounter}`;
      const userNodeId = `user-${msgEntry.id}`;
      const jumpAnchor = makeJumpAnchor(msgEntry.id, region);

      const attachments: TraceTurnCard['userAttachments'] = [
        ...images.map((img, idx) => ({
          kind: 'image' as const,
          label: `图片 ${idx + 1} (${img.mimeType.replace('image/', '')})`,
          approxBytes: img.approxBytes,
        })),
        ...attachedFiles.map((f) => ({
          kind: 'file' as const,
          label: f.basename,
          filePath: f.path,
        })),
      ];

      nodeMap[userNodeId] = {
        id: userNodeId,
        kind: 'user',
        title: `第 ${turnCounter} 轮提问`,
        subtitle: preview,
        badge: '你问',
        category: explicitSkillName ? 'skill' : 'system',
        status: 'done',
        timestamp: msgTs,
        entryId: msgEntry.id,
        turnId,
        turnNo: turnCounter,
        compactionRegion: region,
        label,
        contextEdit,
        branchFork,
        plainDetail: {
          kind: 'user',
          text: cleanText,
          images,
          attachedFiles,
          explicitSkillName,
        },
        rawJsonPayload: { entry: msgEntry },
        jumpAnchor,
      };

      const turn: TraceTurnCard = {
        id: turnId,
        turnNo: turnCounter,
        userNodeId,
        userEntryId: msgEntry.id,
        userPreview: preview,
        userFullText: cleanText,
        userAttachments: attachments,
        timestamp: msgTs,
        endTimestamp: msgTs,
        durationMs: 0,
        isDurationEstimated: false,
        modelLabel: currentModelId,
        thinkingLevel: currentThinkingLevel,
        status: 'done',
        compactionRegion: region,
        compactedIntoEntryId:
          region === 'archived_before_compaction' && lastCompactionEntry
            ? lastCompactionEntry.id
            : undefined,
        label,
        contextEdit,
        branchFork,
        items: [],
        collapsedItems: [],
        counts: { thinking: 0, tools: 0, errors: 0, retries: 0 },
        tokens: {
          input: 0,
          output: 0,
          reasoning: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          costUsd: 0,
        },
        jumpAnchor,
      };

      // 若用户显式使用 /skill:<name>，在本轮开头补一条清晰技能触发节点
      if (explicitSkillName) {
        const skillNodeId = `skill-cmd-${msgEntry.id}`;
        nodeMap[skillNodeId] = {
          id: skillNodeId,
          kind: 'state_event',
          title: `显式加载技能 /skill:${explicitSkillName}`,
          badge: 'Skill',
          category: 'skill',
          status: 'done',
          timestamp: msgTs,
          entryId: msgEntry.id,
          turnId,
          turnNo: turnCounter,
          compactionRegion: region,
          plainDetail: {
            kind: 'event',
            eventType: 'explicit_skill',
            triggerReason: `用户在提问中主动输入了 /skill:${explicitSkillName} 指令。`,
            contextImpact: 'Pi 已将该技能的完整指导规范加载到本轮上下文中。',
            tokenImpact: '技能指引文本会作为输入 Token 计入本轮模型调用。',
            metaPairs: [{ label: '技能名称', value: explicitSkillName }],
          },
          rawJsonPayload: { entry: msgEntry },
          jumpAnchor,
        };
        turn.items.push({
          id: skillNodeId,
          kind: 'tool',
          category: 'skill',
          timeCategory: 'core_tool',
          originTag: 'Skill',
          actionBadge: '显式 Skill',
          sourceLabel: `Skill · ${explicitSkillName}`,
          title: `加载技能 /skill:${explicitSkillName}`,
          status: 'done',
          timestamp: msgTs,
          entryId: msgEntry.id,
          messageIndex: jumpAnchor.messageIndex,
          compactionRegion: region,
          repeatCount: 1,
        });
      }

      currentTurn = turn;
      lastTurnAnchorTs = msgTs;
      allTurns.push(turn);
      pushToRegionStream(region, { kind: 'turn', turn });

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // 8.10d BashExecutionMessage：用户或 RPC 直接执行的终端命令
    if (msg.role === 'bashExecution') {
      const cmd = (msg.command || '').trim();
      const output = msg.output || '';
      const isErr = typeof msg.exitCode === 'number' && msg.exitCode !== 0;
      if (isErr) {
        totalErrorCount += 1;
        if (currentTurn) currentTurn.counts.errors += 1;
      }
      totalToolCallCount += 1;
      if (currentTurn) currentTurn.counts.tools += 1;

      const nodeId = `bash-exec-${msgEntry.id}`;
      const title = cmd ? `$ ${cmd.slice(0, 64)}` : '直接执行终端命令';
      const exitDesc = typeof msg.exitCode === 'number' ? `exit ${msg.exitCode}` : undefined;
      const jumpAnchor = makeJumpAnchor(msgEntry.id, region);

      nodeMap[nodeId] = {
        id: nodeId,
        kind: 'bash_execution',
        title,
        subtitle: msg.excludeFromContext
          ? `${exitDesc ? `${exitDesc} · ` : ''}仅本地记录·未发给 AI`
          : exitDesc,
        badge: '直接命令',
        category: 'pi_core',
        status: isErr ? 'error' : 'done',
        timestamp: msgTs,
        entryId: msgEntry.id,
        turnId: currentTurn?.id,
        turnNo: currentTurn?.turnNo,
        compactionRegion: region,
        label,
        contextEdit,
        branchFork,
        plainDetail: {
          kind: 'tool',
          toolName: 'bashExecution',
          category: 'pi_core',
          sourceLabel: 'Pi 直接终端命令 (bashExecution)',
          actionSummary: title,
          status: isErr ? 'error' : 'done',
          resultBytes: output.length,
          resultLineCount: countLines(output),
          args: { command: cmd },
          argEntries: [{ key: 'command', valuePreview: cmd, isLong: cmd.length > 240 }],
          bashCommand: cmd,
          exitCode: msg.exitCode,
          cancelled: msg.cancelled,
          truncated: msg.truncated,
          fullOutputPath: msg.fullOutputPath,
          excludeFromContext: msg.excludeFromContext,
          resultText: output,
          resultPreviewText:
            output.length > MAX_RESULT_PREVIEW_CHARS
              ? `${output.slice(0, MAX_RESULT_PREVIEW_CHARS)}\n…（共 ${output.length} 字符）`
              : output,
          isResultLarge: output.length > MAX_RESULT_PREVIEW_CHARS,
          isError: isErr,
          errorMessage: isErr ? `退出码 ${msg.exitCode}` : undefined,
          inlineImages: [],
        },
        rawJsonPayload: { entry: msgEntry },
        jumpAnchor,
      };

      if (currentTurn) {
        currentTurn.items.push({
          id: nodeId,
          kind: 'bash_execution',
          category: 'pi_core',
          timeCategory: 'core_tool',
          originTag: '终端',
          actionBadge: '直接命令',
          sourceLabel: 'Pi · bashExecution',
          title,
          subtitle: exitDesc,
          status: isErr ? 'error' : 'done',
          timestamp: msgTs,
          entryId: msgEntry.id,
          messageIndex: jumpAnchor.messageIndex,
          compactionRegion: region,
          label,
          contextEdit,
          excludeFromContext: msg.excludeFromContext,
          repeatCount: 1,
        });
      } else {
        const banner: TraceMilestoneBanner = {
          id: nodeId,
          kind: 'bash_execution',
          orderIndex: ++globalOrderIndex,
          title: `直接执行命令 ${title}${exitDesc ? ` · ${exitDesc}` : ''}`,
          subtitle: msg.excludeFromContext ? '仅本地记录·未发给 AI' : undefined,
          badge: '终端命令',
          tone: isErr ? 'rose' : 'zinc',
          timestamp: msgTs,
          entryId: msgEntry.id,
          compactionRegion: region,
          label,
          branchFork,
          jumpAnchor,
        };
        allMilestones.push(banner);
        pushToRegionStream(region, { kind: 'milestone', milestone: banner });
      }

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
      continue;
    }

    // 8.10e AssistantMessage：拆解为【AI 想】→【AI 做（ToolCall+ToolResult 配对）】→【AI 答】
    if (msg.role === 'assistant') {
      // 如果会话一开始没有 user 消息（如极特殊裁剪/恢复场景），兜底开一张隐式轮次卡
      if (!currentTurn) {
        turnCounter += 1;
        const turnId = `turn-${turnCounter}`;
        const fallbackTurn: TraceTurnCard = {
          id: turnId,
          turnNo: turnCounter,
          userPreview: '（继续上一轮或无用户前置提问）',
          userFullText: '',
          userAttachments: [],
          timestamp: msgTs,
          endTimestamp: msgTs,
          durationMs: 0,
          isDurationEstimated: false,
          modelLabel: msg.model || currentModelId,
          thinkingLevel: msg.thinkingLevel || currentThinkingLevel,
          status: 'done',
          compactionRegion: region,
          compactedIntoEntryId:
            region === 'archived_before_compaction' && lastCompactionEntry
              ? lastCompactionEntry.id
              : undefined,
          items: [],
          collapsedItems: [],
          counts: { thinking: 0, tools: 0, errors: 0, retries: 0 },
          tokens: {
            input: 0,
            output: 0,
            reasoning: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            costUsd: 0,
          },
          jumpAnchor: makeJumpAnchor(msgEntry.id, region),
        };
        currentTurn = fallbackTurn;
        lastTurnAnchorTs = msgTs;
        allTurns.push(fallbackTurn);
        pushToRegionStream(region, { kind: 'turn', turn: fallbackTurn });
      }

      const turn = currentTurn;
      if (msg.model) {
        turn.modelLabel = msg.model;
        currentModelId = msg.model;
      }
      if (msg.provider) currentProvider = msg.provider;
      if (msg.thinkingLevel) {
        turn.thinkingLevel = msg.thinkingLevel;
        currentThinkingLevel = msg.thinkingLevel;
      }

      // 累加整场与本轮 Token 账本（严守 reasoning 不重复累加）
      if (msg.usage) {
        const added = accumulateUsage(tokenLedger, msg.usage);
        tokenBreakdown.assistantTokens += added;
        turn.tokens.input += msg.usage.input || 0;
        turn.tokens.output += msg.usage.output || 0;
        turn.tokens.reasoning += msg.usage.reasoning || 0;
        turn.tokens.cacheRead += msg.usage.cacheRead || 0;
        turn.tokens.cacheWrite += msg.usage.cacheWrite || 0;
        turn.tokens.totalTokens += added;
        turn.tokens.costUsd += msg.usage.cost?.total || 0;
      }

      // 匹配实时遥测 + 双轨诚实计时
      const matchedLive = matchAssistantTelemetry(msg, liveTelemetry);
      let assistantTotalMs: number | undefined;
      let isAssistantDurEstimated = false;

      if (matchedLive && typeof matchedLive.generationDurationMs === 'number') {
        assistantTotalMs = matchedLive.generationDurationMs;
        isAssistantDurEstimated = false;
      } else if (typeof msg.durationMs === 'number' && msg.durationMs >= 0) {
        assistantTotalMs = Math.round(msg.durationMs);
        isAssistantDurEstimated = false;
      } else if (
        typeof entryTs === 'number' &&
        typeof msg.timestamp === 'number' &&
        entryTs > msg.timestamp &&
        entryTs - msg.timestamp < MAX_ESTIMATED_SINGLE_STEP_MS
      ) {
        // Pi v1.9.1 中 msg.timestamp 为请求发起时间，entry.timestamp 为落盘完成时间
        assistantTotalMs = Math.round(entryTs - msg.timestamp);
        isAssistantDurEstimated = true;
      } else if (
        typeof msgTs === 'number' &&
        typeof lastTurnAnchorTs === 'number' &&
        msgTs > lastTurnAnchorTs &&
        msgTs - lastTurnAnchorTs < MAX_ESTIMATED_SINGLE_STEP_MS
      ) {
        assistantTotalMs = Math.round(msgTs - lastTurnAnchorTs);
        isAssistantDurEstimated = true;
      }

      // 记录实时 TTFT 与 tok/s（历史重载无实时缓存时不伪造 TTFT！）
      const ttftMs = matchedLive?.ttftMs ?? null;
      if (ttftMs !== null) latestTtftMs = ttftMs;

      let tps: number | null = matchedLive?.tokensPerSecond ?? null;
      if (tps === null && msg.usage?.output && assistantTotalMs && assistantTotalMs > 0) {
        tps = Math.max(1, Math.round(msg.usage.output / Math.max(assistantTotalMs / 1000, 0.15)));
      }
      if (tps !== null) latestTps = tps;

      // 拆解内容块：思考块、工具调用块、回复正文块
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const thinkingBlocks: PiThinkingContent[] = [];
      const toolCallBlocks: PiToolCallContent[] = [];
      const textParts: string[] = [];

      for (const blk of blocks) {
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type === 'thinking') {
          const tb = blk as PiThinkingContent;
          if (tb.thinking?.trim() || tb.redacted || tb.thinkingSignature) {
            thinkingBlocks.push(tb);
          }
        } else if (blk.type === 'toolCall') {
          toolCallBlocks.push(blk as PiToolCallContent);
        } else if (blk.type === 'text' && (blk as { text?: string }).text) {
          textParts.push((blk as { text: string }).text);
        }
      }

      // 将助手总耗时科学拆分为「思考耗时」与「生成耗时」，避免重复计算
      let thinkingDurMs: number | undefined;
      let isThinkingDurEstimated = isAssistantDurEstimated;
      let generationDurMs = assistantTotalMs;

      if (thinkingBlocks.length > 0) {
        if (matchedLive && matchedLive.thinkingDurationMs > 0) {
          thinkingDurMs = matchedLive.thinkingDurationMs;
          isThinkingDurEstimated = false;
          if (assistantTotalMs !== undefined) {
            generationDurMs = Math.max(0, assistantTotalMs - thinkingDurMs);
          }
        } else if (
          assistantTotalMs !== undefined &&
          msg.usage?.reasoning &&
          msg.usage.output > 0
        ) {
          // 历史记录无分阶段秒表但有原生 usage.reasoning 占比时，按比例诚实推算并标 ~
          const ratio = Math.min(0.95, Math.max(0.05, msg.usage.reasoning / msg.usage.output));
          thinkingDurMs = Math.round(assistantTotalMs * ratio);
          generationDurMs = Math.max(0, assistantTotalMs - thinkingDurMs);
          isThinkingDurEstimated = true;
        }
      }

      const assistantJumpAnchor = makeJumpAnchor(msgEntry.id, region);
      const assistantEndTs =
        typeof entryTs === 'number'
          ? entryTs
          : typeof msgTs === 'number' && assistantTotalMs
            ? msgTs + assistantTotalMs
            : msgTs;

      // ---------- A. 【AI 想】Thinking 节点 ----------
      if (thinkingBlocks.length > 0) {
        totalThinkingCount += 1;
        turn.counts.thinking += 1;

        const mergedThinking = thinkingBlocks
          .map((tb) => tb.thinking || '')
          .filter(Boolean)
          .join('\n\n');
        const isRedacted = thinkingBlocks.some((tb) => Boolean(tb.redacted));
        const hasEncryptedSignature = thinkingBlocks.some((tb) => Boolean(tb.thinkingSignature));
        const intent =
          extractBriefThinkingIntent(mergedThinking) ||
          (isRedacted || hasEncryptedSignature ? '深度思考推理（厂商加密/折叠块）' : '推理分析中');

        const thinkNodeId = `think-${msgEntry.id}`;
        nodeMap[thinkNodeId] = {
          id: thinkNodeId,
          kind: 'thinking',
          title: intent,
          subtitle:
            mergedThinking.length > 0
              ? `${mergedThinking.length} 字`
              : hasEncryptedSignature
                ? '安全折叠思考块'
                : undefined,
          badge: 'AI 想',
          category: 'system',
          status: 'done',
          timestamp: msgTs,
          durationMs: thinkingDurMs,
          isDurationEstimated: isThinkingDurEstimated,
          entryId: msgEntry.id,
          turnId: turn.id,
          turnNo: turn.turnNo,
          compactionRegion: region,
          plainDetail: {
            kind: 'thinking',
            intent,
            thinkingText: mergedThinking,
            redacted: isRedacted,
            hasEncryptedSignature,
            charCount: mergedThinking.length,
            durationMs: thinkingDurMs,
            isDurationEstimated: isThinkingDurEstimated,
          },
          rawJsonPayload: {
            thinkingBlocks,
            assistantMeta: {
              entryId: msgEntry.id,
              model: msg.model,
              thinkingLevel: msg.thinkingLevel,
              reasoningTokens: msg.usage?.reasoning,
            },
            liveTelemetry: matchedLive,
          },
          jumpAnchor: assistantJumpAnchor,
        };

        turn.items.push({
          id: thinkNodeId,
          kind: 'thinking',
          category: 'system',
          timeCategory: 'thinking',
          originTag: 'AI 想',
          actionBadge: '思考',
          sourceLabel: `${msg.model || currentModelId || '模型'} · 思考推理`,
          title: intent,
          subtitle:
            mergedThinking.length > 0
              ? `${mergedThinking.length} 字`
              : hasEncryptedSignature
                ? '加密思考块'
                : undefined,
          status: 'done',
          timestamp: msgTs,
          durationMs: thinkingDurMs,
          isDurationEstimated: isThinkingDurEstimated,
          entryId: msgEntry.id,
          messageIndex: assistantJumpAnchor.messageIndex,
          compactionRegion: region,
          thinkingMeta: {
            charCount: mergedThinking.length,
            redacted: isRedacted,
            hasEncryptedSignature,
            intent,
          },
          repeatCount: 1,
        });

        if (thinkingDurMs && thinkingDurMs > 0) {
          rawTimeSegments.push({
            id: `seg-${thinkNodeId}`,
            nodeId: thinkNodeId,
            turnNo: turn.turnNo,
            category: 'thinking',
            label: `第 ${turn.turnNo} 轮 · 思考：${intent}`,
            durationMs: thinkingDurMs,
            isEstimated: isThinkingDurEstimated,
            percent: 0,
            status: 'done',
          });
        }
      }

      // ---------- B. 【AI 做】ToolCall + ToolResult 配对合并 ----------
      let prevToolEndAnchorTs = assistantEndTs;

      for (let tIdx = 0; tIdx < toolCallBlocks.length; tIdx++) {
        const tc = toolCallBlocks[tIdx];
        const tcArgs = tc.arguments || {};
        const tcName = tc.name || 'unknown';
        const tcId = tc.id || `tc-${msgEntry.id}-${tIdx}`;
        const traceArgs = getTraceToolArgs(tcName, tcArgs);

        // 计划拆解类工具仍纳入全量节点，但保持清晰语义
        const isPlanTool = PLAN_TOOLS.has(tcName);

        const pairedResult = toolResultByCallId.get(tcId);
        const liveTool: LiveToolTelemetry | undefined = liveTelemetry?.toolsByCallId[tcId];
        const resultMsg = pairedResult?.msg;
        const resultEntry = pairedResult?.entry;

        const isError = Boolean(resultMsg?.isError ?? liveTool?.isError);
        const status: 'running' | 'done' | 'error' = isError
          ? 'error'
          : resultMsg
            ? 'done'
            : liveTool
              ? liveTool.status
              : 'done';

        if (!isPlanTool) {
          totalToolCallCount += 1;
          turn.counts.tools += 1;
          toolHitsByName.set(tcName, (toolHitsByName.get(tcName) || 0) + 1);
        }
        if (isError) {
          totalErrorCount += 1;
          turn.counts.errors += 1;
        }

        const recordMcpHit = (serverKey: string) => {
          const lower = serverKey.toLowerCase();
          mcpHits.set(lower, (mcpHits.get(lower) || 0) + 1);
          const canon = normalizeMcpServerKey(lower);
          if (canon) {
            mcpHitsByCanon.set(canon, (mcpHitsByCanon.get(canon) || 0) + 1);
          }
        };

        const classified = classifyToolAction(
          tcName,
          tcArgs,
          envSnapshot,
          currentPersistedSkills
        );
        if (classified.mcpServerHit) {
          recordMcpHit(classified.mcpServerHit);
        }
        if (classified.skillHit) {
          skillHits.set(classified.skillHit, (skillHits.get(classified.skillHit) || 0) + 1);
        }
        if (classified.skillHitPath) {
          skillPathHits.set(
            classified.skillHitPath,
            (skillPathHits.get(classified.skillHitPath) || 0) + 1
          );
        }
        if (classified.ruleHitPath) {
          const normRule = normalizeWinPath(classified.ruleHitPath);
          ruleHits.set(normRule, (ruleHits.get(normRule) || 0) + 1);
          const baseKey = getBaseName(classified.ruleHitPath).toLowerCase();
          ruleHits.set(baseKey, (ruleHits.get(baseKey) || 0) + 1);
        }
        if (classified.filePath && classified.fileAction) {
          recordFileAccess(classified.filePath, classified.fileAction, false);
        }

        // codemode 静态代码与 nestedCalls 交叉点亮已挂载 MCP（绝不误点亮未挂载的磁盘静态服务）
        if (tcName === 'codemode' && typeof tcArgs.code === 'string') {
          const code = tcArgs.code;
          const hitCanonInThisCall = new Set<string>();
          const nsCallRegex = /\bmcp__([a-zA-Z0-9_-]+?)__/g;
          let nsMatch: RegExpExecArray | null;
          while ((nsMatch = nsCallRegex.exec(code)) !== null) {
            const srv = nsMatch[1];
            const canon = normalizeMcpServerKey(srv);
            if (srv && canon && !hitCanonInThisCall.has(canon)) {
              hitCanonInThisCall.add(canon);
              recordMcpHit(srv);
            }
          }
          const candidateServers = hasPersistedSystemMessage
            ? currentPersistedMcps.map((m) => m.name)
            : (envSnapshot?.mcpServers || []).filter((s) => s.enabled).map((s) => s.name);
          for (const srvName of candidateServers) {
            const canon = normalizeMcpServerKey(srvName);
            if (hitCanonInThisCall.has(canon)) continue;
            if (
              code.includes(`mcp__${srvName}`) ||
              code.includes(`"${srvName}"`) ||
              code.includes(`'${srvName}'`)
            ) {
              hitCanonInThisCall.add(canon);
              recordMcpHit(srvName);
            }
          }
        }

        // 处理 nestedCalls 与嵌套工具用量（同步归集嵌套 Skill / 规则 / MCP 调用计数）
        let decoratedNested:
          | { calls: TraceNestedCallItem[]; complete: boolean; nestedUsage?: PiUsage }
          | undefined;
        if (resultMsg?.nestedCalls && Array.isArray(resultMsg.nestedCalls.calls)) {
          const nestedList = decorateNestedCalls(
            resultMsg.nestedCalls.calls,
            envSnapshot,
            currentPersistedSkills
          );
          for (const rawNc of resultMsg.nestedCalls.calls) {
            const nestedCls = classifyToolAction(
              rawNc.name,
              rawNc.arguments || {},
              envSnapshot,
              currentPersistedSkills
            );
            if (nestedCls.mcpServerHit) {
              recordMcpHit(nestedCls.mcpServerHit);
            }
            if (nestedCls.skillHit) {
              skillHits.set(nestedCls.skillHit, (skillHits.get(nestedCls.skillHit) || 0) + 1);
            }
            if (nestedCls.skillHitPath) {
              skillPathHits.set(
                nestedCls.skillHitPath,
                (skillPathHits.get(nestedCls.skillHitPath) || 0) + 1
              );
            }
            if (nestedCls.ruleHitPath) {
              const normRule = normalizeWinPath(nestedCls.ruleHitPath);
              ruleHits.set(normRule, (ruleHits.get(normRule) || 0) + 1);
              const baseKey = getBaseName(nestedCls.ruleHitPath).toLowerCase();
              ruleHits.set(baseKey, (ruleHits.get(baseKey) || 0) + 1);
            }
            if (nestedCls.filePath && nestedCls.fileAction) {
              recordFileAccess(nestedCls.filePath, nestedCls.fileAction, false);
            }
          }
          decoratedNested = {
            calls: nestedList,
            complete: Boolean(resultMsg.nestedCalls.complete),
            nestedUsage: resultMsg.usage,
          };
        }

        // 嵌套工具模型消耗并入全口径总账（严守 reasoning 不二次累加）
        if (resultMsg?.usage) {
          const nestedAdded = accumulateUsage(tokenLedger, resultMsg.usage);
          tokenBreakdown.nestedToolTokens += nestedAdded;
          turn.tokens.input += resultMsg.usage.input || 0;
          turn.tokens.output += resultMsg.usage.output || 0;
          turn.tokens.reasoning += resultMsg.usage.reasoning || 0;
          turn.tokens.cacheRead += resultMsg.usage.cacheRead || 0;
          turn.tokens.cacheWrite += resultMsg.usage.cacheWrite || 0;
          turn.tokens.totalTokens += nestedAdded;
          turn.tokens.costUsd += resultMsg.usage.cost?.total || 0;
        }

        // 双轨诚实计算工具耗时
        const resultTs =
          (typeof resultMsg?.timestamp === 'number' ? resultMsg.timestamp : undefined) ??
          parseIsoTimestamp(resultEntry?.timestamp);
        let toolDurMs: number | undefined;
        let isToolDurEstimated = false;
        const detailsDurationRaw =
          resultMsg?.details && typeof resultMsg.details === 'object'
            ? (resultMsg.details as { durationMs?: unknown }).durationMs
            : undefined;
        const detailsDurationMs =
          typeof detailsDurationRaw === 'number' &&
          Number.isFinite(detailsDurationRaw) &&
          detailsDurationRaw >= 0
            ? detailsDurationRaw
            : undefined;

        if (liveTool && typeof liveTool.durationMs === 'number') {
          toolDurMs = liveTool.durationMs;
          isToolDurEstimated = false;
        } else if (
          decoratedNested &&
          decoratedNested.calls.length > 0 &&
          decoratedNested.calls.every((c) => typeof c.durationMs === 'number')
        ) {
          toolDurMs = decoratedNested.calls.reduce((acc, c) => acc + (c.durationMs || 0), 0);
          isToolDurEstimated = true;
        } else if (
          typeof resultTs === 'number' &&
          typeof prevToolEndAnchorTs === 'number' &&
          resultTs >= prevToolEndAnchorTs &&
          resultTs - prevToolEndAnchorTs < MAX_ESTIMATED_SINGLE_STEP_MS
        ) {
          toolDurMs = Math.round(resultTs - prevToolEndAnchorTs);
          isToolDurEstimated = true;
        }
        if (
          detailsDurationMs !== undefined &&
          (tcName === 'agy_tool' || toolDurMs === undefined || isToolDurEstimated)
        ) {
          toolDurMs = detailsDurationMs;
          isToolDurEstimated = false;
        }
        if (typeof resultTs === 'number') {
          prevToolEndAnchorTs = resultTs;
          turn.endTimestamp = Math.max(turn.endTimestamp || 0, resultTs);
        }

        // edit 专属 Diff 统计 / write 写入预览 / bash 命令（与实时流式叠加共享同一提取器）
        const {
          editPairs,
          diffStat,
          writePreview,
          bashCommand: toolBashCommand,
        } = buildTraceToolExtras(tcName, tcArgs);

        const resultText = extractResultText(resultMsg) || liveTool?.partialOutput || '';
        const inlineImages = extractImageDescriptors(resultMsg);
        const errorSnippet = isError
          ? resultText.trim().split(/\r?\n/)[0]?.slice(0, 140) || '工具执行返回错误'
          : undefined;

        const toolNodeId = `tool-${tcId}`;
        const toolLabel =
          (resultEntry ? labelsByTargetId.get(resultEntry.id) : undefined) ??
          (tIdx === 0 && !textParts.join('').trim() ? label : undefined);
        const toolContextEdit =
          (resultEntry ? contextEditsByTargetId.get(resultEntry.id) : undefined) ??
          (tIdx === 0 && !textParts.join('').trim() ? contextEdit : undefined);
        const toolBranchFork =
          (resultEntry ? branchForkById.get(resultEntry.id) : undefined) ??
          (tIdx === 0 && !textParts.join('').trim() ? branchFork : undefined);
        const toolJumpAnchor = makeJumpAnchor(resultEntry?.id || msgEntry.id, region, tcId);

        nodeMap[toolNodeId] = {
          id: toolNodeId,
          kind: 'tool',
          title: classified.title,
          subtitle: classified.subtitle,
          badge: classified.actionBadge,
          category: classified.category,
          status,
          timestamp: resultTs ?? msgTs,
          durationMs: toolDurMs,
          isDurationEstimated: isToolDurEstimated,
          entryId: resultEntry?.id || msgEntry.id,
          turnId: turn.id,
          turnNo: turn.turnNo,
          compactionRegion: region,
          label: toolLabel,
          contextEdit: toolContextEdit,
          branchFork: toolBranchFork,
          filePath: classified.filePath,
          plainDetail: {
            kind: 'tool',
            toolName: tcName,
            toolCallId: tcId,
            category: classified.category,
            sourceLabel: classified.sourceLabel,
            actionSummary: classified.title,
            status,
            durationMs: toolDurMs,
            isDurationEstimated: isToolDurEstimated,
            resultBytes: resultText.length,
            resultLineCount: countLines(resultText),
            args: traceArgs,
            argEntries: buildArgEntries(traceArgs),
            filePath: classified.filePath,
            editPairs,
            writePreview,
            bashCommand: toolBashCommand,
            resultText,
            resultPreviewText:
              resultText.length > MAX_RESULT_PREVIEW_CHARS
                ? `${resultText.slice(0, MAX_RESULT_PREVIEW_CHARS)}\n…（完整返回共 ${resultText.length} 字符）`
                : resultText,
            isResultLarge: resultText.length > MAX_RESULT_PREVIEW_CHARS,
            isError,
            errorMessage: errorSnippet,
            inlineImages,
            nestedCalls: decoratedNested
              ? { calls: decoratedNested.calls, complete: decoratedNested.complete }
              : undefined,
            nestedUsage: resultMsg?.usage,
            details: resultMsg?.details,
          },
          rawJsonPayload: {
            toolCallBlock: tc,
            assistantEntryMeta: {
              id: msgEntry.id,
              parentId: msgEntry.parentId,
              timestamp: msgEntry.timestamp,
              model: msg.model,
              provider: msg.provider,
            },
            toolResultEntry: resultEntry || null,
            liveTelemetry: liveTool || null,
          },
          jumpAnchor: toolJumpAnchor,
        };

        if (!isPlanTool) {
          turn.items.push({
            id: toolNodeId,
            kind: 'tool',
            category: classified.category,
            timeCategory: classified.timeCategory,
            originTag: classified.originTag,
            actionBadge: classified.actionBadge,
            sourceLabel: classified.sourceLabel,
            title: classified.title,
            subtitle: classified.subtitle,
            status,
            timestamp: resultTs ?? msgTs,
            durationMs: toolDurMs,
            isDurationEstimated: isToolDurEstimated,
            entryId: resultEntry?.id || msgEntry.id,
            toolCallId: tcId,
            messageIndex: toolJumpAnchor.messageIndex,
            compactionRegion: region,
            label: toolLabel,
            contextEdit: toolContextEdit,
            branchFork: toolBranchFork,
            diffStat,
            nestedCalls: decoratedNested,
            errorSnippet,
            repeatCount: 1,
            filePath: classified.filePath,
            hasInlineImages: inlineImages.length > 0,
          });

          if (toolDurMs && toolDurMs > 0) {
            rawTimeSegments.push({
              id: `seg-${toolNodeId}`,
              nodeId: toolNodeId,
              turnNo: turn.turnNo,
              category: isError ? 'overhead' : classified.timeCategory,
              label: `第 ${turn.turnNo} 轮 · ${classified.actionBadge} ${classified.title}`,
              durationMs: toolDurMs,
              isEstimated: isToolDurEstimated,
              percent: 0,
              status,
            });
          }
        }
      }

      // ---------- C. 【AI 答】Assistant 回复正文 / 错误 / 特殊停止状态 ----------
      const fullReplyText = textParts.join('\n').trim();
      const isApiError = msg.stopReason === 'error' || Boolean(msg.errorMessage);
      const isSpecialStop =
        msg.stopReason === 'length' ||
        msg.stopReason === 'aborted' ||
        msg.stopReason === 'deferred';

      if (isApiError) {
        totalErrorCount += 1;
        turn.counts.errors += 1;
      }

      // 只要有正文、或出错、或特殊停止原因、或没有工具调用，就生成清晰「AI 答」节点
      if (fullReplyText || isApiError || isSpecialStop || toolCallBlocks.length === 0) {
        const asstNodeId = `asst-${msgEntry.id}`;
        const stopReasonLabel = translateStopReason(msg.stopReason);
        const cleanOneLine = fullReplyText.replace(/\s+/g, ' ').trim();
        const replyPreview = isApiError
          ? msg.errorMessage?.slice(0, 100) || '模型接口返回异常'
          : cleanOneLine
            ? cleanOneLine.length > 140
              ? `${cleanOneLine.slice(0, 140)}…`
              : cleanOneLine
            : stopReasonLabel;

        const cacheHitRate =
          msg.usage && msg.usage.cacheRead > 0 && msg.usage.input + msg.usage.cacheRead > 0
            ? Math.round((msg.usage.cacheRead / (msg.usage.input + msg.usage.cacheRead)) * 100)
            : null;
        const reasoningPercentOfOutput =
          msg.usage && msg.usage.output > 0 && (msg.usage.reasoning || 0) > 0
            ? Math.min(100, Math.round(((msg.usage.reasoning || 0) / msg.usage.output) * 100))
            : null;

        const asstStatus: 'done' | 'error' | 'warning' = isApiError
          ? 'error'
          : isSpecialStop
            ? 'warning'
            : 'done';

        nodeMap[asstNodeId] = {
          id: asstNodeId,
          kind: 'assistant',
          title: isApiError ? '模型服务响应异常' : 'AI 回复',
          subtitle: msg.responseModel || msg.model || currentModelId,
          badge: isApiError ? '接口异常' : 'AI 答',
          category: 'system',
          status: asstStatus,
          timestamp: assistantEndTs,
          durationMs: generationDurMs,
          isDurationEstimated: isAssistantDurEstimated,
          entryId: msgEntry.id,
          turnId: turn.id,
          turnNo: turn.turnNo,
          compactionRegion: region,
          label,
          contextEdit,
          branchFork,
          plainDetail: {
            kind: 'assistant',
            text: fullReplyText,
            model: msg.model,
            responseModel: msg.responseModel,
            provider: msg.provider,
            api: msg.api,
            thinkingLevel: msg.thinkingLevel,
            providerThinkingLevel: msg.providerThinkingLevel,
            stopReason: msg.stopReason,
            stopReasonLabel,
            rawStopReason: msg.rawStopReason,
            errorMessage: msg.errorMessage,
            diagnostics: msg.diagnostics,
            usage: msg.usage,
            tokensPerSecond: tps,
            ttftMs,
            durationMs: assistantTotalMs,
            isDurationEstimated: isAssistantDurEstimated,
            cacheHitRate,
            reasoningPercentOfOutput,
          },
          rawJsonPayload: {
            entry: msgEntry,
            liveTelemetry: matchedLive || null,
          },
          jumpAnchor: assistantJumpAnchor,
        };

        turn.items.push({
          id: asstNodeId,
          kind: 'assistant',
          category: 'system',
          timeCategory: isApiError ? 'overhead' : 'generation',
          originTag: isApiError ? '模型' : 'AI 答',
          actionBadge: isApiError ? '报错' : isSpecialStop ? stopReasonLabel : '回复',
          sourceLabel: msg.responseModel || msg.model || currentModelId || '模型',
          title: replyPreview,
          subtitle: msg.responseModel && msg.responseModel !== msg.model ? `实际响应: ${msg.responseModel}` : undefined,
          status: asstStatus,
          timestamp: assistantEndTs,
          durationMs: generationDurMs,
          isDurationEstimated: isAssistantDurEstimated,
          entryId: msgEntry.id,
          messageIndex: assistantJumpAnchor.messageIndex,
          compactionRegion: region,
          label,
          contextEdit,
          branchFork,
          assistantMeta: {
            preview: replyPreview,
            stopReason: msg.stopReason,
            stopReasonLabel,
            model: msg.model,
            responseModel: msg.responseModel,
            tokensPerSecond: tps,
            ttftMs,
            totalTokens: msg.usage?.totalTokens,
            outputTokens: msg.usage?.output,
            reasoningTokens: msg.usage?.reasoning,
          },
          errorSnippet: isApiError ? msg.errorMessage?.slice(0, 140) : undefined,
          repeatCount: 1,
        });

        if (generationDurMs && generationDurMs > 0) {
          rawTimeSegments.push({
            id: `seg-${asstNodeId}`,
            nodeId: asstNodeId,
            turnNo: turn.turnNo,
            category: isApiError ? 'overhead' : 'generation',
            label: `第 ${turn.turnNo} 轮 · ${isApiError ? '模型接口异常' : 'AI 生成回复'}`,
            durationMs: generationDurMs,
            isEstimated: isAssistantDurEstimated,
            percent: 0,
            status: asstStatus,
          });
        }
      } else if (generationDurMs && generationDurMs > 0) {
        // 纯调度工具的助手响应：计入本轮额外决策耗时并同步写入彩色耗时条，确保单轮总耗时与耗时条总和 100% 相等
        currentTurnExtraPlanMs += generationDurMs;
        if (isAssistantDurEstimated) currentTurnExtraPlanEstimated = true;
        const firstToolNodeId = `tool-${toolCallBlocks[0].id || `tc-${msgEntry.id}-0`}`;
        rawTimeSegments.push({
          id: `seg-plan-${msgEntry.id}`,
          nodeId: firstToolNodeId,
          turnNo: turn.turnNo,
          category: 'generation',
          label: `第 ${turn.turnNo} 轮 · 模型决策调用工具`,
          durationMs: generationDurMs,
          isEstimated: isAssistantDurEstimated,
          percent: 0,
          status: 'done',
        });
      }

      if (typeof prevToolEndAnchorTs === 'number') {
        lastTurnAnchorTs = prevToolEndAnchorTs;
        turn.endTimestamp = Math.max(turn.endTimestamp || 0, prevToolEndAnchorTs);
      }

      const anchored = transientByAnchor.get(entry.id);
      if (anchored) flushTransientEvents(anchored, region);
    }
  }

  // 收尾挂载尚未按 entryId 匹配的瞬态异常事件（放到最后一轮或尾部）
  if (unanchoredTransients.length > 0) {
    flushTransientEvents(unanchoredTransients, 'active');
  }
  finalizeCurrentTurn();

  // ------------------------------------------------------------
  // 9. 汇总 Layer 0：开局装备底座（严格按动态真值优先级：System Replay > committedLoadout > envSnapshot）
  // ------------------------------------------------------------
  const envMcpByCanon = new Map<string, PiMcpServerItem>();
  if (envSnapshot?.mcpServers) {
    for (const srv of envSnapshot.mcpServers) {
      envMcpByCanon.set(normalizeMcpServerKey(srv.name), srv);
    }
  }

  const envSkillByPath = new Map<string, PiSkillItem>();
  const envSkillByDir = new Map<string, PiSkillItem>();
  const envSkillByName = new Map<string, PiSkillItem>();
  if (envSnapshot?.skills) {
    for (const sk of envSnapshot.skills) {
      const normFile = normalizeWinPath(sk.filePath);
      if (normFile) {
        envSkillByPath.set(normFile, sk);
        envSkillByDir.set(normFile.replace(/\/skill\.md$/, ''), sk);
      }
      envSkillByName.set(sk.name.toLowerCase(), sk);
    }
  }

  const envRuleByPath = new Map<string, PiContextRuleFile>();
  if (envSnapshot?.ruleFiles) {
    for (const rf of envSnapshot.ruleFiles) {
      const normRf = normalizeWinPath(rf.filePath);
      if (normRf) envRuleByPath.set(normRf, rf);
    }
  }

  const activeTools: TraceLoadoutToolItem[] = Array.from(replayedTools.values()).map(
    ({ decl, addedAtEntryId }) => {
      let group: TraceLoadoutToolItem['group'] = 'extension';
      let serverName: string | undefined;
      let exposure: PiMcpExposure | 'direct' = 'direct';

      if (decl.name.startsWith('mcp__')) {
        group = 'mcp';
        const rest = decl.name.slice('mcp__'.length);
        const sep = rest.indexOf('__');
        const rawServer = sep >= 0 ? rest.slice(0, sep) : rest;
        const matchedEnvSrv = envMcpByCanon.get(normalizeMcpServerKey(rawServer));
        serverName = matchedEnvSrv?.name || rawServer;
        exposure = matchedEnvSrv?.exposure || 'direct';
      } else if (PI_CORE_TOOLS.has(decl.name)) {
        group = 'builtin';
      }

      return {
        name: decl.name,
        group,
        serverName,
        exposure,
        description: decl.description,
        parameters: decl.parameters,
        addedAtEntryId,
        hitCount: toolHitsByName.get(decl.name) || 0,
      };
    }
  );

  const cwdFromSection = replayedSections.get('cwd')?.cleanContent;
  const effectiveCwdNorm = normalizeWinPath(cwdFromSection || envSnapshot?.cwd || '');
  const inferScopeFromPath = (targetPath: string): 'global' | 'project' => {
    const norm = normalizeWinPath(targetPath);
    if (effectiveCwdNorm && norm && (norm === effectiveCwdNorm || norm.startsWith(`${effectiveCwdNorm}/`))) {
      return 'project';
    }
    return 'global';
  };

  const projectContextSection = replayedSections.get('project_context')?.cleanContent || '';
  const skillsSection = replayedSections.get('skills')?.cleanContent || '';
  const mcpServersSection = replayedSections.get('mcp_servers')?.cleanContent || '';
  const codemodeSection = replayedSections.get('codemode')?.cleanContent || '';

  const capabilities: TraceCapabilityCheckItem[] = [];
  const seenMcpCanonKeys = new Set<string>();
  const seenSkillKeys = new Set<string>();

  const loadoutRuleFiles: TraceLoadoutLayer['ruleFiles'] = [];
  const loadoutMcpServers: TraceLoadoutLayer['mcpServers'] = [];
  const loadoutSkills: TraceLoadoutLayer['skills'] = [];

  if (hasPersistedSystemMessage) {
    // ========== A. 权威持久化态：100% 严格反映本会话实际注入给模型的 System Prompt 与工具集 ==========

    // A1. MCP Servers：sections.mcp_servers + sections.codemode 命名空间 + activeTools(group === 'mcp') 并集（--no-mcp 时皆空 -> 结果为空）
    const parsedSectionMcps = collectPersistedMcpServers(mcpServersSection, codemodeSection);
    const activeToolCountByCanon = new Map<string, number>();
    const activeToolServerNamesByCanon = new Map<string, string>();
    for (const tool of activeTools) {
      if (tool.group === 'mcp' && tool.serverName) {
        const canon = normalizeMcpServerKey(tool.serverName);
        if (!canon) continue;
        activeToolCountByCanon.set(canon, (activeToolCountByCanon.get(canon) || 0) + 1);
        if (!activeToolServerNamesByCanon.has(canon)) {
          activeToolServerNamesByCanon.set(canon, tool.serverName);
        }
      }
    }

    const mergedMcpByCanon = new Map<
      string,
      { name: string; exposure?: PiMcpExposure; description?: string; fromCodemode?: boolean }
    >();
    for (const item of parsedSectionMcps) {
      const canon = normalizeMcpServerKey(item.name);
      if (!canon) continue;
      mergedMcpByCanon.set(canon, {
        name: item.name,
        exposure: item.exposure,
        description: item.description,
        fromCodemode: item.fromCodemode,
      });
    }
    for (const [canon, srvName] of activeToolServerNamesByCanon.entries()) {
      if (!mergedMcpByCanon.has(canon)) {
        mergedMcpByCanon.set(canon, {
          name: srvName,
          exposure: 'direct',
        });
      }
    }

    for (const [canon, item] of mergedMcpByCanon.entries()) {
      seenMcpCanonKeys.add(canon);
      const envMeta = envMcpByCanon.get(canon);
      const displayName = envMeta?.name || item.name;
      const activeToolCount = activeToolCountByCanon.get(canon) || 0;
      const exposure: PiMcpExposure =
        item.exposure ||
        envMeta?.exposure ||
        (activeToolCount > 0 ? 'direct' : item.fromCodemode ? 'codemode' : 'deferred');
      const description = item.description || envMeta?.description;
      const hits = Math.max(
        mcpHits.get(displayName.toLowerCase()) || 0,
        mcpHits.get(item.name.toLowerCase()) || 0,
        mcpHitsByCanon.get(canon) || 0
      );

      loadoutMcpServers.push({
        name: displayName,
        enabled: true,
        exposure,
        exposureLabel: formatMcpExposureLabel(exposure),
        description,
        hitCount: hits,
        activeToolCount,
      });

      capabilities.push({
        id: `mcp:${displayName}`,
        kind: 'mcp',
        name: displayName,
        hint: description || envMeta?.target,
        status: hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: exposure,
      });
    }

    // A2. Skills：严格以 replayedSections.get('skills') 解析出的列表为唯一权威来源（为空则绝不塞入 envSnapshot 假技能）
    const persistedSkills = parsePersistedSkillsFromSection(
      skillsSection || (isForcedPrompt ? forcedPromptContent || '' : '')
    );
    for (const psk of persistedSkills) {
      const key = psk.name.toLowerCase();
      const normPath = normalizeWinPath(psk.filePath);
      seenSkillKeys.add(key);

      const envMeta =
        (normPath ? envSkillByPath.get(normPath) : undefined) || envSkillByName.get(key);
      const filePath = psk.filePath || envMeta?.filePath || '';
      const scope = envMeta?.scope || (filePath ? inferScopeFromPath(filePath) : 'global');
      const description = psk.description || envMeta?.description || '';
      const hits = Math.max(
        skillHits.get(key) || 0,
        normPath ? skillPathHits.get(normPath) || 0 : 0
      );

      loadoutSkills.push({
        name: psk.name,
        scope,
        description,
        filePath,
        inSystemPrompt: true,
        hitCount: hits,
      });

      capabilities.push({
        id: `skill:${psk.name}`,
        kind: 'skill',
        name: psk.name,
        hint: description || filePath,
        status: hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: scope === 'global' ? '全局' : '项目',
      });
    }

    // A3. Rule Files：严格以 project_context 为准，仅展示真实注入的规则文件（--no-context-files 时为空）
    if (projectContextSection.trim()) {
      const persistedRulePaths = parsePersistedRulePathsFromSection(projectContextSection);
      if (persistedRulePaths.length > 0) {
        for (const rawRulePath of persistedRulePaths) {
          const normPath = normalizeWinPath(rawRulePath);
          const envRule = envRuleByPath.get(normPath);
          const filePath = envRule?.filePath || rawRulePath;
          const label = envRule?.label || getBaseName(filePath);
          const scope = envRule?.scope || inferScopeFromPath(filePath);
          const baseLower = getBaseName(filePath).toLowerCase();
          const hits = Math.max(ruleHits.get(normPath) || 0, ruleHits.get(baseLower) || 0);

          loadoutRuleFiles.push({
            label,
            filePath,
            scope,
            inSystemPrompt: true,
            hitCount: hits,
          });

          capabilities.push({
            id: `rule:${filePath}`,
            kind: 'rule',
            name: label,
            hint: filePath,
            status: hits > 0 ? 'hit' : 'assembled',
            hitCount: hits,
            meta: scope === 'global' ? '全局' : '项目',
          });
        }
      } else if (envSnapshot?.ruleFiles) {
        const normCtx = normalizeWinPath(unescapeXmlEntities(projectContextSection));
        for (const rf of envSnapshot.ruleFiles) {
          const normPath = normalizeWinPath(rf.filePath);
          if (!normPath || !normCtx.includes(normPath)) continue;

          const baseLower = getBaseName(rf.filePath).toLowerCase();

          const hits = Math.max(ruleHits.get(normPath) || 0, ruleHits.get(baseLower) || 0);
          loadoutRuleFiles.push({
            label: rf.label,
            filePath: rf.filePath,
            scope: rf.scope,
            inSystemPrompt: true,
            hitCount: hits,
          });

          capabilities.push({
            id: `rule:${rf.filePath}`,
            kind: 'rule',
            name: rf.label,
            hint: rf.filePath,
            status: hits > 0 ? 'hit' : 'assembled',
            hitCount: hits,
            meta: rf.scope === 'global' ? '全局' : '项目',
          });
        }
      }
    }
  } else if (committedLoadout) {
    // ========== B. 0 消息空白新会话（已传入 committedLoadout）：按会话已提交清单过滤，绝不虚报未挂载项 ==========

    // B1. MCP Servers
    for (const rawMcpName of committedLoadout.mcpServers || []) {
      const trimmed = (rawMcpName || '').trim();
      if (!trimmed) continue;
      const canon = normalizeMcpServerKey(trimmed);
      if (!canon || seenMcpCanonKeys.has(canon)) continue;
      seenMcpCanonKeys.add(canon);

      const envMeta = envMcpByCanon.get(canon);
      const displayName = envMeta?.name || trimmed;
      const exposure: PiMcpExposure = envMeta?.exposure || 'deferred';
      const enabled = envMeta ? envMeta.enabled : true;
      const hits = Math.max(
        mcpHits.get(displayName.toLowerCase()) || 0,
        mcpHitsByCanon.get(canon) || 0
      );

      loadoutMcpServers.push({
        name: displayName,
        enabled,
        exposure,
        exposureLabel: formatMcpExposureLabel(exposure),
        description: envMeta?.description,
        hitCount: hits,
        activeToolCount: 0,
      });

      capabilities.push({
        id: `mcp:${displayName}`,
        kind: 'mcp',
        name: displayName,
        hint: envMeta?.description || envMeta?.target,
        status: !enabled ? 'disabled' : hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: exposure,
      });
    }

    // B2. Skills（兼容传入 Skill 目录路径、SKILL.md 文件路径或名称，支持 D:\aiwork\agent-shared\skills）
    const seenCommittedSkillPaths = new Set<string>();
    for (const rawSkillEntry of committedLoadout.skills || []) {
      const trimmed = (rawSkillEntry || '').trim();
      if (!trimmed) continue;
      const normEntry = normalizeWinPath(trimmed);
      if (!normEntry || seenCommittedSkillPaths.has(normEntry)) continue;
      seenCommittedSkillPaths.add(normEntry);

      const looksLikePath = /[\\/:]/.test(trimmed);
      const isSkillMdFile = normEntry.endsWith('/skill.md');
      const derivedFilePath = !looksLikePath
        ? ''
        : isSkillMdFile
          ? trimmed
          : `${trimmed.replace(/[\\/]+$/, '')}${trimmed.includes('\\') ? '\\SKILL.md' : '/SKILL.md'}`;
      const normDerivedFile = normalizeWinPath(derivedFilePath);
      const fallbackName = isSkillMdFile
        ? matchSkillNameNormalized(trimmed, envSnapshot)
        : getBaseName(trimmed);

      const envMeta =
        (normDerivedFile ? envSkillByPath.get(normDerivedFile) : undefined) ||
        envSkillByDir.get(normEntry) ||
        envSkillByName.get(fallbackName.toLowerCase());

      const name = envMeta?.name || fallbackName;
      const key = name.toLowerCase();
      if (seenSkillKeys.has(key)) continue;
      seenSkillKeys.add(key);

      const filePath = envMeta?.filePath || derivedFilePath;
      const scope = envMeta?.scope || (filePath ? inferScopeFromPath(filePath) : 'global');
      const hits = Math.max(
        skillHits.get(key) || 0,
        normDerivedFile ? skillPathHits.get(normDerivedFile) || 0 : 0
      );

      loadoutSkills.push({
        name,
        scope,
        description: envMeta?.description || '',
        filePath,
        inSystemPrompt: false,
        hitCount: hits,
      });

      capabilities.push({
        id: `skill:${name}`,
        kind: 'skill',
        name,
        hint: envMeta?.description || filePath,
        status: hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: scope === 'global' ? '全局' : '项目',
      });
    }

    // B3. Rule Files（仅当 committedLoadout.contextFiles !== false 时展示待装配规则）
    if (committedLoadout.contextFiles !== false && envSnapshot?.ruleFiles) {
      for (const rf of envSnapshot.ruleFiles) {
        const normPath = normalizeWinPath(rf.filePath);
        const baseLower = getBaseName(rf.filePath).toLowerCase();
        const hits = Math.max(ruleHits.get(normPath) || 0, ruleHits.get(baseLower) || 0);

        loadoutRuleFiles.push({
          label: rf.label,
          filePath: rf.filePath,
          scope: rf.scope,
          inSystemPrompt: true,
          hitCount: hits,
        });

        capabilities.push({
          id: `rule:${rf.filePath}`,
          kind: 'rule',
          name: rf.label,
          hint: rf.filePath,
          status: hits > 0 ? 'hit' : 'assembled',
          hitCount: hits,
          meta: rf.scope === 'global' ? '全局' : '项目',
        });
      }
    }
  } else if (envSnapshot) {
    // ========== C. 兜底降级态（既无持久化 system 又未传入 committedLoadout）：回退 envSnapshot ==========
    for (const srv of envSnapshot.mcpServers) {
      const key = srv.name.toLowerCase();
      const canon = normalizeMcpServerKey(srv.name);
      seenMcpCanonKeys.add(canon);
      const hits = Math.max(mcpHits.get(key) || 0, mcpHitsByCanon.get(canon) || 0);
      const activeToolCount = activeTools.filter(
        (t) => t.group === 'mcp' && normalizeMcpServerKey(t.serverName || '') === canon
      ).length;

      loadoutMcpServers.push({
        name: srv.name,
        enabled: srv.enabled,
        exposure: srv.exposure,
        exposureLabel: formatMcpExposureLabel(srv.exposure),
        description: srv.description,
        hitCount: hits,
        activeToolCount,
      });

      capabilities.push({
        id: `mcp:${srv.name}`,
        kind: 'mcp',
        name: srv.name,
        hint: srv.description || srv.target,
        status: !srv.enabled ? 'disabled' : hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: srv.exposure,
      });
    }

    for (const sk of envSnapshot.skills) {
      const key = sk.name.toLowerCase();
      const normPath = normalizeWinPath(sk.filePath);
      seenSkillKeys.add(key);
      const hits = Math.max(
        skillHits.get(key) || 0,
        normPath ? skillPathHits.get(normPath) || 0 : 0
      );

      loadoutSkills.push({
        name: sk.name,
        scope: sk.scope,
        description: sk.description,
        filePath: sk.filePath,
        inSystemPrompt: false,
        hitCount: hits,
      });

      capabilities.push({
        id: `skill:${sk.name}`,
        kind: 'skill',
        name: sk.name,
        hint: sk.description || sk.filePath,
        status: hits > 0 ? 'hit' : 'standby',
        hitCount: hits,
        meta: sk.scope === 'global' ? '全局' : '项目',
      });
    }

    for (const rf of envSnapshot.ruleFiles) {
      const normPath = normalizeWinPath(rf.filePath);
      const baseLower = getBaseName(rf.filePath).toLowerCase();
      const hits = Math.max(ruleHits.get(normPath) || 0, ruleHits.get(baseLower) || 0);

      loadoutRuleFiles.push({
        label: rf.label,
        filePath: rf.filePath,
        scope: rf.scope,
        inSystemPrompt: true,
        hitCount: hits,
      });

      capabilities.push({
        id: `rule:${rf.filePath}`,
        kind: 'rule',
        name: rf.label,
        hint: rf.filePath,
        status: hits > 0 ? 'hit' : 'assembled',
        hitCount: hits,
        meta: rf.scope === 'global' ? '全局' : '项目',
      });
    }
  }

  // 补充运行时真实发生了调用、但当前未在静态列表中的动态 MCP / Skill 留痕到能力矩阵
  for (const [mcpKey, hits] of mcpHits.entries()) {
    const canon = normalizeMcpServerKey(mcpKey);
    if (!seenMcpCanonKeys.has(canon)) {
      seenMcpCanonKeys.add(canon);
      capabilities.push({
        id: `mcp-rt:${mcpKey}`,
        kind: 'mcp',
        name: mcpKey,
        status: 'hit',
        hitCount: hits,
      });
    }
  }
  for (const [skillKey, hits] of skillHits.entries()) {
    if (!seenSkillKeys.has(skillKey)) {
      seenSkillKeys.add(skillKey);
      capabilities.push({
        id: `skill-rt:${skillKey}`,
        kind: 'skill',
        name: skillKey,
        status: 'hit',
        hitCount: hits,
      });
    }
  }

  const sectionsArray = Array.from(replayedSections.values());
  const totalPromptEstimatedTokens = isForcedPrompt
    ? estimateTokens(forcedPromptContent || '')
    : sectionsArray.reduce((acc, s) => acc + s.estimatedTokens, 0);
  const loadout: TraceLoadoutLayer = {
    identity: {
      modelId: currentModelId || sessionState?.model?.id,
      modelName: currentModelName || sessionState?.model?.name,
      provider: currentProvider || sessionState?.model?.provider,
      thinkingLevel: currentThinkingLevel || sessionState?.thinkingLevel,
      cwd: cwdFromSection || envSnapshot?.cwd,
      sessionName: latestSessionName || sessionState?.sessionName,
      sessionId,
    },
    hasPersistedSystemMessage,
    isForcedPrompt,
    forcedPromptContent,
    sections: sectionsArray,
    totalPromptEstimatedTokens,
    activeTools,
    toolGroups: {
      builtin: activeTools.filter((t) => t.group === 'builtin'),
      mcp: activeTools.filter((t) => t.group === 'mcp'),
      extension: activeTools.filter((t) => t.group === 'extension'),
    },
    capabilities,
    ruleFiles: loadoutRuleFiles,
    mcpServers: loadoutMcpServers,
    skills: loadoutSkills,
    patches: systemPatches,
    initialSystemNodeId,
  };

  // ------------------------------------------------------------
  // 10. 汇总 Layer 1：总账、全口径 Token、有效总耗时与彩色耗时条
  // ------------------------------------------------------------
  // 当无落盘 usage 数据但存在 sessionStats.tokens 时做优雅降级补全
  if (tokenLedger.totalTokens === 0 && sessionStats?.tokens && sessionStats.tokens.total > 0) {
    tokenLedger.input = sessionStats.tokens.input;
    tokenLedger.output = sessionStats.tokens.output;
    tokenLedger.cacheRead = sessionStats.tokens.cacheRead;
    tokenLedger.cacheWrite = sessionStats.tokens.cacheWrite;
    tokenLedger.totalTokens = sessionStats.tokens.total;
    tokenLedger.costUsd = sessionStats.cost || 0;
  }

  const cacheDenom = tokenLedger.input + tokenLedger.cacheRead;
  const cacheHitRate =
    tokenLedger.cacheRead > 0 && cacheDenom > 0
      ? Math.round((tokenLedger.cacheRead / cacheDenom) * 100)
      : null;

  const tokensSummary: TraceTokenTotals = {
    input: tokenLedger.input,
    output: tokenLedger.output,
    reasoning: tokenLedger.reasoning,
    cacheRead: tokenLedger.cacheRead,
    cacheWrite: tokenLedger.cacheWrite,
    cacheWrite1h: tokenLedger.cacheWrite1h,
    totalTokens: tokenLedger.totalTokens,
    cacheHitRate,
    costUsd: Math.round(tokenLedger.costUsd * 1_000_000) / 1_000_000,
    showCost: tokenLedger.costUsd > 0.00001,
    breakdown: tokenBreakdown,
  };

  const { segments: timeBarSegments, legend: timeBarLegend, totalSegmentMs } =
    finalizeTimeBar(rawTimeSegments);

  // 有效执行总耗时：按轮次分段累加（与耗时条对齐，绝不包含用户隔夜空闲！）
  const activeTurns = allTurns.filter((t) => t.compactionRegion !== 'archived_before_compaction');
  const archivedTurns = allTurns.filter((t) => t.compactionRegion === 'archived_before_compaction');
  const turnsDurationSum = allTurns.reduce((acc, t) => acc + t.durationMs, 0);
  const activeDurationMs = Math.max(turnsDurationSum, totalSegmentMs);
  const isDurationEstimated =
    allTurns.some((t) => t.durationMs > 0 && t.isDurationEstimated) ||
    timeBarSegments.some((s) => s.isEstimated);

  const summary: TraceSummaryLayer = {
    activeDurationMs,
    isDurationEstimated,
    turnCount: allTurns.length,
    activeTurnCount: activeTurns.length,
    archivedTurnCount: archivedTurns.length,
    thinkingCount: totalThinkingCount,
    toolCallCount: totalToolCallCount,
    errorCount: totalErrorCount,
    retryCount: totalRetryCount,
    readFiles: Array.from(readFileMap.values()),
    modifiedFiles: Array.from(modifiedFileMap.values()),
    tokens: tokensSummary,
    contextUsage: {
      tokens: sessionStats?.contextUsage?.tokens ?? null,
      contextWindow:
        sessionStats?.contextUsage?.contextWindow ?? sessionState?.model?.contextWindow ?? null,
      percent: sessionStats?.contextUsage?.percent ?? null,
      compactionCount,
    },
    timeBarSegments,
    timeBarLegend,
    latestTps,
    latestTtftMs,
  };

  // ------------------------------------------------------------
  // 11. 压缩归档箱信息与默认选中节点
  // ------------------------------------------------------------
  let archivedCompaction: TraceArchivedCompactionInfo | undefined;
  if (lastCompactionEntry && archivedTurns.length > 0) {
    const compactNodeId = `compact-${lastCompactionEntry.id}`;
    const compactNode = nodeMap[compactNodeId];
    const detail =
      compactNode?.plainDetail.kind === 'summary' ? compactNode.plainDetail : undefined;
    archivedCompaction = {
      entryId: lastCompactionEntry.id,
      nodeId: compactNodeId,
      tokensBefore: lastCompactionEntry.tokensBefore,
      estimatedTokensAfter: detail?.estimatedTokensAfter,
      savedPercent: detail?.savedPercent,
      archivedTurnCount: archivedTurns.length,
      firstKeptEntryId: lastCompactionEntry.firstKeptEntryId,
      summaryPreview: (lastCompactionEntry.summary || '').replace(/\s+/g, ' ').slice(0, 120),
      timestamp: parseIsoTimestamp(lastCompactionEntry.timestamp),
    };
  }

  // 选择最合理的默认检查器焦点：优先最后一轮最后一个默认可见节点（跳过默认隐藏的底层 custom 状态条）> 提问 > 末尾条目 > 开局系统装配
  let defaultSelectedNodeId: string | undefined;
  const lastTurn = activeTurns[activeTurns.length - 1] || archivedTurns[archivedTurns.length - 1];
  const lastVisibleItem = lastTurn
    ? [...lastTurn.items].reverse().find((it) => !it.isLowLevelCustom)
    : undefined;
  if (lastVisibleItem) {
    defaultSelectedNodeId = lastVisibleItem.id;
  } else if (lastTurn?.userNodeId) {
    defaultSelectedNodeId = lastTurn.userNodeId;
  } else if (lastTurn && lastTurn.items.length > 0) {
    defaultSelectedNodeId = lastTurn.items[lastTurn.items.length - 1].id;
  } else if (initialSystemNodeId) {
    defaultSelectedNodeId = initialSystemNodeId;
  }

  return {
    sessionId,
    leafId: effectiveLeafId,
    sourceMode,
    isLiveStreaming: false,
    entryCount: workingEntries.length,
    activePathLength: activePath.length,
    branchPointCount,
    lowLevelCustomCount,
    loadout,
    summary,
    turns: activeTurns,
    archivedTurns,
    archivedCompaction,
    milestones: allMilestones,
    storyStream: activeStoryStream,
    archivedStoryStream,
    nodeMap,
    defaultSelectedNodeId,
  };
}

// ============================================================
// 六、核心入口 2：overlayLiveStreamingTrace（轻量流式叠加层）
// ============================================================

/**
 * 轻量合并实时流式消息、运行中工具与实时遥测到已构建的持久化模型之上：
 * - 零全量重算：绝不遍历历史 entries、绝不重做树回溯与 System Prompt Replay；
 * - 仅浅克隆最后一张活跃轮次卡、受影响的 nodeMap 节点与 summary 增量计数。
 */
export function overlayLiveStreamingTrace(
  persistedModel: SessionTraceModel,
  overlay: LiveStreamingOverlayInput
): SessionTraceModel {
  const {
    streamingMessage = null,
    liveTools = {},
    liveTelemetry = null,
    envSnapshot = null,
    latestMessages,
    pendingUserMessage = null,
  } = overlay;

  const runningLiveTools = Object.values(liveTools).filter((t) => t.status === 'running');
  const activeAssistantTel = liveTelemetry?.activeAssistant ?? null;

  // 探测是否存在尚未通过增量 get_entries 同步回 persistedModel 的新一轮 user 消息（防流式步骤串入上一轮旧卡片）
  let unpersistedUserMsg: PiAgentMessage | null = pendingUserMessage ?? null;
  if (!unpersistedUserMsg && Array.isArray(latestMessages) && latestMessages.length > 0) {
    let latestUser: PiAgentMessage | null = null;
    for (let i = latestMessages.length - 1; i >= 0; i--) {
      if (latestMessages[i]?.role === 'user') {
        latestUser = latestMessages[i];
        break;
      }
    }
    if (latestUser) {
      const lastPersistedTurn =
        persistedModel.turns[persistedModel.turns.length - 1] ||
        persistedModel.archivedTurns[persistedModel.archivedTurns.length - 1];
      if (!lastPersistedTurn) {
        unpersistedUserMsg = latestUser;
      } else {
        const latestUserText = extractUserMessageText(latestUser);
        const latestUserTs = typeof latestUser.timestamp === 'number' ? latestUser.timestamp : undefined;
        const lastTurnTs = lastPersistedTurn.timestamp;
        const isStrictlyNewerByTs =
          latestUserTs !== undefined && lastTurnTs !== undefined && latestUserTs > lastTurnTs + 50;
        const isDifferentPromptAfterDone =
          latestUserText !== lastPersistedTurn.userFullText &&
          (latestUserTs === undefined || lastTurnTs === undefined || latestUserTs >= lastTurnTs);
        if (isStrictlyNewerByTs || isDifferentPromptAfterDone) {
          unpersistedUserMsg = latestUser;
        }
      }
    }
  }

  // 快速短路：无流式消息、无运行中工具、无待落盘新提问时，O(1) 原样返回
  if (!streamingMessage && runningLiveTools.length === 0 && !activeAssistantTel && !unpersistedUserMsg) {
    return persistedModel;
  }

  // 落盘竞态双影检测：若 streamingMessage 对应的 assistant 条目已先一步落盘到末尾轮次，则跳过重复叠加
  let isStreamingAlreadyPersisted = false;
  if (
    streamingMessage &&
    streamingMessage.role === 'assistant' &&
    !unpersistedUserMsg &&
    persistedModel.turns.length > 0
  ) {
    const lastTurn = persistedModel.turns[persistedModel.turns.length - 1];
    const streamRespId =
      typeof streamingMessage.responseId === 'string' && streamingMessage.responseId.trim()
        ? streamingMessage.responseId.trim()
        : '';
    const streamTs =
      typeof streamingMessage.timestamp === 'number' ? streamingMessage.timestamp : undefined;

    for (let i = lastTurn.items.length - 1; i >= 0; i--) {
      const node = persistedModel.nodeMap[lastTurn.items[i].id];
      if (!node) continue;
      const raw = node.rawJsonPayload as Record<string, unknown> | undefined;
      const entryObj = raw?.entry as { message?: PiAgentMessage } | undefined;
      const persistedMsg = entryObj?.message;
      if (persistedMsg && persistedMsg.role === 'assistant') {
        if (streamRespId && persistedMsg.responseId === streamRespId) {
          isStreamingAlreadyPersisted = true;
          break;
        }
        if (streamTs !== undefined && persistedMsg.timestamp === streamTs) {
          isStreamingAlreadyPersisted = true;
          break;
        }
      }
      if (node.kind === 'thinking' && streamTs !== undefined && node.timestamp === streamTs) {
        isStreamingAlreadyPersisted = true;
        break;
      }
    }

    // 兜底检查：纯工具调用流式消息若其全部 toolCall.id 已落盘在 nodeMap 中，也视为已落盘
    if (!isStreamingAlreadyPersisted && Array.isArray(streamingMessage.content)) {
      const tcBlocks = streamingMessage.content.filter(
        (b): b is PiToolCallContent => Boolean(b && b.type === 'toolCall' && b.id)
      );
      if (tcBlocks.length > 0 && tcBlocks.every((tc) => Boolean(persistedModel.nodeMap[`tool-${tc.id}`]))) {
        isStreamingAlreadyPersisted = true;
      }
    }
  }

  // 若流式消息已落盘且没有运行中的工具，直接返回干净的 persistedModel，彻底消除瞬间双影与状态闪烁
  if (isStreamingAlreadyPersisted && runningLiveTools.length === 0) {
    return persistedModel;
  }

  const effectiveStreamingMessage = isStreamingAlreadyPersisted ? null : streamingMessage;

  const nextNodeMap: Record<string, TraceNodeRecord> = { ...persistedModel.nodeMap };
  const nextTurns = persistedModel.turns.slice();
  const nextStoryStream = persistedModel.storyStream.slice();

  // 若检测到尚未落盘的新一轮 user 消息或当前无活跃轮次，则新建第 N+1 张实时轮次卡；否则浅克隆当前进行中的最后一张卡
  let targetTurn: TraceTurnCard;
  let replaceLastTurn = false;
  if (nextTurns.length > 0 && !unpersistedUserMsg) {
    const last = nextTurns[nextTurns.length - 1];
    targetTurn = {
      ...last,
      isStreaming: true,
      status: 'running',
      items: last.items.slice(),
      counts: { ...last.counts },
      tokens: { ...last.tokens },
    };
    replaceLastTurn = true;
  } else {
    const nextTurnNo = persistedModel.summary.turnCount + 1;
    const cleanText = unpersistedUserMsg ? extractUserMessageText(unpersistedUserMsg) : '';
    const images = unpersistedUserMsg ? extractImageDescriptors(unpersistedUserMsg) : [];
    const attachedFiles = unpersistedUserMsg ? extractAttachedWorkspaceFiles(unpersistedUserMsg) : [];
    const firstLine = cleanText.split(/\r?\n/).find((l) => l.trim())?.trim() || cleanText;
    const preview =
      firstLine.length > 96
        ? `${firstLine.slice(0, 96)}…`
        : firstLine ||
          (images.length > 0 ? `[发送了 ${images.length} 张图片]` : '正在实时响应中…');

    let liveUserNodeId: string | undefined;
    const userAttachments: TraceTurnCard['userAttachments'] = [
      ...images.map((img, idx) => ({
        kind: 'image' as const,
        label: `图片 ${idx + 1} (${img.mimeType.replace('image/', '')})`,
        approxBytes: img.approxBytes,
      })),
      ...attachedFiles.map((f) => ({
        kind: 'file' as const,
        label: f.basename,
        filePath: f.path,
      })),
    ];

    if (unpersistedUserMsg) {
      liveUserNodeId = 'user-live';
      nextNodeMap[liveUserNodeId] = {
        id: liveUserNodeId,
        kind: 'user',
        title: `第 ${nextTurnNo} 轮提问`,
        subtitle: preview,
        badge: '你问',
        category: 'system',
        status: 'done',
        timestamp: unpersistedUserMsg.timestamp ?? Date.now(),
        turnId: 'turn-live',
        turnNo: nextTurnNo,
        compactionRegion: 'active',
        plainDetail: {
          kind: 'user',
          text: cleanText,
          images,
          attachedFiles,
        },
        rawJsonPayload: { pendingUserMessage: unpersistedUserMsg },
      };
    }

    targetTurn = {
      id: 'turn-live',
      turnNo: nextTurnNo,
      userNodeId: liveUserNodeId,
      userPreview: preview,
      userFullText: cleanText,
      userAttachments,
      timestamp: unpersistedUserMsg?.timestamp ?? Date.now(),
      durationMs: 0,
      isDurationEstimated: false,
      modelLabel: persistedModel.loadout.identity.modelId,
      thinkingLevel: persistedModel.loadout.identity.thinkingLevel,
      status: 'running',
      isStreaming: true,
      compactionRegion: 'active',
      items: [],
      collapsedItems: [],
      counts: { thinking: 0, tools: 0, errors: 0, retries: 0 },
      tokens: {
        input: 0,
        output: 0,
        reasoning: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        costUsd: 0,
      },
    };
  }

  let addedThinkingCount = 0;
  let addedToolCount = 0;
  let addedLiveDurationMs = 0;
  const liveSegments: TraceTimeBarSegment[] = [];

  // 1. 叠加流式助手消息（思考块、工具调用块、流式文本块）
  if (effectiveStreamingMessage && effectiveStreamingMessage.role === 'assistant') {
    const blocks = Array.isArray(effectiveStreamingMessage.content)
      ? effectiveStreamingMessage.content
      : [];
    const liveThinkingParts: string[] = [];
    const liveTextParts: string[] = [];
    const liveToolCalls: PiToolCallContent[] = [];

    for (const blk of blocks) {
      if (!blk || typeof blk !== 'object') continue;
      if (blk.type === 'thinking') {
        const t = (blk as PiThinkingContent).thinking;
        if (t) liveThinkingParts.push(t);
      } else if (blk.type === 'text') {
        const t = (blk as { text?: string }).text;
        if (t) liveTextParts.push(t);
      } else if (blk.type === 'toolCall') {
        liveToolCalls.push(blk as PiToolCallContent);
      }
    }

    // 1a. 流式思考节点
    const liveThinking = liveThinkingParts.join('\n\n');
    if (liveThinking.trim()) {
      addedThinkingCount += 1;
      targetTurn.counts.thinking += 1;
      const intent = extractBriefThinkingIntent(liveThinking) || '正在深度思考…';
      const thinkDur = activeAssistantTel?.thinkingDurationMs || undefined;
      const nodeId = 'live-thinking';

      nextNodeMap[nodeId] = {
        id: nodeId,
        kind: 'thinking',
        title: intent,
        subtitle: `${liveThinking.length} 字 · 思考中`,
        badge: 'AI 想',
        category: 'system',
        status: 'running',
        timestamp: Date.now(),
        durationMs: thinkDur,
        isDurationEstimated: false,
        turnId: targetTurn.id,
        turnNo: targetTurn.turnNo,
        compactionRegion: 'active',
        plainDetail: {
          kind: 'thinking',
          intent,
          thinkingText: liveThinking,
          redacted: false,
          hasEncryptedSignature: false,
          charCount: liveThinking.length,
          durationMs: thinkDur,
          isDurationEstimated: false,
        },
        rawJsonPayload: {
          streamingMessage: effectiveStreamingMessage,
          liveTelemetry: activeAssistantTel,
        },
      };

      targetTurn.items.push({
        id: nodeId,
        kind: 'thinking',
        category: 'system',
        timeCategory: 'thinking',
        originTag: 'AI 想',
        actionBadge: '思考中',
        sourceLabel: `${effectiveStreamingMessage.model || targetTurn.modelLabel || '模型'} · 实时思考`,
        title: intent,
        subtitle: `${liveThinking.length} 字`,
        status: 'running',
        timestamp: Date.now(),
        durationMs: thinkDur,
        isDurationEstimated: false,
        isStreaming: true,
        compactionRegion: 'active',
        thinkingMeta: {
          charCount: liveThinking.length,
          redacted: false,
          hasEncryptedSignature: false,
          intent,
        },
        repeatCount: 1,
      });

      if (thinkDur && thinkDur > 0) {
        addedLiveDurationMs += thinkDur;
        liveSegments.push({
          id: 'seg-live-thinking',
          nodeId,
          turnNo: targetTurn.turnNo,
          category: 'thinking',
          label: `第 ${targetTurn.turnNo} 轮 · 正在思考：${intent}`,
          durationMs: thinkDur,
          isEstimated: false,
          percent: 0,
          status: 'running',
        });
      }
    }

    // 1b. 流式中声明的工具调用
    for (const tc of liveToolCalls) {
      const tcId = tc.id || `live-tc-${tc.name}`;
      const existingToolNodeId = `tool-${tcId}`;
      // 若该 toolCall 尚未出现在已落盘节点中，添加为实时节点
      if (!nextNodeMap[existingToolNodeId]) {
        const liveToolState = liveTools[tcId];
        const liveTelTool = liveTelemetry?.toolsByCallId[tcId];
        const args = liveToolState?.args || tc.arguments || {};
        const traceArgs = getTraceToolArgs(tc.name, args);
        const classified = classifyToolAction(
          tc.name,
          args,
          envSnapshot,
          persistedModel.loadout.skills
        );
        const status = liveToolState?.status || liveTelTool?.status || 'running';
        const output = liveToolState?.outputText || liveTelTool?.partialOutput || '';
        const dur = liveToolState?.durationMs ?? liveTelTool?.durationMs;
        const toolExtras = buildTraceToolExtras(tc.name, args, {
          isLiveRunning: status === 'running',
        });

        addedToolCount += 1;
        targetTurn.counts.tools += 1;

        nextNodeMap[existingToolNodeId] = {
          id: existingToolNodeId,
          kind: 'tool',
          title: classified.title,
          subtitle: classified.subtitle,
          badge: classified.actionBadge,
          category: classified.category,
          status,
          timestamp: Date.now(),
          durationMs: dur,
          isDurationEstimated: false,
          turnId: targetTurn.id,
          turnNo: targetTurn.turnNo,
          compactionRegion: 'active',
          filePath: classified.filePath,
          plainDetail: {
            kind: 'tool',
            toolName: tc.name,
            toolCallId: tcId,
            category: classified.category,
            sourceLabel: classified.sourceLabel,
            actionSummary: classified.title,
            status,
            durationMs: dur,
            isDurationEstimated: false,
            resultBytes: output.length,
            resultLineCount: countLines(output),
            args: traceArgs,
            argEntries: buildArgEntries(traceArgs),
            filePath: classified.filePath,
            editPairs: toolExtras.editPairs,
            writePreview: toolExtras.writePreview,
            bashCommand: toolExtras.bashCommand,
            resultText: output,
            resultPreviewText: output.slice(0, MAX_RESULT_PREVIEW_CHARS),
            isResultLarge: output.length > MAX_RESULT_PREVIEW_CHARS,
            isError: status === 'error',
            inlineImages: [],
          },
          rawJsonPayload: {
            toolCallBlock: tc,
            liveToolState: liveToolState || null,
            liveTelemetry: liveTelTool || null,
          },
          jumpAnchor: { toolCallId: tcId },
        };

        targetTurn.items.push({
          id: existingToolNodeId,
          kind: 'tool',
          category: classified.category,
          timeCategory: classified.timeCategory,
          originTag: classified.originTag,
          actionBadge: classified.actionBadge,
          sourceLabel: classified.sourceLabel,
          title: classified.title,
          subtitle: classified.subtitle,
          status,
          timestamp: Date.now(),
          durationMs: dur,
          isDurationEstimated: false,
          isStreaming: status === 'running',
          toolCallId: tcId,
          compactionRegion: 'active',
          filePath: classified.filePath,
          diffStat: toolExtras.diffStat,
          repeatCount: 1,
        });
      }
    }

    // 1c. 流式回复正文节点
    const liveReply = liveTextParts.join('\n').trim();
    if (liveReply) {
      const genDur = activeAssistantTel?.generationDurationMs ?? undefined;
      const nodeId = 'live-assistant';
      const preview = liveReply.replace(/\s+/g, ' ').slice(0, 140);

      nextNodeMap[nodeId] = {
        id: nodeId,
        kind: 'assistant',
        title: 'AI 正在回复…',
        subtitle: effectiveStreamingMessage.model || targetTurn.modelLabel,
        badge: '生成中',
        category: 'system',
        status: 'running',
        timestamp: Date.now(),
        durationMs: genDur,
        isDurationEstimated: false,
        turnId: targetTurn.id,
        turnNo: targetTurn.turnNo,
        compactionRegion: 'active',
        plainDetail: {
          kind: 'assistant',
          text: liveReply,
          model: effectiveStreamingMessage.model || targetTurn.modelLabel,
          provider: effectiveStreamingMessage.provider,
          stopReason: 'pending',
          stopReasonLabel: '正在流式生成中',
          usage: activeAssistantTel?.usage,
          tokensPerSecond: activeAssistantTel?.tokensPerSecond ?? null,
          ttftMs: activeAssistantTel?.ttftMs ?? null,
          durationMs: genDur,
          isDurationEstimated: false,
        },
        rawJsonPayload: {
          streamingMessage: effectiveStreamingMessage,
          liveTelemetry: activeAssistantTel,
        },
      };

      targetTurn.items.push({
        id: nodeId,
        kind: 'assistant',
        category: 'system',
        timeCategory: 'generation',
        originTag: 'AI 答',
        actionBadge: '生成中',
        sourceLabel: effectiveStreamingMessage.model || targetTurn.modelLabel || '模型',
        title: preview,
        status: 'running',
        timestamp: Date.now(),
        durationMs: genDur,
        isDurationEstimated: false,
        isStreaming: true,
        compactionRegion: 'active',
        assistantMeta: {
          preview,
          stopReason: 'pending',
          stopReasonLabel: '正在流式生成中',
          model: effectiveStreamingMessage.model || targetTurn.modelLabel,
          tokensPerSecond: activeAssistantTel?.tokensPerSecond ?? null,
          ttftMs: activeAssistantTel?.ttftMs ?? null,
        },
        repeatCount: 1,
      });

      if (genDur && genDur > 0) {
        const netGen = Math.max(0, genDur - (activeAssistantTel?.thinkingDurationMs || 0));
        if (netGen > 0) {
          addedLiveDurationMs += netGen;
          liveSegments.push({
            id: 'seg-live-assistant',
            nodeId,
            turnNo: targetTurn.turnNo,
            category: 'generation',
            label: `第 ${targetTurn.turnNo} 轮 · 正在生成回复`,
            durationMs: netGen,
            isEstimated: false,
            percent: 0,
            status: 'running',
          });
        }
      }
    }
  }

  // 2. 叠加正在执行但尚未落盘的 liveTools（例如 message_end 已落盘但 toolResult 尚未回来）
  for (const lt of runningLiveTools) {
    const nodeId = `tool-${lt.toolCallId}`;
    const existingItemIdx = targetTurn.items.findIndex((it) => it.id === nodeId);
    const liveTelTool = liveTelemetry?.toolsByCallId[lt.toolCallId];
    const dur = lt.durationMs ?? liveTelTool?.durationMs;
    const liveArgs = lt.args || {};
    const traceArgs = getTraceToolArgs(lt.toolName, liveArgs);
    const traceArgEntries = buildArgEntries(traceArgs);
    const toolExtras = buildTraceToolExtras(lt.toolName, liveArgs, {
      isLiveRunning: lt.status === 'running',
    });

    if (existingItemIdx >= 0) {
      const existingItem = targetTurn.items[existingItemIdx];
      targetTurn.items[existingItemIdx] = {
        ...existingItem,
        status: 'running',
        isStreaming: true,
        durationMs: dur,
        diffStat: toolExtras.diffStat ?? existingItem.diffStat,
      };
      const existingNode = nextNodeMap[nodeId];
      if (existingNode && existingNode.plainDetail.kind === 'tool') {
        const existingDetail = existingNode.plainDetail;
        const hasLiveArgs = Object.keys(traceArgs).length > 0;
        nextNodeMap[nodeId] = {
          ...existingNode,
          status: 'running',
          durationMs: dur,
          plainDetail: {
            ...existingDetail,
            status: 'running',
            durationMs: dur,
            args: hasLiveArgs ? traceArgs : existingDetail.args,
            argEntries: hasLiveArgs ? traceArgEntries : existingDetail.argEntries,
            editPairs:
              toolExtras.editPairs && toolExtras.editPairs.length > 0
                ? toolExtras.editPairs
                : existingDetail.editPairs,
            writePreview: toolExtras.writePreview ?? existingDetail.writePreview,
            bashCommand: toolExtras.bashCommand ?? existingDetail.bashCommand,
            resultText: lt.outputText || existingDetail.resultText,
            resultPreviewText: (lt.outputText || existingDetail.resultText).slice(
              0,
              MAX_RESULT_PREVIEW_CHARS
            ),
          },
        };
      }
    } else if (!nextNodeMap[nodeId]) {
      const classified = classifyToolAction(
        lt.toolName,
        liveArgs,
        envSnapshot,
        persistedModel.loadout.skills
      );
      addedToolCount += 1;
      targetTurn.counts.tools += 1;

      nextNodeMap[nodeId] = {
        id: nodeId,
        kind: 'tool',
        title: classified.title,
        subtitle: classified.subtitle,
        badge: classified.actionBadge,
        category: classified.category,
        status: 'running',
        timestamp: Date.now(),
        durationMs: dur,
        isDurationEstimated: false,
        turnId: targetTurn.id,
        turnNo: targetTurn.turnNo,
        compactionRegion: 'active',
        filePath: classified.filePath,
        plainDetail: {
          kind: 'tool',
          toolName: lt.toolName,
          toolCallId: lt.toolCallId,
          category: classified.category,
          sourceLabel: classified.sourceLabel,
          actionSummary: classified.title,
          status: 'running',
          durationMs: dur,
          isDurationEstimated: false,
          resultBytes: lt.outputText.length,
          resultLineCount: countLines(lt.outputText),
          args: traceArgs,
          argEntries: traceArgEntries,
          filePath: classified.filePath,
          editPairs: toolExtras.editPairs,
          writePreview: toolExtras.writePreview,
          bashCommand: toolExtras.bashCommand,
          resultText: lt.outputText,
          resultPreviewText: lt.outputText.slice(0, MAX_RESULT_PREVIEW_CHARS),
          isResultLarge: lt.outputText.length > MAX_RESULT_PREVIEW_CHARS,
          isError: false,
          inlineImages: [],
        },
        rawJsonPayload: { liveTool: lt, liveTelemetry: liveTelTool || null },
        jumpAnchor: { toolCallId: lt.toolCallId },
      };

      targetTurn.items.push({
        id: nodeId,
        kind: 'tool',
        category: classified.category,
        timeCategory: classified.timeCategory,
        originTag: classified.originTag,
        actionBadge: classified.actionBadge,
        sourceLabel: classified.sourceLabel,
        title: classified.title,
        subtitle: classified.subtitle,
        status: 'running',
        timestamp: Date.now(),
        durationMs: dur,
        isDurationEstimated: false,
        isStreaming: true,
        toolCallId: lt.toolCallId,
        compactionRegion: 'active',
        filePath: classified.filePath,
        diffStat: toolExtras.diffStat,
        repeatCount: 1,
      });
    }
  }

  targetTurn.collapsedItems = collapseTurnTimelineItems(targetTurn.items);
  targetTurn.durationMs += addedLiveDurationMs;

  if (replaceLastTurn) {
    nextTurns[nextTurns.length - 1] = targetTurn;
    for (let i = nextStoryStream.length - 1; i >= 0; i--) {
      const elem = nextStoryStream[i];
      if (elem.kind === 'turn' && elem.turn.id === targetTurn.id) {
        nextStoryStream[i] = { kind: 'turn', turn: targetTurn };
        break;
      }
    }
  } else {
    nextTurns.push(targetTurn);
    nextStoryStream.push({ kind: 'turn', turn: targetTurn });
  }

  const combinedTimeBar =
    liveSegments.length > 0
      ? finalizeTimeBar([...persistedModel.summary.timeBarSegments, ...liveSegments])
      : null;

  return {
    ...persistedModel,
    isLiveStreaming: true,
    turns: nextTurns,
    storyStream: nextStoryStream,
    nodeMap: nextNodeMap,
    summary: {
      ...persistedModel.summary,
      activeDurationMs: persistedModel.summary.activeDurationMs + addedLiveDurationMs,
      turnCount: replaceLastTurn
        ? persistedModel.summary.turnCount
        : persistedModel.summary.turnCount + 1,
      activeTurnCount: nextTurns.length,
      thinkingCount: persistedModel.summary.thinkingCount + addedThinkingCount,
      toolCallCount: persistedModel.summary.toolCallCount + addedToolCount,
      latestTps: activeAssistantTel?.tokensPerSecond ?? persistedModel.summary.latestTps,
      latestTtftMs: activeAssistantTel?.ttftMs ?? persistedModel.summary.latestTtftMs,
      timeBarSegments: combinedTimeBar
        ? combinedTimeBar.segments
        : persistedModel.summary.timeBarSegments,
      timeBarLegend: combinedTimeBar
        ? combinedTimeBar.legend
        : persistedModel.summary.timeBarLegend,
    },
  };
}

/** 兼容导出别名：与 overlayLiveStreamingTrace 指向同一纯函数实现 */
export const mergeLiveTraceOverlay = overlayLiveStreamingTrace;

// ============================================================
// 七、简版抽屉适配器：toSimpleDrawerReport（100% 单源共享）
// ============================================================

/**
 * 将 4 层统一模型 `SessionTraceModel` 无损适配为简版抽屉消费的 `ExecutionTraceReport`，
 * 让简版抽屉与主画布全景 100% 共享同一份权威活跃路径数据，并在每步附带 `nodeId` 以支持 [详情 ↗] 直达！
 */
export function toSimpleDrawerReport(
  model: SessionTraceModel,
  scope: 'current_turn' | 'full_session'
): ExecutionTraceReport {
  const allTurns = [...model.archivedTurns, ...model.turns];
  const fullStream: TraceStoryElement[] = [...model.archivedStoryStream, ...model.storyStream];

  const scopedStream: TraceStoryElement[] =
    scope === 'current_turn'
      ? allTurns.length > 0
        ? [{ kind: 'turn', turn: allTurns[allTurns.length - 1] }]
        : []
      : fullStream;

  const phases: TracePhaseGroup[] = [];
  const flatSteps: TraceStepItem[] = [];
  let piCoreCount = 0;
  let mcpCount = 0;
  let skillCount = 0;
  let extensionCount = 0;
  let errorCount = 0;
  let thinkingCount = 0;

  const mapStatus = (
    status: TraceTimelineItem['status']
  ): TraceStepItem['status'] => {
    if (status === 'warning') return 'info';
    return status;
  };

  for (const elem of scopedStream) {
    if (elem.kind === 'turn') {
      const turn = elem.turn;
      thinkingCount += turn.counts.thinking;
      const phaseItems: TraceStepItem[] = [];
      let firstIntent = '';

      for (const item of turn.collapsedItems) {
        if (item.isLowLevelCustom) continue;
        if (item.kind === 'thinking') {
          if (!firstIntent && item.thinkingMeta?.intent) {
            firstIntent = item.thinkingMeta.intent;
          }
          continue;
        }
        // 简版抽屉侧重展示动作、异常、重试与环境变更，普通成功回复正文不占步骤行
        if (item.kind === 'assistant' && item.status !== 'error') {
          continue;
        }

        const stepStatus = mapStatus(item.status);
        if (stepStatus === 'error') errorCount += 1;
        if (item.category === 'pi_core' || item.category === 'rule') piCoreCount += item.repeatCount;
        else if (item.category === 'mcp') mcpCount += item.repeatCount;
        else if (item.category === 'skill') skillCount += item.repeatCount;
        else if (item.category === 'extension') extensionCount += item.repeatCount;

        const nodeAnchor = model.nodeMap[item.id]?.jumpAnchor;
        const step: TraceStepItem = {
          id: item.id,
          nodeId: item.id,
          stepNo: flatSteps.length + 1,
          category: item.category,
          originTag: item.originTag,
          actionBadge: item.actionBadge,
          sourceLabel: item.sourceLabel,
          summary: item.title,
          detail: item.subtitle,
          status: stepStatus,
          durationMs: item.durationMs,
          isDurationEstimated: item.isDurationEstimated,
          repeatCount: item.repeatCount,
          errorSnippet: item.errorSnippet,
          messageIndex: item.messageIndex ?? nodeAnchor?.messageIndex,
          toolCallId: item.toolCallId,
          jumpAnchor: nodeAnchor,
          timestamp: item.timestamp,
        };
        flatSteps.push(step);
        phaseItems.push(step);
      }

      if (phaseItems.length > 0) {
        const totalDur = phaseItems.reduce((acc, s) => acc + (s.durationMs || 0), 0);
        const hasRunning = phaseItems.some((s) => s.status === 'running');
        const hasErr = phaseItems.some((s) => s.status === 'error');
        const allInfo = phaseItems.every((s) => s.status === 'info');

        phases.push({
          id: `drawer-${turn.id}`,
          phaseNo: phases.length + 1,
          title: firstIntent || turn.userPreview.slice(0, 32) || `第 ${turn.turnNo} 轮`,
          items: phaseItems,
          rawStepCount: phaseItems.reduce((acc, s) => acc + s.repeatCount, 0),
          status: hasRunning ? 'running' : hasErr ? 'error' : allInfo ? 'info' : 'done',
          totalDurationMs: totalDur,
        });
      }
      continue;
    }

    // 全会话模式下，按真实发生顺序原位保留关键非底层里程碑横幅（不再拎到末尾脱离时序）
    const m = elem.milestone;
    if (
      m.isLowLevelCustom ||
      !(
        m.kind === 'compaction' ||
        m.kind === 'branch_summary' ||
        m.kind === 'model_thinking_change' ||
        m.kind === 'extension_error' ||
        m.kind === 'bash_execution'
      )
    ) {
      continue;
    }

    const isErr = m.kind === 'extension_error';
    if (isErr) errorCount += 1;
    const nodeAnchor = model.nodeMap[m.id]?.jumpAnchor ?? m.jumpAnchor;
    const mStep: TraceStepItem = {
      id: m.id,
      nodeId: m.id,
      stepNo: flatSteps.length + 1,
      category: m.kind === 'bash_execution' ? 'pi_core' : 'system',
      originTag:
        m.kind === 'compaction'
          ? '内核'
          : m.kind === 'branch_summary'
            ? '分支'
            : m.kind === 'bash_execution'
              ? '终端'
              : '状态',
      actionBadge: m.badge || '事件',
      sourceLabel: 'Pi 会话里程碑',
      summary: m.title,
      detail: m.subtitle,
      status: isErr ? 'error' : 'info',
      repeatCount: 1,
      messageIndex: nodeAnchor?.messageIndex,
      jumpAnchor: nodeAnchor,
      timestamp: m.timestamp,
    };
    flatSteps.push(mStep);
    phases.push({
      id: `drawer-ms-${m.id}`,
      phaseNo: phases.length + 1,
      title:
        m.kind === 'compaction'
          ? '上下文压缩'
          : m.kind === 'branch_summary'
            ? '分支切换摘要'
            : m.kind === 'model_thinking_change'
              ? '会话参数变更'
              : m.kind === 'bash_execution'
                ? '直接终端命令'
                : '扩展运行异常',
      items: [mStep],
      rawStepCount: 1,
      status: isErr ? 'error' : 'info',
      totalDurationMs: 0,
    });
  }

  const mapFiles = (list: TraceFileSummary[]): TraceFileEntry[] =>
    list.map((f) => ({
      path: f.path,
      basename: f.basename,
      action: f.action,
      count: Math.max(1, f.count),
    }));

  const turnPromptPreview =
    allTurns.length > 0 ? allTurns[allTurns.length - 1].userPreview.slice(0, 60) : undefined;

  return {
    phases,
    steps: flatSteps,
    counts: {
      total: flatSteps.length,
      piCore: piCoreCount,
      mcp: mcpCount,
      skill: skillCount,
      extension: extensionCount,
      errors: errorCount,
    },
    capabilities: model.loadout.capabilities,
    readFiles: mapFiles(model.summary.readFiles),
    modifiedFiles: mapFiles(model.summary.modifiedFiles),
    thinkingCount,
    turnPromptPreview,
  };
}
