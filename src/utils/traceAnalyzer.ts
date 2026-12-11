/**
 * ============================================================
 * 【模块说明】模型执行全链路轨迹解析引擎（src/utils/traceAnalyzer.ts）
 * 【核心原则】
 *   100% 源自 Pi 原生 RPC 流式事件、会话消息（get_messages）、树节点（get_tree）
 *   以及工作区原生目录扫描结果，零造假、零额外 Token 消耗、不改动任何系统提示词。
 * 【主要输出】
 *   1. 按时间先后排列的完整执行步骤（含工具来源归属、白话动作标签、目标摘要、耗时、成败状态）；
 *   2. 能力点亮体检卡（对比“开局已装配的 MCP / Skills / 规则文件” vs “本轮/全会话实际点亮触发的项”）；
 *   3. 文件读写清单汇总（读过哪些文件、新建或修改了哪些文件）。
 * ============================================================
 */
import type {
  LiveToolExecution,
  PiAgentMessage,
  PiEnvironmentSnapshot,
  PiToolCallContent,
  PiTreeNode,
} from '../types/pi';

/** 轨迹步骤来源大类 */
export type TraceSourceCategory = 'pi_core' | 'mcp' | 'skill' | 'rule' | 'extension' | 'system';

/** 单条执行轨迹步骤 */
export interface TraceStepItem {
  /** 唯一键 */
  id: string;
  /** 顺序步号（从 1 开始） */
  stepNo: number;
  /** 来源大类 */
  category: TraceSourceCategory;
  /** 精简白话动作徽标（如 读 Skill / 调浏览器 / 读文件 / 改代码 / 检索工具） */
  actionBadge: string;
  /** 具体来源标识（如 Pi 内置 · read / MCP · playwright / Skill · ui-browser-verify） */
  sourceLabel: string;
  /** 本步骤干了什么的人话摘要 */
  summary: string;
  /** 补充细节（如路径、URL、命令或报错片段） */
  detail?: string;
  /** 执行状态 */
  status: 'running' | 'done' | 'error' | 'info';
  /** 耗时（毫秒，实时追踪时可用） */
  durationMs?: number;
  /** 报错提示片段 */
  errorSnippet?: string;
  /** 关联的主消息数组下标（用于点击跳转定位） */
  messageIndex?: number;
  /** 关联的工具调用 ID（用于精准定位到 ToolCallCard） */
  toolCallId?: string;
  /** 时间戳（毫秒） */
  timestamp?: number;
}

/** 能力点亮状态项（用于对比“待命未用”与“已点亮调用”） */
export interface CapabilityCheckItem {
  id: string;
  kind: 'mcp' | 'skill' | 'rule';
  name: string;
  /** 描述或路径提示 */
  hint?: string;
  /** 点亮状态：hit=实际调用/读取过；assembled=开局自动装配；standby=可用但未触发；disabled=配置已停用 */
  status: 'hit' | 'assembled' | 'standby' | 'disabled';
  /** 调用/命中次数 */
  hitCount: number;
  /** 额外子标签（如 deferred / direct / global） */
  meta?: string;
}

/** 文件变更记录 */
export interface TraceFileEntry {
  path: string;
  basename: string;
  action: 'read' | 'write' | 'edit';
  count: number;
}

/** 完整执行轨迹分析结果 */
export interface ExecutionTraceReport {
  /** 按顺序排列的所有步骤 */
  steps: TraceStepItem[];
  /** 各来源命中计数 */
  counts: {
    total: number;
    piCore: number;
    mcp: number;
    skill: number;
    extension: number;
    errors: number;
  };
  /** 能力点亮对比清单 */
  capabilities: CapabilityCheckItem[];
  /** 读取过的文件清单 */
  readFiles: TraceFileEntry[];
  /** 新建或修改过的文件清单 */
  modifiedFiles: TraceFileEntry[];
  /** 思考推理块数量（提示本轮/全会话经历了多少次内部思考） */
  thinkingCount: number;
  /** 当前视角的用户提问预览 */
  turnPromptPreview?: string;
}

const PI_CORE_TOOLS = new Set([
  'read',
  'write',
  'edit',
  'bash',
  'grep',
  'find',
  'ls',
  'tool_search',
  'codemode',
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource',
]);

/** 提取路径末尾文件名 */
function getBaseName(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = cleaned.split('/').filter(Boolean);
  return parts[parts.length - 1] || rawPath;
}

/** 从路径中提取可能的 Skill 名称（如 .../skills/ui-browser-verify/SKILL.md -> ui-browser-verify） */
function extractSkillNameFromPath(
  rawPath: string,
  envSnapshot: PiEnvironmentSnapshot | null
): string {
  const normTarget = rawPath.replace(/\\/g, '/').toLowerCase();
  if (envSnapshot?.skills) {
    const matched = envSnapshot.skills.find((s) => {
      const sNorm = s.filePath.replace(/\\/g, '/').toLowerCase();
      return sNorm === normTarget || normTarget.endsWith(`/${s.name.toLowerCase()}/skill.md`);
    });
    if (matched) return matched.name;
  }
  const parts = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1].toLowerCase() === 'skill.md') {
    return parts[parts.length - 2];
  }
  return getBaseName(rawPath);
}

/** 将常见 Playwright / 浏览器 MCP 工具名翻译为直观中文动作 */
function describeMcpAction(
  server: string,
  subTool: string,
  args: Record<string, unknown>
): { actionBadge: string; summary: string; detail?: string } {
  const isBrowser =
    server.toLowerCase().includes('playwright') ||
    server.toLowerCase().includes('chrome') ||
    server.toLowerCase().includes('browser') ||
    subTool.startsWith('browser_');
  const badge = isBrowser ? '调浏览器' : '调 MCP';

  const url = typeof args.url === 'string' ? args.url : '';
  const element = typeof args.element === 'string' ? args.element : '';
  const ref = typeof args.ref === 'string' ? args.ref : '';
  const text = typeof args.text === 'string' ? args.text : '';
  const filename = typeof args.filename === 'string' ? args.filename : '';

  switch (subTool) {
    case 'browser_navigate':
      return {
        actionBadge: badge,
        summary: url ? `打开网页 ${url}` : '打开目标网页',
        detail: url || undefined,
      };
    case 'browser_navigate_back':
      return { actionBadge: badge, summary: '浏览器返回上一页' };
    case 'browser_snapshot':
      return { actionBadge: badge, summary: '读取页面结构快照 (snapshot)' };
    case 'browser_take_screenshot':
      return {
        actionBadge: badge,
        summary: filename ? `截取页面画面 (${getBaseName(filename)})` : '截取当前页面画面',
        detail: filename || undefined,
      };
    case 'browser_click':
      return {
        actionBadge: badge,
        summary: element ? `点击「${element}」` : ref ? `点击页面元素 (${ref})` : '点击页面元素',
      };
    case 'browser_type':
      return {
        actionBadge: badge,
        summary: element
          ? `向「${element}」输入文本`
          : text
            ? `输入「${text.slice(0, 24)}」`
            : '输入页面文本',
      };
    case 'browser_fill_form':
      return { actionBadge: badge, summary: '批量填写页面表单' };
    case 'browser_console_messages':
      return { actionBadge: badge, summary: '检查浏览器控制台日志与报错' };
    case 'browser_network_requests':
    case 'browser_network_request':
      return { actionBadge: badge, summary: '检查页面网络请求' };
    case 'browser_evaluate':
      return { actionBadge: badge, summary: '在页面内执行检测脚本' };
    case 'browser_resize':
      return {
        actionBadge: badge,
        summary: `调整视口尺寸 ${args.width || '?'}×${args.height || '?'}`,
      };
    case 'browser_wait_for':
      return {
        actionBadge: badge,
        summary: text ? `等待页面出现「${text.slice(0, 20)}」` : '等待页面状态就绪',
      };
    case 'browser_hover':
      return { actionBadge: badge, summary: element ? `悬停在「${element}」` : '鼠标悬停元素' };
    case 'browser_press_key':
      return {
        actionBadge: badge,
        summary: typeof args.key === 'string' ? `按下按键 ${args.key}` : '模拟键盘按键',
      };
    case 'browser_tabs':
      return { actionBadge: badge, summary: '管理浏览器标签页' };
    case 'browser_close':
      return { actionBadge: badge, summary: '关闭浏览器页面' };
    default:
      return {
        actionBadge: badge,
        summary: subTool,
        detail: Object.keys(args).length > 0 ? JSON.stringify(args).slice(0, 120) : undefined,
      };
  }
}

/** 提取 toolResult 中的纯文本内容 */
function extractResultText(msg?: PiAgentMessage): string {
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
  }
  return '';
}

/** 从用户消息中提取干净的正文文本 */
function extractUserMessageText(msg: PiAgentMessage): string {
  const raw =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content
            .map((b) => (b.type === 'text' ? b.text : ''))
            .join('\n')
        : '';
  return raw
    .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
    .trim();
}

/** 扁平化遍历会话树中非消息的系统事件（如模型切换、思考强度切换） */
function collectTreeSystemEvents(
  nodes: PiTreeNode[]
): Array<{ type: string; detail: string; timestamp?: number }> {
  const events: Array<{ type: string; detail: string; timestamp?: number }> = [];
  const visit = (node: PiTreeNode) => {
    const e = node.entry;
    if (e.type === 'model_change') {
      const ts = Date.parse(e.timestamp);
      events.push({
        type: 'model_change',
        detail: `${e.provider || ''}/${e.modelId || ''}`.replace(/^\/|\/$/g, ''),
        timestamp: Number.isNaN(ts) ? undefined : ts,
      });
    } else if (e.type === 'thinking_level_change' && e.thinkingLevel) {
      const ts = Date.parse(e.timestamp);
      events.push({
        type: 'thinking_level_change',
        detail: `思考强度调整为 ${e.thinkingLevel}`,
        timestamp: Number.isNaN(ts) ? undefined : ts,
      });
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  for (const root of nodes) visit(root);
  return events;
}

/**
 * 核心分析函数：把 Pi 原生消息流、实时工具表、树记录与开局环境快照
 * 编译成结构化的「执行轨迹体检报告」
 */
export function buildExecutionTrace(params: {
  messages: PiAgentMessage[];
  streamingMessage: PiAgentMessage | null;
  liveTools: Record<string, LiveToolExecution>;
  tree: PiTreeNode[];
  envSnapshot: PiEnvironmentSnapshot | null;
  scope: 'current_turn' | 'full_session';
}): ExecutionTraceReport {
  const { messages, streamingMessage, liveTools, tree, envSnapshot, scope } = params;

  // 合并已落盘消息与当前流式消息（保留原始下标以便精准跳转定位）
  const combined: Array<{ msg: PiAgentMessage; origIndex: number; isStreaming: boolean }> =
    messages.map((msg, origIndex) => ({ msg, origIndex, isStreaming: false }));
  if (streamingMessage) {
    combined.push({ msg: streamingMessage, origIndex: messages.length, isStreaming: true });
  }

  // 构建 toolResult 查找表（按 toolCallId）
  const toolResultById = new Map<string, { text: string; isError: boolean }>();
  for (const m of messages) {
    if (m.role === 'toolResult' && m.toolCallId) {
      toolResultById.set(m.toolCallId, {
        text: extractResultText(m),
        isError: Boolean(m.isError),
      });
    }
  }

  // 确定分析区间：'current_turn' 仅分析最后一条用户提问之后的过程；'full_session' 分析整场会话
  let startIndex = 0;
  let turnPromptPreview: string | undefined;
  let turnStartTimestamp: number | undefined;

  if (scope === 'current_turn') {
    for (let i = combined.length - 1; i >= 0; i--) {
      if (combined[i].msg.role === 'user') {
        startIndex = i;
        turnPromptPreview = extractUserMessageText(combined[i].msg).slice(0, 60);
        turnStartTimestamp = combined[i].msg.timestamp;
        break;
      }
    }
  } else {
    const firstUser = combined.find((c) => c.msg.role === 'user');
    if (firstUser) {
      turnPromptPreview = extractUserMessageText(firstUser.msg).slice(0, 60);
    }
  }

  const scopedItems = combined.slice(startIndex);

  const steps: TraceStepItem[] = [];
  const mcpHits = new Map<string, number>();
  const skillHits = new Map<string, number>();
  const ruleHits = new Map<string, number>();
  const readFileMap = new Map<string, TraceFileEntry>();
  const modFileMap = new Map<string, TraceFileEntry>();

  let piCoreCount = 0;
  let mcpCount = 0;
  let skillCount = 0;
  let extensionCount = 0;
  let errorCount = 0;
  let thinkingCount = 0;

  const pushFile = (
    map: Map<string, TraceFileEntry>,
    rawPath: string,
    action: 'read' | 'write' | 'edit'
  ) => {
    const clean = rawPath.trim();
    if (!clean) return;
    const key = clean.replace(/\\/g, '/').toLowerCase();
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
      if (action === 'write') prev.action = 'write';
    } else {
      map.set(key, { path: clean, basename: getBaseName(clean), action, count: 1 });
    }
  };

  for (const item of scopedItems) {
    const { msg, origIndex, isStreaming } = item;

    // 1. 用户显式触发 /skill:<name>
    if (msg.role === 'user') {
      const text = extractUserMessageText(msg);
      const skillCmd = text.match(/^\/skill:([a-zA-Z0-9_-]+)/);
      if (skillCmd?.[1]) {
        const sName = skillCmd[1];
        skillHits.set(sName.toLowerCase(), (skillHits.get(sName.toLowerCase()) || 0) + 1);
        skillCount += 1;
        steps.push({
          id: `user-skill-${origIndex}`,
          stepNo: steps.length + 1,
          category: 'skill',
          actionBadge: '显式 Skill',
          sourceLabel: `Skill · ${sName}`,
          summary: `主动指令加载技能 /skill:${sName}`,
          status: 'done',
          messageIndex: origIndex,
          timestamp: msg.timestamp,
        });
      }
      continue;
    }

    // 2. 上下文压缩事件
    if (msg.role === 'compactionSummary') {
      steps.push({
        id: `compact-${origIndex}`,
        stepNo: steps.length + 1,
        category: 'system',
        actionBadge: '压缩上下文',
        sourceLabel: 'Pi 内核 · compaction',
        summary: `自动/手动压缩旧消息（压缩前约 ${msg.tokensBefore ?? '?'} tokens）`,
        detail: msg.summary?.slice(0, 120),
        status: 'info',
        messageIndex: origIndex,
        timestamp: msg.timestamp,
      });
      continue;
    }

    // 3. 用户或系统直接执行的 bashExecution
    if (msg.role === 'bashExecution') {
      const isErr = typeof msg.exitCode === 'number' && msg.exitCode !== 0;
      if (isErr) errorCount += 1;
      piCoreCount += 1;
      steps.push({
        id: `bash-exec-${origIndex}`,
        stepNo: steps.length + 1,
        category: 'pi_core',
        actionBadge: '终端命令',
        sourceLabel: 'Pi 内置 · bash',
        summary: msg.command ? `$ ${msg.command.slice(0, 64)}` : '执行终端命令',
        detail: typeof msg.exitCode === 'number' ? `exit ${msg.exitCode}` : undefined,
        status: isErr ? 'error' : 'done',
        messageIndex: origIndex,
        timestamp: msg.timestamp,
      });
      continue;
    }

    // 4. 助手回复中的 thinking 计数 + toolCall 逐步拆解
    if (msg.role === 'assistant' && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === 'thinking' && block.thinking?.trim()) {
          thinkingCount += 1;
          continue;
        }
        if (block.type !== 'toolCall') continue;

        const tc = block as PiToolCallContent;
        const args = tc.arguments || {};
        const live = liveTools[tc.id];
        const persisted = toolResultById.get(tc.id);
        const status: 'running' | 'done' | 'error' = live
          ? live.status
          : persisted
            ? persisted.isError
              ? 'error'
              : 'done'
            : isStreaming
              ? 'running'
              : 'done';

        const resultText = live?.outputText || persisted?.text || '';
        const errorSnippet =
          status === 'error'
            ? resultText.trim().split('\n')[0]?.slice(0, 140) || '工具返回错误'
            : undefined;
        if (status === 'error') errorCount += 1;

        const name = tc.name || 'unknown';
        const targetPath =
          typeof args.path === 'string'
            ? args.path
            : typeof args.file === 'string'
              ? args.file
              : '';

        // 4a. MCP 命名空间工具：mcp__<server>__<tool>
        if (name.startsWith('mcp__')) {
          const rest = name.slice('mcp__'.length);
          const sepIdx = rest.indexOf('__');
          const server = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest;
          const subTool = sepIdx >= 0 ? rest.slice(sepIdx + 2) : name;
          const desc = describeMcpAction(server, subTool, args);

          mcpHits.set(server.toLowerCase(), (mcpHits.get(server.toLowerCase()) || 0) + 1);
          mcpCount += 1;

          steps.push({
            id: tc.id || `tc-${origIndex}-${steps.length}`,
            stepNo: steps.length + 1,
            category: 'mcp',
            actionBadge: desc.actionBadge,
            sourceLabel: `MCP · ${server}`,
            summary: desc.summary,
            detail: desc.detail || `${subTool}`,
            status,
            durationMs: live?.durationMs,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          });
          continue;
        }

        // 4b. 读取 Skill 文档（read + */SKILL.md）
        if (name === 'read' && /(^|[\\/])skill\.md$/i.test(targetPath)) {
          const skillName = extractSkillNameFromPath(targetPath, envSnapshot);
          skillHits.set(skillName.toLowerCase(), (skillHits.get(skillName.toLowerCase()) || 0) + 1);
          skillCount += 1;
          pushFile(readFileMap, targetPath, 'read');

          steps.push({
            id: tc.id || `tc-${origIndex}-${steps.length}`,
            stepNo: steps.length + 1,
            category: 'skill',
            actionBadge: '读 Skill',
            sourceLabel: `Skill · ${skillName}`,
            summary: `查阅技能说明书 ${skillName}`,
            detail: targetPath,
            status,
            durationMs: live?.durationMs,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          });
          continue;
        }

        // 4c. 读取规则文件（read + AGENTS.md / CLAUDE.md / .agents/rules/*）
        if (
          name === 'read' &&
          (/(^|[\\/])(agents|claude)\.md$/i.test(targetPath) ||
            /[\\/]\.agents[\\/]rules[\\/]/i.test(targetPath))
        ) {
          const base = getBaseName(targetPath);
          ruleHits.set(base.toLowerCase(), (ruleHits.get(base.toLowerCase()) || 0) + 1);
          piCoreCount += 1;
          pushFile(readFileMap, targetPath, 'read');

          steps.push({
            id: tc.id || `tc-${origIndex}-${steps.length}`,
            stepNo: steps.length + 1,
            category: 'rule',
            actionBadge: '读规则',
            sourceLabel: `Pi 内置 · read`,
            summary: `主动查阅规则文件 ${base}`,
            detail: targetPath,
            status,
            durationMs: live?.durationMs,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          });
          continue;
        }

        // 4d. Pi 内置动态工具发现与脚本连招（tool_search / codemode）
        if (name === 'tool_search') {
          const query =
            typeof args.query === 'string'
              ? args.query
              : typeof args.pattern === 'string'
                ? args.pattern
                : '';
          piCoreCount += 1;
          steps.push({
            id: tc.id || `tc-${origIndex}-${steps.length}`,
            stepNo: steps.length + 1,
            category: 'pi_core',
            actionBadge: '检索工具',
            sourceLabel: 'Pi 内置 · tool_search',
            summary: query ? `从工具抽屉检索「${query}」` : '按需检索延迟加载的工具',
            detail: resultText ? resultText.slice(0, 100) : undefined,
            status,
            durationMs: live?.durationMs,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          });
          continue;
        }

        if (name === 'codemode') {
          const code = typeof args.code === 'string' ? args.code : '';
          // 检测 codemode 脚本里是否调用了已配置的 MCP 命名空间
          if (envSnapshot?.mcpServers && code) {
            for (const srv of envSnapshot.mcpServers) {
              if (
                code.includes(`mcp__${srv.name}`) ||
                code.includes(`"${srv.name}"`) ||
                code.includes(`'${srv.name}'`)
              ) {
                mcpHits.set(srv.name.toLowerCase(), (mcpHits.get(srv.name.toLowerCase()) || 0) + 1);
              }
            }
          }
          piCoreCount += 1;
          steps.push({
            id: tc.id || `tc-${origIndex}-${steps.length}`,
            stepNo: steps.length + 1,
            category: 'pi_core',
            actionBadge: '脚本连招',
            sourceLabel: 'Pi 内置 · codemode',
            summary: '执行多工具组合脚本',
            detail: code ? code.trim().split('\n')[0]?.slice(0, 90) : undefined,
            status,
            durationMs: live?.durationMs,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          });
          continue;
        }

        // 4e. Pi 内置核心文件与命令工具（read / write / edit / bash / grep / find / ls）
        if (PI_CORE_TOOLS.has(name)) {
          piCoreCount += 1;
          let actionBadge = '内置工具';
          let summary = name;
          let detail: string | undefined;

          if (name === 'read') {
            actionBadge = '读文件';
            const rangeHint =
              args.offset || args.limit
                ? `（第 ${args.offset || 1} 行起${args.limit ? `，共 ${args.limit} 行` : ''}）`
                : '';
            summary = targetPath ? `读取 ${getBaseName(targetPath)}${rangeHint}` : '读取文件内容';
            detail = targetPath || undefined;
            if (targetPath) pushFile(readFileMap, targetPath, 'read');
          } else if (name === 'write') {
            actionBadge = '写文件';
            summary = targetPath ? `创建/写入 ${getBaseName(targetPath)}` : '写入文件';
            detail = targetPath || undefined;
            if (targetPath) pushFile(modFileMap, targetPath, 'write');
          } else if (name === 'edit') {
            actionBadge = '改代码';
            summary = targetPath ? `精准修改 ${getBaseName(targetPath)}` : '编辑文件内容';
            detail = targetPath || undefined;
            if (targetPath) pushFile(modFileMap, targetPath, 'edit');
          } else if (name === 'bash') {
            actionBadge = '跑命令';
            const cmd = typeof args.command === 'string' ? args.command.trim() : '';
            summary = cmd ? `$ ${cmd.slice(0, 68)}` : '执行 Shell 命令';
            detail = cmd.length > 68 ? cmd : undefined;
          } else if (name === 'grep' || name === 'find' || name === 'ls') {
            actionBadge = '查目录';
            const q =
              typeof args.pattern === 'string'
                ? args.pattern
                : typeof args.query === 'string'
                  ? args.query
                  : targetPath;
            summary = q ? `${name}: ${q.slice(0, 56)}` : `检索工作区 (${name})`;
            detail = targetPath || undefined;
          } else {
            actionBadge = '读资源';
            summary = name;
          }

          steps.push({
            id: tc.id || `tc-${origIndex}-${steps.length}`,
            stepNo: steps.length + 1,
            category: 'pi_core',
            actionBadge,
            sourceLabel: `Pi 内置 · ${name}`,
            summary,
            detail,
            status,
            durationMs: live?.durationMs,
            errorSnippet,
            messageIndex: origIndex,
            toolCallId: tc.id,
            timestamp: msg.timestamp,
          });
          continue;
        }

        // 4f. 第三方 Pi Extension 注册的自定义工具
        extensionCount += 1;
        steps.push({
          id: tc.id || `tc-${origIndex}-${steps.length}`,
          stepNo: steps.length + 1,
          category: 'extension',
          actionBadge: '扩展工具',
          sourceLabel: `扩展 · ${name}`,
          summary: `调用自定义工具 ${name}`,
          detail: Object.keys(args).length > 0 ? JSON.stringify(args).slice(0, 100) : undefined,
          status,
          durationMs: live?.durationMs,
          errorSnippet,
          messageIndex: origIndex,
          toolCallId: tc.id,
          timestamp: msg.timestamp,
        });
      }
    }
  }

  // 5. 补充会话树中的系统切换事件（如模型切换）
  if (tree.length > 0) {
    const sysEvents = collectTreeSystemEvents(tree);
    for (let i = 0; i < sysEvents.length; i++) {
      const ev = sysEvents[i];
      if (
        scope === 'current_turn' &&
        turnStartTimestamp &&
        ev.timestamp &&
        ev.timestamp < turnStartTimestamp
      ) {
        continue;
      }
      // 跳过初始创建会话时的第一条默认 model_change，减少无意义噪音
      if (i === 0 && ev.type === 'model_change' && scope === 'full_session') {
        continue;
      }
      steps.push({
        id: `tree-sys-${ev.type}-${i}`,
        stepNo: steps.length + 1,
        category: 'system',
        actionBadge: ev.type === 'model_change' ? '切模型' : '调思考',
        sourceLabel: 'Pi 会话状态',
        summary: ev.type === 'model_change' ? `切换模型为 ${ev.detail}` : ev.detail,
        status: 'info',
        timestamp: ev.timestamp,
      });
    }
  }

  // 重新规整步号
  steps.forEach((s, idx) => {
    s.stepNo = idx + 1;
  });

  // 6. 构建“能力点亮体检卡”：对比开局待命能力 vs 实际点亮调用
  const capabilities: CapabilityCheckItem[] = [];
  const seenMcp = new Set<string>();
  const seenSkill = new Set<string>();

  if (envSnapshot) {
    for (const srv of envSnapshot.mcpServers) {
      const key = srv.name.toLowerCase();
      seenMcp.add(key);
      const hits = mcpHits.get(key) || 0;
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
      seenSkill.add(key);
      const hits = skillHits.get(key) || 0;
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
      const baseKey = getBaseName(rf.filePath).toLowerCase();
      const hits = ruleHits.get(baseKey) || 0;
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

  // 补录运行时出现但不在快照里的 MCP / Skill（例如扩展动态注册）
  for (const [mcpKey, hits] of mcpHits.entries()) {
    if (!seenMcp.has(mcpKey)) {
      capabilities.push({
        id: `mcp-rt:${mcpKey}`,
        kind: 'mcp',
        name: mcpKey,
        status: 'hit',
        hitCount: hits,
        meta: '动态',
      });
    }
  }
  for (const [skillKey, hits] of skillHits.entries()) {
    if (!seenSkill.has(skillKey)) {
      capabilities.push({
        id: `skill-rt:${skillKey}`,
        kind: 'skill',
        name: skillKey,
        status: 'hit',
        hitCount: hits,
        meta: '读取',
      });
    }
  }

  return {
    steps,
    counts: {
      total: steps.length,
      piCore: piCoreCount,
      mcp: mcpCount,
      skill: skillCount,
      extension: extensionCount,
      errors: errorCount,
    },
    capabilities,
    readFiles: Array.from(readFileMap.values()),
    modifiedFiles: Array.from(modFileMap.values()),
    thinkingCount,
    turnPromptPreview,
  };
}
