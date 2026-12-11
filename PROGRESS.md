# Pi Shell · 开发交接班日志（PROGRESS）

> 新开对话时只需发：`先读 @README.md 和 @PROGRESS.md，接着往下开发` 即可无感续接。

## 📍 当前所处阶段
- **阶段**：✅ 第一版（MVP · 纯原生 Electron 桌面壳子）全部 5 步开发完成并验收通过！

## ✅ 已完成清单
- [x] 统一在 `D:\aiwork\` 下创建环境与项目目录（保护 C 盘）：
  - `D:\aiwork\dev-env\npm-global`、`npm-cache`、`electron-cache`
  - `D:\aiwork\piwork\pi-agent`（已写入用户级环境变量 `PI_CODING_AGENT_DIR`）
  - `D:\aiwork\piwork\pi-shell`
- [x] 安装官方最新版 `@earendil-works/pi-coding-agent` (`v1.9.1`) 并验证 `pi.cmd --version`
- [x] 通读官方 `rpc.md`、`rpc-commands.md`、`rpc-extension-ui.md`、`json.md`、`message-types.md`、`session-format.md`
- [x] 建立防失忆协作文档（`.agents/rules/project-rules.md`、`.gitignore`、`README.md`、`PRD.md`、`PROGRESS.md`）
- [x] Step 3：搭建 Electron 35 + Vite + React + TypeScript 桌面壳子，实现严格按 `\n` 分帧的 `PiRpcBridge` 与零私有数据库磁盘 `.jsonl` 会话扫描器 `sessionScanner`
- [x] Step 4：完成流式对话渲染、Thinking 折叠、4 工具极简卡片（`edit` 自动高亮行级红绿 Diff）、Steer/FollowUp 运行中插话排队、原生分支树抽屉（`get_tree` + `fork`）与完整 Extension UI 宿主
- [x] Step 5：完成真实 `PiRpcBridge` 端到端集成自测、1280×820 桌面界面可视化验收（零报错）并生成一键双击启动脚本 `启动PiShell.bat`

## 🚧 下一步使用与扩展建议
- [ ] 在客户端内点「原生账号登录 (pi auth)」或终端运行 `pi auth login` 配置你的模型 API Key / OAuth
- [ ] 体验一段时间后，按实际习惯增补快捷键或打包独立 `.exe` 安装程序（Electron Builder）
