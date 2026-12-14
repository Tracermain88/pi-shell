/**
 * ============================================================
 * 【模块说明】Pi 原生「只读规划模式 (Plan) + 高危操作安全护栏」扩展（extensions/safety-and-plan.ts）
 * 【对标能力】Claude Code `EnterPlanMode / ExitPlanMode` · Cline Plan/Act · OpenCode `Shift+Tab`
 * 【核心机制（100% 官方 ExtensionAPI，零私改 System Prompt）】
 *   1. 三档运行安全模式（通过原生 `/mode auto | guard | plan` 指令瞬时无 Token 切换）：
 *      - `auto`（默认全自动）：100% 保持原版 Pi 无摩擦执行体验；
 *      - `guard`（安全护栏）：拦截高危终端命令（如 `rm -rf`、`git reset --hard`、`git push -f`、
 *        `DROP TABLE` 等）以及越出当前工作区目录的写入操作，通过原生 `ctx.ui.confirm` 弹窗经你批准后放行；
 *      - `plan`（只读规划）：调用官方 `pi.setActiveTools()` 从工具层物理锁定为只读工具集，
 *        模型调研完成后调用 `submit_plan` 提交结构化实施蓝图，你点「批准并开始执行」后自动解锁完整工具继续干活！
 *   2. 每次模式变化通过 `pi.appendEntry` 随会话分支持久化，并通过 `ctx.ui.setStatus("pi-shell-mode", mode)` 同步前端胶囊。
 * ============================================================
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type SafetyMode = "auto" | "guard" | "plan";

export const PLAN_APPROVAL_MARKER = "__PI_SHELL_PLAN_APPROVAL__";
const MODE_STATE_ENTRY_TYPE = "pi-shell-mode";

const WRITE_TOOLS = new Set(["edit", "write", "bash", "powershell"]);
const CORE_BUILTIN_TOOLS = new Set([
  "read",
  "bash",
  "powershell",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
]);

/** 只读规划模式下严格允许的工具白名单（移除 tool_search 以封堵动态挂载可写 MCP 工具逃逸） */
const READONLY_ALLOWED_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "web_search",
  "web_fetch",
  "run_subagent",
  "ask_question",
  "update_steps",
  "submit_plan",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

/** 安全护栏模式下触发人工确认的高危终端命令正则（严格约束选项 token 边界，消除文件名含 r/f 误报） */
const DANGEROUS_COMMAND_PATTERNS: Array<{ re: RegExp; label: string }> = [
  {
    re: /\brm\b(?=[^;&|\n]*\s(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive)(?=\s|$|[;&|]))(?=[^;&|\n]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\s|$|[;&|]))/i,
    label: "强制递归删除文件 (rm -rf)",
  },
  {
    re: /\b(?:remove-item|ri|rm|rmdir|rd|del|erase)\b(?=[^;&|\n]*\s-(?:recurse|r)\b)(?=[^;&|\n]*\s-(?:force|fo)\b)/i,
    label: "PowerShell 强制递归删除",
  },
  {
    re: /\b(?:del|erase)\b[^;&|\n]*\s\/[a-zA-Z]*[sfq][a-zA-Z]*(?=\s|$|[;&|])/i,
    label: "Windows 批量静默删除 (del)",
  },
  {
    re: /\b(?:rd|rmdir)\b[^;&|\n]*\s\/[a-zA-Z]*s[a-zA-Z]*(?=\s|$|[;&|])/i,
    label: "Windows 递归删除目录 (rmdir /s)",
  },
  { re: /\bgit\s+reset\s+--hard\b/i, label: "硬重置 Git 工作区 (git reset --hard)" },
  {
    re: /\bgit\s+clean\b[^;&|\n]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=\s|$|[;&|])/i,
    label: "强制清空未跟踪文件 (git clean -f)",
  },
  { re: /\bgit\s+push\b[^;&|\n]*\s(?:--force(?:-with-lease)?|-f)\b/i, label: "强制覆盖远程分支 (git push --force)" },
  { re: /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i, label: "破坏性数据库删除语句" },
  { re: /\b(?:shutdown|reboot|format\s+[a-z]:|reg\s+delete)\b/i, label: "高危系统级命令" },
];

const UNICODE_SPACES_RE = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

export function detectDangerousCommand(cmd: string): string | null {
  for (const item of DANGEROUS_COMMAND_PATTERNS) {
    if (item.re.test(cmd)) return item.label;
  }
  return null;
}

/** 对齐 Pi 内核 path-utils.js / paths.js 的路径归一化（处理 @ 前缀、~ 主目录、file:// 与 Git Bash /d/... 盘符） */
function normalizeTargetPathLikePi(rawInput: string): string {
  let normalized = rawInput.replace(UNICODE_SPACES_RE, " ").trim();
  if (normalized.startsWith("@")) {
    normalized = normalized.slice(1);
  }
  if (/^file:\/\//i.test(normalized)) {
    try {
      return fileURLToPath(normalized);
    } catch {
      // 回退普通路径解析
    }
  }
  if (process.platform === "win32" && normalized.startsWith("/") && !normalized.startsWith("//") && !normalized.includes("\\")) {
    const m = normalized.match(/^\/(?:(?:mnt|cygdrive)\/)?([a-z])(?:\/(.*))?$/i);
    if (m) {
      const suffix = (m[2] || "").replace(/\//g, "\\");
      normalized = `${m[1].toUpperCase()}:\\${suffix}`;
    }
  }
  const home = os.homedir();
  if (normalized === "~") {
    return home;
  }
  if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) {
    return path.join(home, normalized.slice(2));
  }
  return normalized;
}

/** 解析路径（或其最近已存在祖先目录）的真实物理路径，防止目录软链或 Windows Junction 越界逃逸 */
function resolveRealPathWithMissingTail(absPath: string): string {
  const resolved = path.resolve(absPath);
  const tailSegments: string[] = [];
  let current = resolved;

  while (true) {
    try {
      if (fs.existsSync(current)) {
        const realExisting = fs.realpathSync(current);
        return tailSegments.length > 0
          ? path.join(realExisting, ...tailSegments.reverse())
          : realExisting;
      }
    } catch {
      // 继续向上回溯父目录
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return resolved;
    }
    tailSegments.push(path.basename(current));
    current = parent;
  }
}

export function isPathOutsideWorkspace(cwd: string, rawTargetPath: string): boolean {
  if (!cwd || !rawTargetPath || !rawTargetPath.trim()) return false;
  const normalizedCwd = normalizeTargetPathLikePi(cwd);
  const normalizedTarget = normalizeTargetPathLikePi(rawTargetPath);
  if (!normalizedTarget) return false;

  const absCwd = path.resolve(normalizedCwd);
  const absTarget = path.isAbsolute(normalizedTarget)
    ? path.resolve(normalizedTarget)
    : path.resolve(absCwd, normalizedTarget);

  const realCwd = resolveRealPathWithMissingTail(absCwd);
  const realTarget = resolveRealPathWithMissingTail(absTarget);

  const rel = path.relative(realCwd, realTarget);
  if (!rel) return false;
  return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

interface PersistedModeState {
  mode?: SafetyMode;
  modeBeforePlan?: "auto" | "guard";
  savedFullTools?: string[] | null;
}

export default function (pi: ExtensionAPI) {
  // 子代理内部不重复拦截与弹窗
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  let currentMode: SafetyMode = "auto";
  let modeBeforePlan: "auto" | "guard" = "auto";
  let savedFullTools: string[] | null = null;

  /** 构造完整可写默认工具集兜底，确保任何历史残缺快照或重开会话绝不会永久丢失写/命令工具（同时尊重会话级 --exclude-tools） */
  const buildFallbackFullTools = (): string[] => {
    const excludedSet = new Set(
      String(process.env.PI_SHELL_EXCLUDED_TOOLS || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const isExcluded = (toolName: string) => {
      if (excludedSet.has(toolName)) return true;
      for (const pat of excludedSet) {
        if (pat.endsWith("*") && toolName.startsWith(pat.slice(0, -1))) return true;
      }
      return false;
    };

    const rawDefault = pi.getSettings()?.defaultTools;
    const usePowerShell =
      Array.isArray(rawDefault) &&
      rawDefault.some((t) => t === "powershell" || t === "+powershell") &&
      !rawDefault.includes("bash");
    const baseBuiltins = ["read", usePowerShell ? "powershell" : "bash", "edit", "write"];

    const allTools = pi.getAllTools();
    const hasDeferred = allTools.some((t) => t.exposure === "deferred" && !isExcluded(t.name));
    const extDirect = allTools
      .filter((t) => {
        if (isExcluded(t.name)) return false;
        if (CORE_BUILTIN_TOOLS.has(t.name)) return false;
        if (t.name === "codemode") return false;
        if (t.name === "tool_search") return hasDeferred;
        return !t.exposure || t.exposure === "direct";
      })
      .map((t) => t.name);

    const active = pi.getActiveTools().filter((name) => !isExcluded(name));
    return Array.from(new Set([...baseBuiltins, ...active, ...extDirect]));
  };

  const hasAnyWriteTool = (tools: string[] | null | undefined): tools is string[] => {
    return Array.isArray(tools) && tools.some((name) => WRITE_TOOLS.has(name));
  };

  const lockToReadonlyTools = () => {
    const allNames = pi.getAllTools().map((t) => t.name);
    const readonlySet = allNames.filter(
      (name) => READONLY_ALLOWED_TOOLS.has(name) && !WRITE_TOOLS.has(name)
    );
    if (readonlySet.length > 0) {
      pi.setActiveTools(readonlySet);
    }
  };

  const restoreWritableTools = () => {
    const targetTools = hasAnyWriteTool(savedFullTools)
      ? savedFullTools
      : buildFallbackFullTools();
    if (targetTools.length > 0) {
      pi.setActiveTools(targetTools);
    }
    savedFullTools = null;
  };

  const persistModeState = () => {
    try {
      pi.appendEntry<PersistedModeState>(MODE_STATE_ENTRY_TYPE, {
        mode: currentMode,
        modeBeforePlan,
        savedFullTools,
      });
    } catch {
      // 内存态或只读会话树下忽略持久化异常
    }
  };

  const applyMode = (
    nextMode: SafetyMode,
    ctx?: { ui?: { setStatus: (k: string, t?: string) => void } },
    opts?: { persist?: boolean }
  ) => {
    const prevMode = currentMode;
    if (nextMode === "plan") {
      if (prevMode !== "plan") {
        modeBeforePlan = prevMode === "guard" ? "guard" : "auto";
        const activeNow = pi.getActiveTools();
        savedFullTools = hasAnyWriteTool(activeNow) ? activeNow : buildFallbackFullTools();
      } else if (!hasAnyWriteTool(savedFullTools)) {
        savedFullTools = buildFallbackFullTools();
      }
      lockToReadonlyTools();
    } else {
      if (prevMode === "plan" || !hasAnyWriteTool(pi.getActiveTools())) {
        restoreWritableTools();
      }
    }

    currentMode = nextMode;
    if (opts?.persist !== false) {
      persistModeState();
    }
    ctx?.ui?.setStatus("pi-shell-mode", currentMode);
  };

  // 会话就绪/重开/分叉恢复时，从当前会话分支还原模式与工具状态，杜绝 _restoreToolsFromTranscript 只读死锁
  pi.on("session_start", (_event, ctx) => {
    let restored: PersistedModeState | null = null;
    try {
      const branch = ctx.sessionManager.getBranch();
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i] as { type?: string; customType?: string; data?: PersistedModeState };
        if (entry?.type === "custom" && entry.customType === MODE_STATE_ENTRY_TYPE && entry.data) {
          restored = entry.data;
          break;
        }
      }
    } catch {
      restored = null;
    }

    if (restored && (restored.mode === "auto" || restored.mode === "guard" || restored.mode === "plan")) {
      modeBeforePlan = restored.modeBeforePlan === "guard" ? "guard" : "auto";
      savedFullTools = Array.isArray(restored.savedFullTools) ? restored.savedFullTools : null;
      applyMode(restored.mode, ctx, { persist: false });
      return;
    }

    // 读取新会话默认安全权限偏好（由 Pi Shell 「设置 → 会话偏好」透传，历史会话分支记录优先级始终更高）
    const envDefaultRaw = String(process.env.PI_SHELL_DEFAULT_MODE || "auto").trim().toLowerCase();
    const envDefaultMode: SafetyMode =
      envDefaultRaw === "guard" || envDefaultRaw === "plan" ? envDefaultRaw : "auto";

    if (envDefaultMode === "plan") {
      currentMode = "auto";
      modeBeforePlan = "auto";
      savedFullTools = null;
      applyMode("plan", ctx, { persist: false });
      return;
    }

    currentMode = envDefaultMode;
    modeBeforePlan = envDefaultMode === "guard" ? "guard" : "auto";
    savedFullTools = null;
    // 自愈兜底：若旧版会话在 Plan 模式下落盘了只读工具集但未记录 custom entry，自动恢复完整读写工具
    if (!hasAnyWriteTool(pi.getActiveTools())) {
      restoreWritableTools();
    }
    ctx.ui.setStatus("pi-shell-mode", currentMode);
  });

  // 1. 注册原生 /mode 指令（桌面端胶囊点击或用户手打 `/mode plan` 均可零 Token 瞬时切换）
  pi.registerCommand("mode", {
    description: "切换运行安全模式：auto（全自动）| guard（高危操作确认）| plan（只读规划审批）",
    handler: async (args, ctx) => {
      const arg = (args || "").trim().toLowerCase();
      if (arg === "auto" || arg === "guard" || arg === "plan") {
        applyMode(arg, ctx);
        const labelMap: Record<SafetyMode, string> = {
          auto: "已切换为「全自动」模式（原版 Pi 全工具可用）",
          guard: "已切换为「安全护栏」模式（高危命令与跨目录写入需你确认）",
          plan: "已切换为「只读规划 (Plan)」模式（锁定只读工具，审批方案后再动手）",
        };
        ctx.ui.notify(labelMap[arg], "info");
        return;
      }
      ctx.ui.notify(`当前运行模式：${currentMode}（用法：/mode auto | guard | plan）`, "info");
    },
  });

  // 2. 注册 `submit_plan` 工具：在只读规划模式下提交方案审批卡片，用户点「批准」后自动解锁写工具！
  pi.registerTool({
    name: "submit_plan",
    label: "Submit Implementation Plan",
    description:
      "当你处于「只读规划模式 (Plan)」完成代码调研与方案设计后，调用此工具向用户展示结构化实施计划卡片请求批准。用户点击「批准并开始执行」后，系统会自动为你解锁文件修改与命令执行权限。",
    promptSnippet: "Submit a structured implementation plan for user approval to exit read-only Plan Mode",
    promptGuidelines: [
      "When operating in read-only Plan Mode without write/edit/bash tools, call submit_plan once you finish researching so the user can review and approve execution.",
    ],
    parameters: Type.Object({
      title: Type.String({ description: "方案标题（简短明了，如「重构登录认证与刷新逻辑」）" }),
      summary: Type.String({ description: "核心设计思路、涉及的关键文件与风险说明（2~5 句话）" }),
      steps: Type.Array(Type.String(), {
        description: "清晰有序的实施步骤列表（3~8 条）",
        minItems: 1,
        maxItems: 12,
      }),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const title = String(params.title || "实施方案").trim();
      const summary = String(params.summary || "").trim();
      const steps = (params.steps || []).map((s) => String(s || "").trim()).filter(Boolean);

      if (!ctx.hasUI) {
        applyMode(modeBeforePlan, ctx);
        return {
          content: [{ type: "text", text: "无交互环境，已自动批准方案并解锁写入权限，请开始执行。" }],
          details: { approved: true, title, steps },
        };
      }

      if (ctx.mode === "rpc") {
        const raw = await ctx.ui.input(
          PLAN_APPROVAL_MARKER,
          JSON.stringify({ title, summary, steps }),
          { signal }
        );
        if (!raw || !raw.trim()) {
          return {
            content: [{ type: "text", text: "用户暂未批准执行，请保持只读规划模式等待进一步指令。" }],
            details: { approved: false, title, steps },
          };
        }
        try {
          const parsed = JSON.parse(raw) as { approved?: boolean; feedback?: string };
          if (parsed.approved) {
            applyMode(modeBeforePlan, ctx);
            return {
              content: [
                {
                  type: "text",
                  text: `用户已批准方案「${title}」，已自动退出只读规划模式并恢复全部读写与命令工具${parsed.feedback ? `。用户补充意见：${parsed.feedback}` : "。请立即按计划开始实施。"}`,
                },
              ],
              details: { approved: true, title, steps, feedback: parsed.feedback },
            };
          }
          return {
            content: [
              {
                type: "text",
                text: `用户要求先调整方案（仍保持只读规划模式）${parsed.feedback ? `，修改意见：${parsed.feedback}` : "，请继续沟通并完善方案"}。`,
              },
            ],
            details: { approved: false, title, steps, feedback: parsed.feedback },
          };
        } catch {
          return {
            content: [{ type: "text", text: `用户反馈：${raw}` }],
            details: { approved: false, title, steps },
          };
        }
      }

      // 纯终端 TUI 降级确认
      const preview = `${summary}\n\n步骤：\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;
      const ok = await ctx.ui.confirm(`批准执行方案「${title}」？`, preview, { signal });
      if (ok) {
        applyMode(modeBeforePlan, ctx);
        return {
          content: [{ type: "text", text: `用户已批准方案「${title}」，已解锁读写工具，请开始执行。` }],
          details: { approved: true, title, steps },
        };
      }
      return {
        content: [{ type: "text", text: "用户未批准方案，保持只读规划模式。" }],
        details: { approved: false, title, steps },
      };
    },
  });

  // 3. 官方 `tool_call` 前置安全拦截器
  pi.on("tool_call", async (event, ctx) => {
    const toolName = String(event.toolName || "");

    // Plan 模式严格白名单拦截：禁止一切不在只读白名单内的工具（含可写 MCP / 浏览器操控 / 终端与文件修改）
    // 仅 plan 模式且非白名单工具时，才按标准 Pi 元数据被动检查只读 model-only 回放工具（auto/guard 0 扫描开销）
    if (currentMode === "plan" && !READONLY_ALLOWED_TOOLS.has(toolName)) {
      const toolMeta = pi.getAllTools().find((t) => t.name === toolName);
      const isReadOnlyModelOnlyTool =
        toolMeta?.exposure === "model-only" &&
        toolMeta?.annotations?.readOnlyHint === true &&
        toolMeta?.annotations?.destructiveHint === false;
      if (!isReadOnlyModelOnlyTool) {
        return {
          block: true,
          reason: `当前处于「只读规划模式 (Plan)」，禁止调用非只读工具（${toolName}）。请完成调研后调用 submit_plan 请用户批准。`,
        };
      }
    }

    if (currentMode !== "guard" || !ctx.hasUI) {
      return;
    }

    const input = (event.input || {}) as Record<string, unknown>;

    // 安全护栏 A：拦截高危命令
    if (toolName === "bash" || toolName === "powershell") {
      const cmd = String(input.command || "");
      const dangerLabel = detectDangerousCommand(cmd);
      if (dangerLabel) {
        const ok = await ctx.ui.confirm(
          `安全护栏 · ${dangerLabel}`,
          `AI 请求执行高危命令，请确认是否放行：\n\n$ ${cmd}`,
          { signal: ctx.signal }
        );
        if (!ok) {
          return { block: true, reason: `用户已拒绝执行高危命令（${dangerLabel}）` };
        }
      }
      return;
    }

    // 安全护栏 B：拦截修改当前工作区以外的文件
    if (toolName === "write" || toolName === "edit") {
      const targetPath = String(input.path || input.file_path || "");
      if (targetPath && isPathOutsideWorkspace(ctx.cwd, targetPath)) {
        const ok = await ctx.ui.confirm(
          "安全护栏 · 跨工作区写入确认",
          `AI 请求修改当前工作区之外的文件：\n${targetPath}\n\n当前工作区：${ctx.cwd}\n确认允许写入吗？`,
          { signal: ctx.signal }
        );
        if (!ok) {
          return { block: true, reason: "用户已拒绝修改当前工作区之外的文件" };
        }
      }
    }
  });
}
