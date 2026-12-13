/**
 * ============================================================
 * 【模块说明】Pi 原生复杂任务拆解扩展（extensions/task-steps.ts）
 * 【原生放置位置】D:\aiwork\piwork\pi-agent\extensions\task-steps.ts
 * 【核心作用】
 *   对齐主流 Agent（Claude Code TodoWrite / Codex update_plan / Antigravity update_steps）：
 *   通过 Pi 官方 `pi.registerTool()` 注册高层次的 `update_steps` 任务拆解清单工具，
 *   让模型在执行复杂多阶段任务时，自主拆解并实时汇报 3~8 个“人话阶段里程碑”，
 *   状态随原生 `.jsonl` 会话分支持久化保存，不污染简单问答、不篡改系统提示词。
 * ============================================================
 */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

interface TaskPlanStep {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

const StepItemSchema = Type.Object({
  title: Type.String({
    description:
      "简短清晰的高层阶段目标（如「设计页面布局」「编写核心接口」「运行构建并验证」），不要写底层工具名或原始命令",
  }),
  status: StringEnum(["pending", "in_progress", "done", "skipped", "failed"] as const, {
    description: "阶段当前状态",
  }),
});

const UpdateStepsParams = Type.Object({
  steps: Type.Array(StepItemSchema, {
    description: "完整有序的阶段目标列表（通常 3~8 步），每次调用用最新全量列表覆盖更新",
    minItems: 1,
    maxItems: 12,
  }),
});

export default function (pi: ExtensionAPI) {
  // 只读子代理内部无需向主界面渲染步骤清单
  if (Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0) {
    return;
  }

  pi.registerTool({
    name: "update_steps",
    label: "Task Plan",
    description:
      "向用户展示并更新当前复杂任务的高层阶段拆解清单（Task Plan）。仅在任务包含多个明确阶段（3 步及以上）时调用；简单提问、闲聊或单步操作无需调用。每条 title 必须是人类可读的阶段目标，禁止填写 read/bash/mcp 等底层工具名。每次传入完整列表，开始某阶段标为 in_progress，完成标为 done，全部完成后再更新一次收尾。",
    promptSnippet: "Display and update a live checklist of high-level milestones for multi-stage tasks",
    promptGuidelines: [
      "Use update_steps for complex tasks with 3 or more distinct phases to keep a human-readable milestone checklist up to date; skip update_steps for simple questions or 1-2 step edits.",
    ],
    parameters: UpdateStepsParams,

    async execute(_toolCallId, params) {
      const steps: TaskPlanStep[] = (params.steps || [])
        .map((s) => ({
          title: String(s.title || "").trim(),
          status: s.status,
        }))
        .filter((s) => s.title.length > 0);

      if (steps.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "update_steps 参数无效：至少需要提供 1 条非空的阶段标题（title）。",
            },
          ],
          details: { steps: [], skipped: true },
        };
      }

      const doneCount = steps.filter((s) => s.status === "done").length;
      const summary = steps
        .map((s) => {
          const mark =
            s.status === "done"
              ? "[x]"
              : s.status === "in_progress"
                ? "[~]"
                : s.status === "failed"
                  ? "[!]"
                  : s.status === "skipped"
                    ? "[-]"
                    : "[ ]";
          return `${mark} ${s.title}`;
        })
        .join("\n");

      return {
        content: [
          {
            type: "text",
            text: `Task plan updated (${doneCount}/${steps.length} done):\n${summary}`,
          },
        ],
        details: { steps },
      };
    },
  });
}
