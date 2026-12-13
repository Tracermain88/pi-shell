/**
 * ============================================================
 * 【模块说明】Pi 原生交互选择题澄清卡片扩展（extensions/ask-question.ts）
 * 【对标能力】Antigravity `ask_question` / Claude Code `AskUserQuestion`
 * 【核心机制】
 *   1. 通过 Pi 官方 `pi.registerTool()` 注册 `ask_question` 结构化问答工具；
 *   2. 在 Pi Shell 桌面端（RPC 模式）通过官方阻塞交互协议 `ctx.ui.input` 发送专属结构化载荷，
 *      渲染成支持单选/多选/推荐标签/自定义输入的极简决策卡片（透传 AbortSignal 防止停止/切会话死锁）；
 *   3. 在纯终端 `pi`（TUI 模式）自动回退为标准 `ctx.ui.select` 逐题交互（支持单选与多选循环切换）。
 * ============================================================
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

interface AskQuestionItem {
  question: string;
  options: string[];
  multiSelect?: boolean;
}

interface AskQuestionAnswer {
  question: string;
  selected: string[];
  customText?: string;
}

const QuestionItemSchema = Type.Object({
  question: Type.String({
    description: "要向用户确认的清晰问题（简明扼要，不要加“可多选”等多余后缀）",
  }),
  options: Type.Array(Type.String(), {
    description: "2~6 个简洁选项；若存在推荐项，请将推荐项放在第一个并以「(推荐) 」开头",
    minItems: 2,
    maxItems: 6,
  }),
  multiSelect: Type.Optional(
    Type.Boolean({
      description: "是否允许多选（默认 false 单选）",
    })
  ),
});

const AskQuestionParams = Type.Object({
  questions: Type.Array(QuestionItemSchema, {
    description: "需要用户拍板的一个或多个问题（建议 1~4 题，避免一次问太多）",
    minItems: 1,
    maxItems: 5,
  }),
});

export const ASK_QUESTION_MARKER = "__PI_SHELL_ASK_QUESTION__";

export default function (pi: ExtensionAPI) {
  // 处于只读子代理内部时不向用户弹窗
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  pi.registerTool({
    name: "ask_question",
    label: "Ask User Question",
    description:
      "当需求存在多种合理方案或关键偏好尚未明确时，向用户弹出结构化选择题卡片（支持单选、多选与自定义输入）并等待用户点选回答。不要用于极其简单的确认或你自己能直接做决定的小细节。",
    promptSnippet: "Ask the user structured single/multi-choice clarification questions via interactive UI cards",
    promptGuidelines: [
      "Use ask_question when requirements have meaningful design choices or ambiguity instead of writing long numbered option lists in plain text.",
    ],
    parameters: AskQuestionParams,

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const questions: AskQuestionItem[] = (params.questions || [])
        .map((q) => ({
          question: String(q.question || "").trim(),
          options: (q.options || []).map((o) => String(o || "").trim()).filter(Boolean),
          multiSelect: Boolean(q.multiSelect),
        }))
        .filter((q) => q.question && q.options.length >= 2);

      if (questions.length === 0) {
        return {
          content: [{ type: "text", text: "ask_question 参数为空，请直接向用户说明或给出有效选项。" }],
          details: { skipped: true, answers: [] },
        };
      }

      if (!ctx.hasUI) {
        return {
          content: [
            {
              type: "text",
              text: "当前运行在无交互 UI 环境，无法弹出选择题卡片，请采用最合理的推荐默认方案或在回复中询问用户。",
            },
          ],
          details: { skipped: true, answers: [] },
        };
      }

      // 1. Pi Shell 桌面端（RPC 模式）：一次性下发完整题组渲染极简交互决策卡片
      if (ctx.mode === "rpc") {
        const raw = await ctx.ui.input(
          ASK_QUESTION_MARKER,
          JSON.stringify({ questions }),
          { signal }
        );
        if (raw === undefined || !raw.trim()) {
          return {
            content: [{ type: "text", text: "用户已跳过本次提问，请按推荐默认方案推进或等待用户补充说明。" }],
            details: { skipped: true, answers: [] },
          };
        }

        try {
          const parsed = JSON.parse(raw) as {
            skipped?: boolean;
            answers?: AskQuestionAnswer[];
          };
          if (parsed.skipped || !Array.isArray(parsed.answers)) {
            return {
              content: [{ type: "text", text: "用户已跳过本次提问，请按推荐默认方案推进。" }],
              details: { skipped: true, answers: [] },
            };
          }

          const lines = parsed.answers.map((ans, idx) => {
            const picked = [...(ans.selected || [])];
            if (ans.customText && ans.customText.trim()) {
              picked.push(`补充说明：${ans.customText.trim()}`);
            }
            return `${idx + 1}. ${ans.question}\n   用户选择：${picked.length > 0 ? picked.join("；") : "（未选择）"}`;
          });

          return {
            content: [{ type: "text", text: `用户已确认选择：\n${lines.join("\n")}` }],
            details: { skipped: false, answers: parsed.answers },
          };
        } catch {
          return {
            content: [{ type: "text", text: `用户回复：${raw}` }],
            details: { skipped: false, raw },
          };
        }
      }

      // 2. 纯终端 Pi（TUI 模式）：优雅降级为标准 select / input 逐题交互（支持单选与多选）
      const answers: AskQuestionAnswer[] = [];
      for (const q of questions) {
        if (q.multiSelect) {
          const pickedSet = new Set<string>();
          let customText = "";
          while (true) {
            const toggleLabels = q.options.map((opt) => `${pickedSet.has(opt) ? "[x]" : "[ ]"} ${opt}`);
            const customLabel = customText
              ? `其他（已填：${customText}）`
              : "其他（手动输入补充说明）";
            const doneLabel = `✓ 完成选择（已选 ${pickedSet.size}${customText ? " + 补充说明" : ""}）`;
            const choice = await ctx.ui.select(
              `${q.question}（可多选）`,
              [...toggleLabels, customLabel, doneLabel],
              { signal }
            );
            if (choice === undefined) {
              return {
                content: [{ type: "text", text: "用户已取消回答，请按推荐默认方案处理。" }],
                details: { skipped: true, answers },
              };
            }
            if (choice === doneLabel) {
              answers.push({
                question: q.question,
                selected: q.options.filter((opt) => pickedSet.has(opt)),
                ...(customText ? { customText } : {}),
              });
              break;
            }
            if (choice === customLabel) {
              const typed = await ctx.ui.input(q.question, "请输入你的偏好或补充说明", { signal });
              if (typed !== undefined) {
                customText = typed.trim();
              }
              continue;
            }
            const optIdx = toggleLabels.indexOf(choice);
            if (optIdx >= 0) {
              const targetOpt = q.options[optIdx];
              if (pickedSet.has(targetOpt)) pickedSet.delete(targetOpt);
              else pickedSet.add(targetOpt);
            }
          }
          continue;
        }

        const customLabel = "其他（手动输入）";
        const choice = await ctx.ui.select(q.question, [...q.options, customLabel], { signal });
        if (choice === undefined) {
          return {
            content: [{ type: "text", text: "用户已取消回答，请按推荐默认方案处理。" }],
            details: { skipped: true, answers },
          };
        }
        if (choice === customLabel) {
          const typed = await ctx.ui.input(q.question, "请输入你的偏好或补充说明", { signal });
          answers.push({ question: q.question, selected: [], customText: (typed || "").trim() });
        } else {
          answers.push({ question: q.question, selected: [choice] });
        }
      }

      const summary = answers
        .map((a, i) => {
          const items = [
            ...a.selected,
            a.customText ? `补充说明：${a.customText}` : "",
          ].filter(Boolean);
          return `${i + 1}. ${a.question}\n   用户选择：${items.length > 0 ? items.join("；") : "（未选择）"}`;
        })
        .join("\n");

      return {
        content: [{ type: "text", text: `用户已确认选择：\n${summary}` }],
        details: { skipped: false, answers },
      };
    },
  });
}
