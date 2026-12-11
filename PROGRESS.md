# Pi Shell · 开发交接班日志（PROGRESS）

> 新开对话时只需发：`先读 @README.md 和 @PROGRESS.md，接着往下开发` 即可无感续接。

## 📍 当前所处阶段
- **阶段**：Step 2 — 核实 Pi v1.9.1 原生 RPC 协议并初始化项目仓库（进行中）

## ✅ 已完成清单
- [x] 统一在 `D:\aiwork\` 下创建环境与项目目录（保护 C 盘）：
  - `D:\aiwork\dev-env\npm-global`、`npm-cache`、`electron-cache`
  - `D:\aiwork\piwork\pi-agent`（已写入用户级环境变量 `PI_CODING_AGENT_DIR`）
  - `D:\aiwork\piwork\pi-shell`
- [x] 安装官方最新版 `@earendil-works/pi-coding-agent` (`v1.9.1`) 并验证 `pi.cmd --version`
- [x] 通读官方 `rpc.md`、`rpc-commands.md`、`rpc-extension-ui.md`、`json.md`、`message-types.md`、`session-format.md`
- [x] 建立防失忆协作文档（`.agents/rules/project-rules.md`、`.gitignore`、`README.md`、`PRD.md`、`PROGRESS.md`）

## 🚧 下一步计划
- [ ] 完成 `pi-shell` 首次 Git 存档
- [ ] Step 3：搭建 Electron + Vite + React + TypeScript 工程与原生 RPC 进程桥（`piRpcBridge.ts`）
- [ ] Step 4：实现原生树状会话管理、流式对话、4 工具红绿 Diff 卡片与 Steer/FollowUp 排队
- [ ] Step 5：实现完整 Extension UI 宿主、状态底栏、模型/思考切换与实机可视化验收
