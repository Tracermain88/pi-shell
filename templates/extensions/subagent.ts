/**
 * ============================================================
 * 【模块说明】Pi 原生独立只读子代理扩展（extensions/subagent.ts）
 * 【对标能力】Antigravity `invoke_subagent` / Claude Code `Agent` / Cursor Subagents
 * 【核心机制】
 *   1. 当需要大规模排查仓库、批量读文件或独立代码审查时，主模型可调用 `run_subagent`；
 *   2. 拉起一个全新的隔离原生 Pi 子进程（`--mode json --no-session --no-mcp --no-skills --no-prompt-templates --tools read,grep,find,ls`），
 *      始终以 `shell: false` + `stdin` 管道安全传入多行 Prompt（彻底免疫 cmd.exe 换行截断与命令注入），
 *      在独立干净上下文完成调研，仅把精炼最终结论返还给主模型，保护主对话上下文与 Prompt 缓存命中率！
 *   3. 严格设置 `PI_SUBAGENT_DEPTH=1` 阻止子代理递归套娃，精准识别 JSON 模式 `stopReason: "error"` 报错，
 *      并通过 `pi.appendUsage()` 将子代理 Token 消耗如实记入当前会话统计。
 * ============================================================
 */
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { StringDecoder } from "string_decoder";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** 解析本机 Pi 可执行入口（100% `shell: false`，彻底杜绝 Windows `cmd.exe` 多行参数截断与命令注入） */
export function resolvePiCliEntry(): { command: string; prefixArgs: string[] } {
  // 1. 优先复用当前运行中的 Pi cli.js
  const argvEntry = process.argv[1] || "";
  if (argvEntry && /\.(?:c|m)?js$/i.test(argvEntry) && fs.existsSync(argvEntry)) {
    return { command: process.execPath, prefixArgs: [argvEntry] };
  }

  // 2. 检查 D 盘便携全局目录
  const dBundle =
    "D:\\aiwork\\dev-env\\npm-global\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js";
  if (fs.existsSync(dBundle)) {
    return { command: process.execPath, prefixArgs: [dBundle] };
  }

  // 3. 扫描 PATH：在 Windows 下直接解析 pi.cmd 同级 node_modules 中的 cli.js 或独立二进制 pi.exe
  const rawPath = process.env.Path || process.env.PATH || "";
  const pathDirs = rawPath
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter(Boolean);

  for (const dir of pathDirs) {
    const npmBundle = path.join(
      dir,
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js"
    );
    if (fs.existsSync(npmBundle)) {
      return { command: process.execPath, prefixArgs: [npmBundle] };
    }

    if (process.platform === "win32") {
      const cmdWrapper = path.join(dir, "pi.cmd");
      if (fs.existsSync(cmdWrapper)) {
        try {
          const cmdContent = fs.readFileSync(cmdWrapper, "utf8");
          const m = cmdContent.match(/["']?([^"'\r\n]*?pi-coding-agent[\\/][^\r\n"']*?cli\.js)["']?/i);
          if (m?.[1]) {
            const relPart = m[1].replace(/^%~dp0[\\/]?/i, "").replace(/^\$basedir[\\/]?/i, "");
            const candidate = path.isAbsolute(relPart) ? relPart : path.resolve(dir, relPart);
            if (fs.existsSync(candidate)) {
              return { command: process.execPath, prefixArgs: [candidate] };
            }
          }
        } catch {
          // 继续尝试其他候选
        }
      }

      const exeCandidate = path.join(dir, "pi.exe");
      if (fs.existsSync(exeCandidate)) {
        return { command: exeCandidate, prefixArgs: [] };
      }
    } else {
      const posixBin = path.join(dir, "pi");
      if (fs.existsSync(posixBin)) {
        return { command: posixBin, prefixArgs: [] };
      }
    }
  }

  return { command: process.platform === "win32" ? "pi.exe" : "pi", prefixArgs: [] };
}

function killProcessTree(pid?: number): void {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      k.on("error", () => {});
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // 忽略已退出进程
  }
}

export default function (pi: ExtensionAPI) {
  // 严格防递归：子代理内部不注册 run_subagent
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") >= 1) {
    return;
  }

  pi.registerTool({
    name: "run_subagent",
    label: "Read-Only Subagent",
    description:
      "派发一个拥有独立干净上下文的只读子代理（仅允许 read/grep/find/ls），适合全仓检索、批量审阅大量代码文件或独立代码体检。子代理完成后只返回浓缩结论，绝不撑爆当前主对话上下文。",
    promptSnippet: "Delegate heavy codebase search, file exploration, or read-only audit to an isolated subagent",
    promptGuidelines: [
      "Use run_subagent for broad multi-file codebase surveys or full audits so reading many files does not bloat the main conversation context.",
    ],
    parameters: Type.Object({
      role: Type.String({
        description: "子代理职责简称（2~8 字，如「代码体检专家」「架构调研员」）",
      }),
      task: Type.String({
        description: "清晰、自包含的调研任务说明，以及希望子代理返回的结论格式（子代理看不到主对话历史，请写清楚范围与目标）",
      }),
    }),

    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const role = String(params.role || "只读调研员").trim().slice(0, 32);
      const task = String(params.task || "").trim();
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "子代理任务已随主任务中止。" }],
          details: { role, ok: false },
        };
      }
      if (!task) {
        return {
          content: [{ type: "text", text: "子代理任务描述不能为空。" }],
          details: { role, ok: false },
        };
      }

      const startMs = Date.now();
      const spec = resolvePiCliEntry();
      const args = [
        ...spec.prefixArgs,
        "--mode",
        "json",
        "--no-session",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--tools",
        "read,grep,find,ls",
      ];

      // 优先继承当前会话已选定的模型，确保凭证 100% 互通
      if (ctx.model?.provider && ctx.model?.id) {
        args.push("--provider", ctx.model.provider, "--model", ctx.model.id);
      }

      const promptBody = `你是一名只读子代理（角色：${role}）。请直接基于当前工作区完成以下调研任务，最后输出清晰、有精确文件路径与行号支撑的精炼结论（不要修改任何文件）：\n\n${task}`;

      onUpdate?.({
        content: [{ type: "text", text: `[子代理 · ${role}] 正在独立上下文中启动调研…` }],
        details: { role, status: "running", toolCalls: 0 },
      });

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PI_SUBAGENT_DEPTH: String(Number(process.env.PI_SUBAGENT_DEPTH || "0") + 1),
      };

      const cwd = ctx.cwd && fs.existsSync(ctx.cwd) ? ctx.cwd : process.cwd();

      return new Promise((resolve) => {
        const child = spawn(spec.command, args, {
          cwd,
          env: childEnv,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          shell: false,
        });

        // 通过 stdin UTF-8 管道投递完整多行 Prompt，彻底避免命令行长度限制与转义问题
        child.stdin.on("error", () => {});
        try {
          child.stdin.end(promptBody, "utf8");
        } catch {
          // 忽略早期退出错误
        }

        let stdoutBuf = "";
        const decoder = new StringDecoder("utf8");
        let stderrText = "";
        let lastAssistantText = "";
        let lastStopReason = "";
        let lastErrorMessage = "";
        let toolCallCount = 0;
        let settled = false;

        const finish = (text: string, ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          signal?.removeEventListener("abort", onAbort);
          const durationSec = ((Date.now() - startMs) / 1000).toFixed(1);
          resolve({
            content: [
              {
                type: "text",
                text: `[子代理 · ${role} | 耗时 ${durationSec}s · 只读工具 ${toolCallCount} 次]\n\n${text}`,
              },
            ],
            details: {
              role,
              ok,
              toolCallCount,
              durationMs: Date.now() - startMs,
            },
          });
        };

        const onAbort = () => {
          killProcessTree(child.pid);
          finish("子代理任务已随主任务中止。", false);
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });

        const timeoutTimer = setTimeout(() => {
          killProcessTree(child.pid);
          finish(
            lastAssistantText && lastStopReason !== "error"
              ? `${lastAssistantText}\n\n（注：子代理运行达 120 秒超时，以上为最新阶段结论）`
              : "子代理调研超过 120 秒自动收尾，请缩小任务范围重试。",
            Boolean(lastAssistantText && lastStopReason !== "error")
          );
        }, 120_000);

        const processLine = (rawLine: string) => {
          try {
            const ev = JSON.parse(rawLine) as Record<string, unknown>;
            if (ev.type === "tool_execution_start") {
              toolCallCount += 1;
              const toolName = String(ev.toolName || "tool");
              const tArgs = (ev.args as Record<string, unknown>) || {};
              const target =
                typeof tArgs.path === "string"
                  ? path.basename(tArgs.path)
                  : typeof tArgs.pattern === "string"
                    ? tArgs.pattern
                    : "";
              onUpdate?.({
                content: [
                  {
                    type: "text",
                    text: `[子代理 · ${role}] 第 ${toolCallCount} 步：${toolName}${target ? ` (${target})` : ""}…`,
                  },
                ],
                details: { role, status: "running", toolCalls: toolCallCount },
              });
            } else if (ev.type === "message_end") {
              const msg = ev.message as {
                role?: string;
                provider?: string;
                model?: string;
                stopReason?: string;
                errorMessage?: string;
                usage?: {
                  input: number;
                  output: number;
                  cacheRead: number;
                  cacheWrite: number;
                  totalTokens: number;
                  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
                };
                content?: Array<{ type?: string; text?: string }>;
              };
              if (msg?.role === "assistant") {
                lastStopReason = typeof msg.stopReason === "string" ? msg.stopReason : "";
                if (typeof msg.errorMessage === "string" && msg.errorMessage.trim()) {
                  lastErrorMessage = msg.errorMessage.trim();
                }
                if (msg.provider && msg.model && msg.usage && typeof msg.usage.totalTokens === "number") {
                  try {
                    pi.appendUsage({
                      kind: "subagent",
                      provider: msg.provider,
                      model: msg.model,
                      usage: msg.usage,
                      note: role,
                    });
                  } catch {
                    // 忽略无会话落盘时的记账错误
                  }
                }
                if (Array.isArray(msg.content)) {
                  const txt = msg.content
                    .filter((b) => b.type === "text" && typeof b.text === "string")
                    .map((b) => b.text)
                    .join("\n")
                    .trim();
                  if (txt) lastAssistantText = txt;
                }
              }
            }
          } catch {
            // 忽略非 JSON 行
          }
        };

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutBuf += decoder.write(chunk);
          let idx = stdoutBuf.indexOf("\n");
          while (idx !== -1) {
            const line = stdoutBuf.slice(0, idx).replace(/\r$/, "").trim();
            stdoutBuf = stdoutBuf.slice(idx + 1);
            if (line) processLine(line);
            idx = stdoutBuf.indexOf("\n");
          }
        });

        child.stderr.on("data", (chunk: Buffer) => {
          stderrText += chunk.toString("utf8");
          if (stderrText.length > 4000) stderrText = stderrText.slice(-4000);
        });

        child.on("error", (err) => {
          finish(`启动子代理进程失败：${err.message}`, false);
        });

        child.on("exit", (code) => {
          const tail = (stdoutBuf + decoder.end()).trim();
          if (tail) processLine(tail);

          // 严格检查最终轮次是否发生模型/鉴权/限流报错，绝不把前序半截过渡语误报为成功结论
          if (lastStopReason === "error" || lastStopReason === "aborted") {
            const reasonDetail =
              lastErrorMessage ||
              stderrText.trim() ||
              `模型请求未完成（stopReason=${lastStopReason}）`;
            finish(`子代理执行失败：${reasonDetail}`, false);
            return;
          }

          if (code !== 0 && code !== null && !lastAssistantText) {
            finish(stderrText.trim() || `子代理异常退出（code=${code}）。`, false);
            return;
          }

          if (lastAssistantText) {
            finish(lastAssistantText, true);
          } else {
            finish(
              lastErrorMessage ||
                stderrText.trim() ||
                `子代理退出（code=${code ?? "?"}），未返回总结内容。`,
              false
            );
          }
        });
      });
    },
  });
}
