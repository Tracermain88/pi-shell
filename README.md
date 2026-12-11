# Pi Shell — 极简纯原生 Pi 桌面壳子

> 一款 100% 忠于 **Pi (`@earendil-works/pi-coding-agent`)** 原生架构的 **Electron 桌面客户端**。  
> 不自建私有数据库、不魔改提示词、不堆砌非原生杂物——完全通过官方 **`pi --mode rpc`** 管道与原生 `sessions/*.jsonl` 树直接交互。

---

## ✨ 6 大纯原生基本要素

1. **原生 RPC 进程桥（`pi --mode rpc`）**：严格按官方文档规范以 LF (`\n`) 字节流拆分 JSONL（规避 Node `readline` 误切 `U+2028/U+2029` 的坑），支持自由切换本地项目工作目录。
2. **原生会话与分支树（Sessions & Tree）**：直接扫描 `PI_CODING_AGENT_DIR/sessions/` 下的原生 `.jsonl` 历史会话，支持一键切换（`switch_session`）、新建（`new_session`）、查看完整树状分支（`get_tree`）及从任意历史消息分叉（`fork`），与终端敲 `pi` **100% 互通**。
3. **极简流式对话 + 4 工具 Diff 卡片**：实时流式渲染回答与可折叠 Thinking 思考过程，专门为 Pi 原生 4 工具（`read` / `write` / `edit` / `bash`）提供清爽折叠卡片，其中 `edit` 直接可视化呈现红绿对比 Diff。
4. **运行中插话与排队（Steer / FollowUp）**：AI 正在执行时输入框不锁死，可随时发送 **Steer（立刻纠偏）** 或 **FollowUp（干完排队）**，实时展示待处理队列，并支持原生的 `clear_queue + abort` 优雅停止。
5. **原生 Extension UI 透传**：完整支持 Pi 官方 `extension_ui_request` 子协议——阻塞弹窗（`select` / `confirm` / `input` / `editor`）与轻量反馈（`notify` / `setStatus` / `setWidget` / `setTitle` / `set_editor_text`）。
6. **极简状态底栏与原生快捷入口**：底栏实时显示当前目录、模型切换（`get_available_models` / `set_model`）、思考等级（`set_thinking_level`）、Token 与上下文占用条（`get_session_stats`）、一键手动压缩（`compact`）、原生 `/` 命令补全（`get_commands`）以及拖拽/粘贴图片。

---

## 📁 D 盘统一目录归档（保护 C 盘）

- Pi 全局程序与缓存：`D:\aiwork\dev-env\`
- Pi 原生数据目录（`PI_CODING_AGENT_DIR`）：`D:\aiwork\piwork\pi-agent`
- 本桌面壳子源码：`D:\aiwork\piwork\pi-shell`

---

## 🚀 启动方式

```powershell
# 1. 如未登录模型，先在终端运行原生登录命令配置你的 API Key 或 OAuth
pi auth login

# 2. 启动 Electron 桌面客户端
cd D:\aiwork\piwork\pi-shell
npm.cmd run dev
```

---

## 📂 防失忆文档
- [PRD.md](./PRD.md)：原生桌面壳子设计规范
- [PROGRESS.md](./PROGRESS.md)：开发进度交接日志（新开对话先读这里即可无感续接）
- [.agents/rules/project-rules.md](./.agents/rules/project-rules.md)：原生红线与新手中文批注守则
