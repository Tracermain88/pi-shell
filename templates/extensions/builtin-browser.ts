/**
 * ============================================================
 * 【模块说明】Pi Shell 右侧内置浏览器原生控制扩展（extensions/builtin-browser.ts）
 * 【核心作用】
 *   仅在由 Pi Shell 桌面客户端拉起时自动激活（检测 PI_SHELL_BROWSER_API 环境变量）：
 *   向大模型原生注册 5 个内置浏览器直连工具，让模型可以直接操控 Pi Shell 右侧内嵌浏览器面板：
 *   - builtin_browser_open       自动展开右侧内置浏览器并打开网页或本地 HTML（零 file:// 限制）
 *   - builtin_browser_eval       在右侧内置浏览器页面内执行 JS（交互、画图、读取 DOM）
 *   - builtin_browser_screenshot 实时截取右侧内置浏览器画面并以原生图片返回给模型查看
 *   - builtin_browser_console    读取右侧内置浏览器控制台日志与报错
 *   - builtin_browser_close      关闭右侧内置浏览器面板并释放页面资源
 * ============================================================
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

async function callBridge(
  endpoint: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const apiUrl = process.env.PI_SHELL_BROWSER_API || "";
  const token = process.env.PI_SHELL_BROWSER_TOKEN || "";
  if (!apiUrl || !token) {
    throw new Error("当前不在 Pi Shell 桌面端内，无法连接内置浏览器");
  }
  const timeoutSig = AbortSignal.timeout(30000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
  const resp = await fetch(`${apiUrl}${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal: combinedSignal,
  });
  const data = (await resp.json()) as Record<string, unknown>;
  if (!resp.ok || data.ok === false) {
    throw new Error(String(data.error || `内置浏览器请求失败 (${resp.status})`));
  }
  return data;
}

export default function (pi: ExtensionAPI) {
  // 仅在 Pi Shell 桌面客户端主会话内注册，避免在纯终端 CLI 或只读子代理中出现不可用工具
  if (
    !process.env.PI_SHELL_BROWSER_API ||
    !process.env.PI_SHELL_BROWSER_TOKEN ||
    Number(process.env.PI_SUBAGENT_DEPTH || "0") > 0
  ) {
    return;
  }

  // 1. 打开网页或本地 HTML 到 Pi Shell 右侧内置浏览器
  pi.registerTool({
    name: "builtin_browser_open",
    label: "打开内置浏览器",
    description:
      "直接在 Pi Shell 客户端右侧的「内置浏览器」面板中打开网页（http/https）或本地 HTML 文件（filePath，完全支持本地文件，不会弹出外部 Chrome）。当需要向用户展示网页、查看/操作本地 HTML、画图或前端界面验收时必须优先使用本工具（严禁擅自弹出外部 Chrome）；若仅需抓取公开纯文本或 JSON 接口数据，请优先使用 web_fetch 或命令行 curl 而非弹出可视化浏览器。",
    promptSnippet: "Open a URL or local HTML file in Pi Shell's right-side built-in browser drawer",
    promptGuidelines: [
      "Use builtin_browser_open whenever displaying web pages, local HTML/SVG demos, or running visual UI verification inside Pi Shell instead of launching an external browser.",
    ],
    parameters: Type.Object({
      url: Type.Optional(
        Type.String({ description: "要打开的网址（如 http://127.0.0.1:5173 或 https://example.com）" })
      ),
      filePath: Type.Optional(
        Type.String({
          description: "要直接在内置浏览器打开的本地 HTML/SVG/PDF 文件路径（支持相对或绝对路径，如 D:\\aiwork\\face.html）",
        })
      ),
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const data = await callBridge(
        "/navigate",
        {
          url: params.url,
          filePath: params.filePath,
          cwd: ctx?.cwd,
        },
        signal
      );
      return {
        content: [
          {
            type: "text",
            text: `已在 Pi Shell 右侧内置浏览器打开：${String(data.url || params.url || params.filePath || "")}${
              data.title ? `（标题：${String(data.title)}）` : ""
            }`,
          },
        ],
        details: data,
      };
    },
  });

  // 2. 在右侧内置浏览器当前页面执行 JavaScript
  pi.registerTool({
    name: "builtin_browser_eval",
    label: "内置浏览器执行脚本",
    description:
      "在 Pi Shell 右侧内置浏览器当前打开的页面中执行 JavaScript，可用于点击元素、填表、操作 Canvas/SVG 绘图或读取 DOM 文本并返回结果。",
    promptSnippet: "Execute JavaScript in Pi Shell's built-in browser page to inspect or interact with the DOM",
    parameters: Type.Object({
      script: Type.String({
        description: "要在当前内置浏览器页面上下文中执行的 JavaScript 表达式或 IIFE",
      }),
    }),
    async execute(_toolCallId, params, signal) {
      const data = await callBridge("/eval", { script: params.script }, signal);
      const resStr =
        typeof data.result === "string"
          ? data.result
          : JSON.stringify(data.result ?? null, null, 2);
      return {
        content: [{ type: "text", text: resStr || "undefined" }],
        details: data,
      };
    },
  });

  // 3. 实时截取右侧内置浏览器画面
  pi.registerTool({
    name: "builtin_browser_screenshot",
    label: "内置浏览器截图",
    description:
      "截取 Pi Shell 右侧内置浏览器当前的实时画面并返回高清图片，便于模型直接查看网页渲染、画作效果与排版细节。",
    promptSnippet: "Capture a live PNG screenshot of Pi Shell's built-in browser viewport for visual inspection",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      const data = await callBridge("/screenshot", {}, signal);
      const base64 = String(data.base64 || "");
      return {
        content: [
          {
            type: "text",
            text: `已截取右侧内置浏览器画面（${String(data.width || "?")}×${String(
              data.height || "?"
            )}，${String(data.url || "")}）`,
          },
          ...(base64
            ? [
                {
                  type: "image" as const,
                  data: base64,
                  mimeType: "image/png",
                },
              ]
            : []),
        ],
        details: { url: data.url, title: data.title, width: data.width, height: data.height },
      };
    },
  });

  // 4. 查看右侧内置浏览器控制台日志与报错
  pi.registerTool({
    name: "builtin_browser_console",
    label: "内置浏览器控制台",
    description: "读取 Pi Shell 右侧内置浏览器当前页面的控制台日志与报错信息，便于前端调试排错。",
    promptSnippet: "Read console logs and runtime errors from Pi Shell's built-in browser page",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      const data = await callBridge("/console", {}, signal);
      const msgs = Array.isArray(data.messages) ? data.messages : [];
      const text =
        msgs.length === 0
          ? `当前页面（${String(data.url || "")}）控制台无日志或报错。`
          : msgs
              .map((m: Record<string, unknown>) => `[${String(m.level)}] ${String(m.message)}`)
              .join("\n");
      return {
        content: [{ type: "text", text }],
        details: data,
      };
    },
  });

  // 5. 关闭右侧内置浏览器面板
  pi.registerTool({
    name: "builtin_browser_close",
    label: "关闭内置浏览器",
    description:
      "关闭 Pi Shell 客户端右侧的「内置浏览器」面板并释放页面资源。当不需要再展示页面、或用户要求关闭内置浏览器时调用。",
    promptSnippet: "Close Pi Shell's right-side built-in browser drawer and release webview resources",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      await callBridge("/close", {}, signal);
      return {
        content: [{ type: "text", text: "已关闭 Pi Shell 右侧内置浏览器面板。" }],
        details: { closed: true },
      };
    },
  });
}
