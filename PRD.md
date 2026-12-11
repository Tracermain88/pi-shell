# Pi Shell · 纯原生桌面壳子设计文档（PRD）

## 1. 核心理念
用与 Antigravity / VS Code / Cursor 一致的 **Electron + React + TypeScript** 架构，为最新版 `Pi (@earendil-works/pi-coding-agent v1.9+)` 打造一个**极致干净、100% 忠于原生协议**的桌面外壳。

## 2. 三条绝不逾越的原生红线
1. **零私有数据库**：所有会话直接来自 `PI_CODING_AGENT_DIR/sessions/` 的原生 `.jsonl` 文件，任何新建/切换/分叉均通过 RPC 指令由 Pi 自身写入磁盘，保证桌面壳子与终端 `pi` 100% 无缝互通。
2. **零私有系统提示词魔改**：不额外注入私有角色设定，不自造非原生多 Agent 或工作流。
3. **全协议透传**：严格遵循 Pi 官方 `rpc.md`、`rpc-commands.md`、`json.md`、`rpc-extension-ui.md`、`session-format.md`。

## 3. 六大基本功能模块
1. **Electron 主进程 RPC 桥接层（`electron/piRpcBridge.ts`）**：
   - 使用 `child_process.spawn` 拉起本机 `pi --mode rpc`，透传 `cwd` 与 `PI_CODING_AGENT_DIR`；
   - 自定义基于 `\n` 的严格 UTF-8 分行解码器（规避 `readline` 的 `U+2028/U+2029` 坑）；
   - 按 `id` 精确关联异步请求与响应，优雅关闭（EOF stdin -> 等待退出）；
   - 原生扫描 `PI_CODING_AGENT_DIR/sessions/`，解析首行 Header、重命名 `session_info` 与首条用户消息摘要，提供原生历史会话列表。
2. **左侧原生工作区 & 会话栏**：
   - 切换当前工作目录（Electron 原生文件夹选择框），重启该目录的 `pi --mode rpc`；
   - 列出当前目录及全部原生 `.jsonl` 会话，支持一键切换、新建、重命名（`set_session_name`）、克隆（`clone`）。
3. **主对话区（极简浅色/高可读性排版）**：
   - 流式增量渲染（`text_delta` / `thinking_delta` / `toolcall_start` / `toolcall_end` -> `message_end` 权威替换）；
   - 专为 Pi 原生 4 工具（`read` / `write` / `edit` / `bash`）及任意扩展工具设计的折叠卡片，其中 `edit` 自动计算并高亮**红绿对比 Diff**；
   - 支持直接点击任意历史用户消息发起原生 `fork`（分叉）或打开右侧「会话树（`get_tree`）」视图查看分支脉络。
4. **运行中插话与排队（Steer / FollowUp）+ 快捷键输入区**：
   - 支持拖拽/粘贴图片（按 `ImageContent` base64 透传）；
   - 支持 `/` 呼出原生命令/Skills 列表（来自 `get_commands`）；
   - 运行中自动切换为 **Steer（立即纠偏） / FollowUp（完成后排队） / 停止（`clear_queue` + `abort`）**，并在输入框上方实时展示当前待发送队列（来自 `queue_update`）。
5. **原生 Extension UI 宿主**：
   - 完整实现 `select`、`confirm`、`input`、`editor` 阻塞交互弹窗，向 Pi 返回规范 `extension_ui_response`；
   - 完整呈现 `notify` 气泡、`setStatus` 底栏状态胶囊、`setWidget` 编辑器上方/下方提示块、`setTitle` 窗口标题和 `set_editor_text` 预填输入框。
6. **原生状态底栏**：
   - 显示连接状态（已连接 Pi 版本 / 未配置模型提醒 + 一键说明 `pi auth login`）；
   - 下拉切换模型（`get_available_models` / `set_model`）与思考深度（`get_available_thinking_levels` / `set_thinking_level`）；
   - 显示 Token 消耗、费用与上下文窗口使用百分比（`get_session_stats`），附带一键手动 `/compact` 压缩与原生 HTML 导出（`export_html`）。
