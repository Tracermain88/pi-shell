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
 *   2. 每次模式变化通过官方 `ctx.ui.setStatus("pi-shell-mode", mode)` 同步给前端胶囊状态。
 * ============================================================
 */
import path from "path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type SafetyMode = "auto" | "guard" | "plan";

export const PLAN_APPROVAL_MARKER = "__PI_SHELL_PLAN_APPROVAL__";

const WRITE_TOOLS = new Set(["edit", "write", "bash", "powershell"]);

/** 只读规划模式下保留的安全工具白名单 */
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
  "tool_search",
]);

/** 安全护栏模式下触发人工确认的高危终端命令正则 */
const DANGEROUS_COMMAND_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\brm\s+-[^\n]*r[^\n]*f|\brm\s+-[^\n]*f[^\n]*r/i, label: "强制递归删除文件 (rm -rf)" },
  { re: /\bremove-item\b[^\n]*-recurse[^\n]*-force|\bremove-item\b[^\n]*-force[^\n]*-recurse/i, label: "PowerShell 强制递归删除" },
  { re: /\b(?:del|erase)\s+\/[sfq]/i, label: "Windows 批量静默删除 (del)" },
  { re: /\b(?:rd|rmdir)\s+\/s/i, label: "Windows 递归删除目录 (rmdir /s)" },
  { re: /\bgit\s+reset\s+--hard\b/i, label: "硬重置 Git 工作区 (git reset --hard)" },
  { re: /\bgit\s+clean\s+-[^\n]*f/i, label: "强制清空未跟踪文件 (git clean -f)" },
  { re: /\bgit\s+push\b[^\n]*(?:--force|-f)\b/i, label: "强制覆盖远程分支 (git push --force)" },
  { re: /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/i, label: "破坏性数据库删除语句" },
  { re: /\b(?:shutdown|reboot|format\s+[a-z]:|reg\s+delete)\b/i, label: "高危系统级命令" },
];

function detectDangerousCommand(cmd: string): string | null {
  for (const item of DANGEROUS_COMMAND_PATTERNS) {
    if (item.re.test(cmd)) return item.label;
  }
  return null;
}

function isPathOutsideWorkspace(cwd: string, rawTargetPath: string): boolean {
  if (!cwd || !rawTargetPath) return false;
  const resolvedCwd = path.resolve(cwd);
  const resolvedTarget = path.isAbsolute(rawTargetPath)
    ? path.resolve(rawTargetPath)
    : path.resolve(resolvedCwd, rawTargetPath);
  const rel = path.relative(resolvedCwd, resolvedTarget);
  return rel.startsWith("..") || path.isAbsolute(rel);
}

export default function (pi: ExtensionAPI) {
  // 子代理内部不重复拦截与弹窗
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  let currentMode: SafetyMode = "auto";
  let modeBeforePlan: "auto" | "guard" = "auto";
  let savedFullTools: string[] | null = null;

  const applyMode = (nextMode: SafetyMode, ctx?: { ui?: { setStatus: (k: string, t?: string) => void } }) => {
    const prevMode = currentMode;
    if (nextMode === "plan" && prevMode !== "plan") {
      modeBeforePlan = prevMode === "guard" ? "guard" : "auto";
      savedFullTools = pi.getActiveTools();
      const allNames = pi.getAllTools().map((t) => t.name);
      const readonlySet = allNames.filter(
        (name) => READONLY_ALLOWED_TOOLS.has(name) && !WRITE_TOOLS.has(name)
      );
      if (readonlySet.length > 0) {
        pi.setActiveTools(readonlySet);
      }
    } else if (prevMode === "plan" && nextMode !== "plan") {
      if (savedFullTools && savedFullTools.length > 0) {
        pi.setActiveTools(savedFullTools);
      } else {
        const allNames = pi.getAllTools().map((t) => t.name);
        pi.setActiveTools(allNames);
      }
      savedFullTools = null;
    }

    currentMode = nextMode;
    ctx?.ui?.setStatus("pi-shell-mode", currentMode);
  };

  // 会话就绪时主动向前端广播当前模式，保持胶囊同步
  pi.on("session_start", (_event, ctx) => {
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

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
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
          JSON.stringify({ title, summary, steps })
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
      const ok = await ctx.ui.confirm(`批准执行方案「${title}」？`, preview);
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

    // Plan 模式双保险：绝对禁止任何写入/终端执行工具
    if (currentMode === "plan" && WRITE_TOOLS.has(toolName)) {
      return {
        block: true,
        reason: "当前处于「只读规划模式 (Plan)」，禁止修改文件或执行命令。请完成调研后调用 submit_plan 请用户批准。",
      };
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
          `AI 请求执行高危命令，请确认是否放行：\n\n$ ${cmd}`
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
          `AI 请求修改当前工作区之外的文件：\n${targetPath}\n\n当前工作区：${ctx.cwd}\n确认允许写入吗？`
        );
        if (!ok) {
          return { block: true, reason: "用户已拒绝修改当前工作区之外的文件" };
        }
      }
    }
  });
}
