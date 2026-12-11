---
name: ui-browser-verify
description: 修改网页、前端界面、Electron 渲染层或任何可视化 UI 代码后，使用本地 playwright 浏览器 MCP 打开页面、检查控制台报错、验证交互并截图验收。凡涉及界面改版、样式调整、前端 bug 修复或用户要求在浏览器中查看效果时均应加载本 Skill。
---

# 前端界面浏览器验收规范（UI Browser Verify）

当任务涉及前端页面、组件样式、交互逻辑或网页内容核查时，请按以下流程完成真实浏览器验证，不要仅凭编译通过就直接交付：

1. **确认本地页面可访问**：
   - 先确认项目已通过构建或已启动本地开发服务器（如 Vite `http://127.0.0.1:5173` / `5174`）；
   - 如需临时拉起预览服务，记住在验收完成后清理临时后台进程。
2. **加载并调用 `playwright` 浏览器工具**：
   - 若工具未直接声明，先通过 `tool_search` 检索 `playwright` 命名空间下的浏览器工具（如 `browser_navigate`、`browser_snapshot`、`browser_click`、`browser_console_messages`、`browser_take_screenshot`）；
   - 打开目标页面，先检查 `browser_console_messages` 确认无运行时报错（Console Errors = 0）。
3. **验证关键交互与视觉布局**：
   - 使用 `browser_snapshot` 或元素操作验证核心按钮、弹窗、表单或布局切换是否符合预期；
   - 使用 `browser_take_screenshot` 截取关键状态画面确认排版清晰、无重叠或截断。
4. **简明汇报验收结果**：
   - 在最终回复中简要说明已验证的页面地址、核心交互结果以及控制台报错检查结果。
