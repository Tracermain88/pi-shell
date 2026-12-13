---
name: ui-browser-verify
description: 修改网页、前端界面、Electron 渲染层或任何可视化 UI 代码后，打开目标页面、检查控制台报错、验证交互并截图验收。在 Pi Shell 桌面端内优先操控右侧内置浏览器（builtin_browser_*），纯终端环境无内置浏览器时回退使用 playwright 浏览器 MCP。凡涉及界面改版、样式调整、前端 bug 修复或用户要求在浏览器中查看效果时均应加载本 Skill。
---

# 前端界面浏览器验收规范（UI Browser Verify）

当任务涉及前端页面、组件样式、交互逻辑或网页内容核查时，请按以下流程完成真实浏览器验证，不要仅凭编译通过就直接交付：

1. **确认本地页面或服务可访问**：
   - 先确认目标本地 HTML 文件已生成，或项目已启动本地开发服务器（如 Vite `http://127.0.0.1:5173` / `5174`）；
   - 如需临时拉起预览服务，记住在验收完成后清理临时后台进程。
2. **优先使用 Pi Shell 右侧内置浏览器（桌面客户端首选）**：
   - 若当前可用工具中包含 `builtin_browser_open` / `builtin_browser_eval` / `builtin_browser_screenshot` / `builtin_browser_console`，**必须优先使用这组内置浏览器工具**（严禁擅自弹出外部独立 Chrome 窗口，也不要把用户要求查看的页面藏在不可见的后台无头浏览器中）：
     1. 调用 `builtin_browser_open` 直接在客户端右侧展开页面（支持 `url` 与本地 `filePath`）；
     2. 调用 `builtin_browser_console` 检查页面无运行时报错（Console Errors = 0）；
     3. 如需验证按钮点击、表单输入或 DOM 状态，调用 `builtin_browser_eval` 执行交互脚本；
     4. 调用 `builtin_browser_screenshot` 实时截图查看视觉排版，确认无错位、重叠或截断。
3. **纯终端环境回退无头 `playwright` MCP**：
   - 仅当当前运行在纯终端 CLI（未注册 `builtin_browser_*` 工具）或确需后台无头多标签批量自动化时，通过 `tool_search` 检索 `playwright` 命名空间下的浏览器工具（如 `browser_navigate`、`browser_snapshot`、`browser_click`、`browser_console_messages`、`browser_take_screenshot`）完成同样验收；
   - 若当前环境既无 `builtin_browser_*` 也未配置 `playwright` MCP，可先用 `curl` / `web_fetch` 校验页面响应结构并向用户说明验收范围。
4. **简明汇报验收结果**：
   - 在最终回复中简要说明已验证的页面地址、核心交互结果以及控制台报错检查结果。
