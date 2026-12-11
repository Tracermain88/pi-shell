# Pi Shell · 开发交接班日志（PROGRESS）

> 新开对话时只需发：`先读 @README.md 和 @PROGRESS.md，接着往下开发` 即可无感续接。

## 📍 当前所处阶段
- **当前版本**：`v0.2.0`
- **阶段状态**：✅ **第二版（v0.2.0 · Windows 产品化视觉重塑、模型卡片设置中心、一键热更新与原生附件系统）** 全部开发、编译与 `1280×820` 全窗口视觉验收（`ConsoleErrors: 0`）高标准通过！

---

## ✅ 已完成里程碑清单

### 第一阶段：v0.1.0 纯原生 MVP 底座
- [x] 统一在 `D:\aiwork\` 下创建环境与项目目录（100% 保护 C 盘）：
  - `D:\aiwork\dev-env\npm-global`、`npm-cache`、`electron-cache`
  - `D:\aiwork\piwork\pi-agent`（已写入用户级环境变量 `PI_CODING_AGENT_DIR`）
  - `D:\aiwork\piwork\pi-shell`
- [x] 安装官方最新版 `@earendil-works/pi-coding-agent` (`v1.9.1`) 并核对官方 `rpc.md`、`rpc-commands.md`、`rpc-extension-ui.md`、`json.md`、`message-types.md`、`session-format.md`
- [x] 建立防失忆协作文档（`.agents/rules/project-rules.md`、`.gitignore`、`README.md`、`PRD.md`、`PROGRESS.md`）
- [x] 搭建 Electron 35 + Vite 6 + React 18 + TypeScript 桌面壳子，实现严格按 `\n` UTF-8 分帧的 `PiRpcBridge` 与零私有数据库磁盘 `.jsonl` 会话扫描器 `sessionScanner`
- [x] 完成流式对话渲染、Thinking 折叠、原生 4 工具折叠卡片（`edit` 行级红绿 Diff）、Steer/FollowUp 运行中插话排队、原生分支树抽屉（`get_tree` + `fork`）、完整 9 类 Extension UI 宿主及双击启动脚本 `启动PiShell.bat`

### 第二阶段：v0.2.0 Windows 原生产品化全面升级
- [x] **产品契约与 Windows 安装包分发（`src/types/pi.ts` / `package.json` / `build/icon.svg` / `PRD.md`）**：
  - 扩展 `PiShellApi` 与模型目录、凭证状态、内核更新、多模态/文件附件完整共享类型契约；
  - 新建 512×512 曜石黑几何 `π` 品牌矢量图标 `build/icon.svg`；
  - 在 `package.json` 完成 `dist:win` 与 `electron-builder` Windows 分发配置（`appId: com.pishell.native`，同时构建 **NSIS 自定义目录安装器** `oneClick: false` + `allowToChangeInstallationDirectory: true` 支持用户自由安装到 D 盘，以及 **Portable 免安装便携版**）；
  - 升级 `PRD.md` 至 v2.0 完整产品设计规范。
- [x] **18 家官方原生模型小卡片设置中心（`src/constants/providers.ts` / `ProviderIcons.tsx` / `SettingsModal.tsx`）**：
  - 100% 依据 Pi v1.9.1 官方 `providers.md`、`subscriptions.md` 与 `models.md` 收录 18 家原生提供商（`subscription` 订阅免按量套餐 7 家、`api_key` 官方直连/网关 10 家、`local` 本地 Ollama/llama.cpp 免 Key 端点 1 家，绝无非原生虚构渠道）；
  - 为全部 18 家提供商定制 32×32 高辨识度矢量 SVG 品牌图标；
  - 打造 Linear / Raycast 级左右双栏设置弹窗（`Ctrl+,` 或顶栏独立设置按钮直达），2 列小卡片网格 + 平滑自动滚入可视区的内联配置面板，真实读写 `<agent-dir>/auth.json` 与 `<agent-dir>/models.json`（API Key 严格首尾保留脱敏如 `sk-•••6789`），保存后主界面模型列表即时热同步。
- [x] **Pi 内核版本检测与无锁死一键热更新（`electron/updaterAndAuth.ts` / `main.ts` / `preload.ts`）**：
  - `checkPiUpdate()` 自动识别本机 `pi` 版本并带超时保护对比 npm 官方源最新版（离线容错不崩）；
  - `runPiUpdate()` 更新前自动安全停止当前 `PiRpcBridge` 释放 Windows 文件占用，执行官方 `pi update --all`（含 npm 全局覆盖兜底），回显实时终端日志并在升级完成后自动热重连当前会话。
- [x] **极简桌面顶栏美学与多维无损原生附件系统（`TopHeader.tsx` / `Composer.tsx` / 全工作台精修）**：
  - 新建 48px 极简顶栏 `TopHeader.tsx`（左侧侧栏折叠开关、会话标题、工作区快捷胶囊；右侧仅保留「更新 Pi」状态胶囊、「分支树」开关、独立「设置」按钮 3 个高质感入口）；
  - 全面升级 `Composer.tsx`：支持左下角「附件」多选对话框、「图片」选择、`Ctrl+V` 剪贴板粘贴截图、全区域 Drag & Drop 拖拽（Electron 32+ `webUtils.getPathForFile` 真实磁盘路径提取）以及输入 `@` 秒级模糊搜索工作区文件（`listWorkspaceFiles`）；
  - 100% 尊重模型原生能力：图片走 `images: PiImageContent[]` 原样透传，普通代码/文档文件仅拼装干净的 `Attached files in workspace (read as needed):` 路径清单头，由 Pi 原生 `read` 工具按需精准读取，绝不硬塞大文件污染上下文；
  - 完成 `npm.cmd run build` 全量零报错构建、`node -e` 原生后端实测（C 盘零污染）及 `1280×820` 全窗口视觉截图验收（`ConsoleErrors: 0`）。

---

## 🚧 后续可选演进方向
- [ ] 需要正式生成 Windows `.exe` 安装包发行产物时，在有网环境下安装打包器依赖并执行 `npm.cmd run dist:win`（产物输出至 `release/` 目录）
- [ ] 根据日常高频研发需求，按需接入自定义 Pi Extensions 或团队内部 MCP 工具（Pi Shell 已通过 `get_commands` 与 `ExtensionUiHost` 原生自动支持，无需改壳子代码）
