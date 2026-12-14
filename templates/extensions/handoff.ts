/**
 * ============================================================
 * 【模块说明】Pi Shell 会话提纯交接扩展（extensions/handoff.ts）
 * 【对标能力】官方 examples/extensions/handoff.ts（全平台 RPC 桌面端 + TUI 终端双模增强版）
 * 【核心机制（100% 官方 ExtensionAPI，零 System Prompt Token 占用）】
 *   1. 100% 沿用官方 SYSTEM_PROMPT、getHandoffMessages（智能衔接最近一次 compaction 摘要与后续保留消息）、
 *      convertToLlm、serializeConversation 与 ctx.modelRegistry.complete(..., { cacheRetention: 'none', sessionId: uuidv7() })；
 *   2. 彻底打通 Pi Shell RPC 桌面端与纯终端 TUI：
 *      - 输入 `/handoff` 未带目标参数时，RPC 模式自动弹出输入框收集新会话目标；
 *      - TUI 模式保留原生 BorderedLoader 动画，RPC 模式通过轻量通知气泡 + AbortSignal 安全联动生成交接摘要；
 *      - 生成后弹出多行编辑器供用户审阅微调（透传 { signal } 并联动中断保护，严防 RPC 45s 死锁）；
 *      - 确认后通过 ctx.newSession({ parentSession }) 建立溯源干净新会话，并在新会话自动起跑交接提示词！
 * ============================================================
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Message, uuidv7 } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionUIDialogOptions,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  BorderedLoader,
  convertToLlm,
  serializeConversation,
} from "@earendil-works/pi-coding-agent";

export const SYSTEM_PROMPT = `You are a context transfer assistant. Given a conversation history and the user's goal for a new thread, generate a focused prompt that:

1. Summarizes relevant context from the conversation (decisions made, approaches taken, key findings)
2. Lists any relevant files that were discussed or modified
3. Clearly states the next task based on the user's goal
4. Is self-contained - the new thread should be able to proceed without the old conversation

Format your response as a prompt the user can send to start the new thread. Be concise but include all necessary context. Do not include any preamble like "Here's the prompt" - just output the prompt itself.

Example output format:
## Context
We've been working on X. Key decisions:
- Decision 1
- Decision 2

Files involved:
- path/to/file1.ts
- path/to/file2.ts

## Task
[Clear description of what to do next based on user's goal]`;

export function entryToMessage(entry: SessionEntry): AgentMessage | undefined {
  if (entry.type === "message") {
    return entry.message;
  }
  if (entry.type === "compaction") {
    return {
      role: "compactionSummary",
      summary: entry.summary,
      tokensBefore: entry.tokensBefore,
      timestamp: new Date(entry.timestamp).getTime(),
    };
  }
  return undefined;
}

export function getHandoffMessages(branch: SessionEntry[]): AgentMessage[] {
  let compactionIndex = -1;
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i].type === "compaction") {
      compactionIndex = i;
      break;
    }
  }
  if (compactionIndex < 0) {
    return branch.map(entryToMessage).filter((message): message is AgentMessage => message !== undefined);
  }

  const compaction = branch[compactionIndex];
  const firstKeptIndex =
    compaction.type === "compaction"
      ? branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId)
      : -1;
  const compactedBranch = [
    compaction,
    ...(firstKeptIndex >= 0 ? branch.slice(firstKeptIndex, compactionIndex) : []),
    ...branch.slice(compactionIndex + 1),
  ];
  return compactedBranch
    .map(entryToMessage)
    .filter((message): message is AgentMessage => message !== undefined);
}

/** 调用多行编辑器：同时透传 { signal } 并在宿主未内置 editor signal 中断时主动解除等待，杜绝 RPC 死锁 */
async function openEditorWithSignal(
  ctx: ExtensionCommandContext,
  title: string,
  prefill: string,
  signal: AbortSignal | undefined
): Promise<string | undefined> {
  if (signal?.aborted) {
    return undefined;
  }
  const editorFn = ctx.ui.editor as (
    title: string,
    prefill?: string,
    opts?: ExtensionUIDialogOptions
  ) => Promise<string | undefined>;

  const editorPromise = editorFn.call(ctx.ui, title, prefill, { signal });
  if (!signal) {
    return editorPromise;
  }

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    return await Promise.race([editorPromise, abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export default function (pi: ExtensionAPI) {
  // 子代理内部不注册会话切换交互命令
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  pi.registerCommand("handoff", {
    description: "提炼当前对话关键上下文并交接至干净新会话（用法：/handoff [下一步目标]）",
    handler: async (args, ctx) => {
      if (!ctx.hasUI && ctx.mode !== "rpc" && ctx.mode !== "tui") {
        ctx.ui.notify("当前处于非交互模式，无法使用 /handoff", "error");
        return;
      }

      if (!ctx.model) {
        ctx.ui.notify("当前未选择模型，请先选择模型后再执行 /handoff", "error");
        return;
      }

      let goal = (args || "").trim();
      if (!goal) {
        if (ctx.mode !== "tui") {
          const inputGoal = await ctx.ui.input(
            "请输入新会话的下一步目标",
            "例如：继续完成剩余文档核对并生成修订清单",
            { signal: ctx.signal }
          );
          goal = (inputGoal || "").trim();
          if (!goal) {
            ctx.ui.notify("已取消会话交接（未输入下一步目标）", "info");
            return;
          }
        } else {
          const inputGoal = await ctx.ui.input(
            "请输入新会话的下一步目标",
            "例如：继续完成第一阶段代码实现与验证",
            { signal: ctx.signal }
          );
          goal = (inputGoal || "").trim();
          if (!goal) {
            ctx.ui.notify("用法：/handoff <新会话的下一步目标>", "info");
            return;
          }
        }
      }

      // 从当前会话分支提取上下文（若曾执行过压缩，自动拼接最近一次压缩摘要与保留消息）
      const messages = getHandoffMessages(ctx.sessionManager.getBranch());
      if (messages.length === 0) {
        ctx.ui.notify("当前会话暂无可交接的对话内容", "warning");
        return;
      }

      const llmMessages = convertToLlm(messages);
      const conversationText = serializeConversation(llmMessages);
      const currentSessionFile = ctx.sessionManager.getSessionFile();

      const buildUserRequestMessage = (): Message => ({
        role: "user",
        content: [
          {
            type: "text",
            text: `## Conversation History\n\n${conversationText}\n\n## User's Goal for New Thread\n\n${goal}`,
          },
        ],
        timestamp: Date.now(),
      });

      let generatedPrompt: string | null = null;

      if (ctx.mode === "tui") {
        // 纯终端 TUI 模式：保留官方原生 BorderedLoader 交互加载框
        generatedPrompt = await ctx.ui.custom<string | null>((tui, theme, _kb, done) => {
          const loader = new BorderedLoader(tui, theme, "正在提炼当前会话交接摘要...");
          loader.onAbort = () => done(null);

          const doGenerate = async () => {
            const response = await ctx.modelRegistry.complete(
              ctx.model!,
              { systemPrompt: SYSTEM_PROMPT, messages: [buildUserRequestMessage()] },
              {
                signal: loader.signal,
                cacheRetention: "none",
                sessionId: uuidv7(),
              }
            );

            if (response.stopReason === "aborted") {
              return null;
            }

            return response.content
              .filter((c): c is { type: "text"; text: string } => c.type === "text")
              .map((c) => c.text)
              .join("\n");
          };

          doGenerate()
            .then(done)
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.ui.notify(`提炼交接摘要失败：${msg}`, "error");
              done(null);
            });

          return loader;
        });
      } else {
        // Pi Shell 桌面端 RPC 模式：非阻塞气泡提示 + AbortSignal 安全透传与清理
        ctx.ui.notify("正在提炼当前会话交接摘要…", "info");
        const localAbort = new AbortController();
        const parentSignal = ctx.signal;
        const forwardAbort = () => localAbort.abort();
        if (parentSignal) {
          if (parentSignal.aborted) {
            localAbort.abort();
          } else {
            parentSignal.addEventListener("abort", forwardAbort, { once: true });
          }
        }
        const effectiveSignal = parentSignal ?? localAbort.signal;

        try {
          const response = await ctx.modelRegistry.complete(
            ctx.model,
            { systemPrompt: SYSTEM_PROMPT, messages: [buildUserRequestMessage()] },
            {
              signal: effectiveSignal,
              cacheRetention: "none",
              sessionId: uuidv7(),
            }
          );

          if (response.stopReason === "aborted") {
            generatedPrompt = null;
          } else {
            generatedPrompt = response.content
              .filter((c): c is { type: "text"; text: string } => c.type === "text")
              .map((c) => c.text)
              .join("\n");
          }
        } catch (err) {
          if (!effectiveSignal.aborted) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.ui.notify(`提炼交接摘要失败：${msg}`, "error");
          }
          return;
        } finally {
          if (parentSignal) {
            parentSignal.removeEventListener("abort", forwardAbort);
          }
        }
      }

      if (generatedPrompt === null || !generatedPrompt.trim()) {
        ctx.ui.notify("已取消生成会话交接摘要", "info");
        return;
      }

      // 弹出多行编辑器供用户审阅或微调交接提示词
      const editedPrompt = await openEditorWithSignal(
        ctx,
        "确认交接提示词（确认后将开启干净新会话）",
        generatedPrompt,
        ctx.signal
      );

      if (editedPrompt === undefined || !editedPrompt.trim()) {
        ctx.ui.notify("已取消会话交接，保留当前会话不变", "info");
        return;
      }

      const finalPrompt = editedPrompt.trim();

      if (ctx.mode === "tui") {
        let handledInWithSession = false;
        const newSessionResult = await ctx.newSession({
          parentSession: currentSessionFile,
          withSession: async (replacementCtx) => {
            handledInWithSession = true;
            replacementCtx.ui.setEditorText(finalPrompt);
            replacementCtx.ui.notify("已切换至全新会话并填入交接提示词，确认后回车即可发送。", "info");
          },
        });
        if (newSessionResult.cancelled) {
          ctx.ui.notify("新建会话已取消", "info");
          return;
        }
        if (!handledInWithSession) {
          ctx.ui.setEditorText(finalPrompt);
          ctx.ui.notify("已切换至全新会话并填入交接提示词，确认后回车即可发送。", "info");
        }
        return;
      }

      // RPC 桌面端模式：新建关联父会话的干净新会话，并异步自动发送交接提示词起跑
      // 1. 先通过 setStatus('__pi_shell_session_replaced__', ...) 向桌面宿主同步广播换会话清屏与槽位刷新信号，随后立即清除该瞬态 key；
      // 2. 用 setImmediate 异步触发 sendUserMessage，确保 /handoff 命令在建好新会话后立即返回（彻底杜绝 45s prompt RPC 超时与新旧画布串台）。
      let handledInWithSession = false;
      const newSessionResult = await ctx.newSession({
        parentSession: currentSessionFile,
        withSession: async (replacementCtx) => {
          handledInWithSession = true;
          const replacedPayload = JSON.stringify({
            sessionId: replacementCtx.sessionManager.getSessionId?.() || "",
            sessionFile: replacementCtx.sessionManager.getSessionFile?.(),
            ts: Date.now(),
          });
          replacementCtx.ui.setStatus("__pi_shell_session_replaced__", replacedPayload);
          replacementCtx.ui.setStatus("__pi_shell_session_replaced__", undefined);
          replacementCtx.ui.notify("已开启全新交接会话，正在自动发送交接提示词…", "info");
          setImmediate(() => {
            void (async () => {
              await replacementCtx.sendUserMessage(finalPrompt);
            })().catch((err) => {
              replacementCtx.ui.notify(
                `新会话发送交接词失败：${err instanceof Error ? err.message : String(err)}`,
                "error"
              );
            });
          });
        },
      });

      if (newSessionResult.cancelled) {
        ctx.ui.notify("新建交接会话已取消", "info");
        return;
      }

      if (!handledInWithSession) {
        const fallbackPayload = JSON.stringify({
          sessionId: ctx.sessionManager.getSessionId?.() || "",
          sessionFile: ctx.sessionManager.getSessionFile?.(),
          ts: Date.now(),
        });
        ctx.ui.setStatus?.("__pi_shell_session_replaced__", fallbackPayload);
        ctx.ui.setStatus?.("__pi_shell_session_replaced__", undefined);
        ctx.ui.notify("已开启全新交接会话，正在自动发送交接提示词…", "info");
        setImmediate(() => {
          void (async () => {
            pi.sendUserMessage(finalPrompt);
          })().catch((err) => {
            ctx.ui.notify(
              `新会话发送交接词失败：${err instanceof Error ? err.message : String(err)}`,
              "error"
            );
          });
        });
      }
    },
  });
}
