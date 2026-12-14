# Pi Shell · 开发交接班日志（PROGRESS）

> 新开对话时只需发：`先读 @README.md 和 @PROGRESS.md，接着往下开发` 即可无感续接。

## 📍 当前所处阶段
- **当前版本**：`v1.4.0`（本地开发主线已含第二十一~二十三阶段：Office 文档预览 + D 盘跨 Agent 共享技能库 + 动态轨迹真值同步修复 + 极简能力栏与技能页，待后续统一发版推送）
- **阶段状态**：✅ **第二十三阶段（动态轨迹真值同步修复 + 极简能力栏/技能页重构 + DeepSeek Flash & Carbon 双模型蜂群评审复验）** 已通过 `RE_AUDIT_PASS=true`（0 P0 / 0 P1 / 0 P2）全量验收！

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

### 第三阶段：Antigravity 2.0 极简界面重塑、双轨更新中心与 Windows 桌面快捷图标
- [x] **Antigravity 2.0 一体化极简工作台与内聚型对话框（`TopHeader.tsx` / `SessionSidebar.tsx` / `Composer.tsx` / `MessageList.tsx` / `ToolCallCard.tsx` / `App.tsx`）**：
  - 启用 Electron `titleBarStyle: 'hidden'` + Windows 原生右上角 `titleBarOverlay`（高 40px），前端 `TopHeader` 预留 `pr-[144px]` 系统按钮安全区并移除所有笨重边框胶囊，仅按需渲染微蓝点 `有更新`、无框 `分支树` 与有对话时才展示的 `导出 HTML` 图标；
  - 左侧栏升级为 `248px` `#F8F9FA` 通顶设计（仅保留 `π Pi Shell` 纯净标识、轻盈单行 `+ 新建对话`、简短工作区选择器、无框单行历史对话条目及底部纯净单行 `⚙ 设置`）；
  - 彻底移除底部独立状态栏 `StatusFooter`，将附件、`@` 引用、模型选择微下拉器、思考强度微下拉器、上下文水位百分比与 32×32 圆形 `↑` 发送按钮全部内聚进对话框底部工具行；
  - 彻底清空空会话首屏的 4 张功能宣传卡、口号与徽章，采用 75%+ 留白的 Antigravity 居中首屏（仅保留 `有什么可以帮你的？` 与居中 `Composer`，开始对话后自然沉底并 `740px` 同轴对齐），AI 回复去除黑底方块头像并将 Thinking 改为极简 `▸ 思考过程` 竖线缩进。
- [x] **设置中心零废话瘦身与「外壳 + 内核」双轨更新中心（`SettingsModal.tsx` / `updaterAndAuth.ts` / `main.ts` / `preload.ts`）**：
  - 彻底删除原“为什么 Pi Shell 100% 不损伤模型原生能力”三大块解释文字、`STEP 01/02/03` 说明卡片、各页口号副标题与左下角调试灰框；
  - 新增「软件更新」双轨更新页：同时提供 **Pi Shell 客户端（GitHub 仓库 `owner/repo` 绑定、检查更新、一键拉取构建与 `relaunchApp` 热重启生效）** 与 **Pi Coding Agent 底层内核（`pi update --all` 一键热更新）** 两张极简卡片；
  - 「常规」页精简为「桌面快捷方式（一键在桌面生成图标）」「Pi 数据存储位置」「当前工作区位置」三行纯粹设置项。
- [x] **Windows 原生多尺寸 `.ico` 图标与零黑框桌面快捷方式（`scripts/generate-icon.cjs` / `build/icon.ico` / `Pi Shell.lnk`）**：
  - 纯 Node 超采样抗锯齿生成含 16/32/48/64/256 多尺寸的 `build/icon.ico`（37KB）与 `build/icon.png`（曜石黑 `#18181B` 超椭圆方块 + 纯白几何 `π`），绑定 `AppUserModelID` 与 `electron-builder` Windows 图标配置；
  - 在用户桌面生成 `Pi Shell.lnk`（直连生产版 `dist/index.html`，兜底绑定 `D:\aiwork\piwork\pi-agent`），双击零黑框秒开，并通过 `1280×820` 全窗口 4 图视觉复验（`ConsoleErrors: 0`）与实机桌面窗口热重启验收。

### 第四阶段：多工作区、会话管理、遥测浮卡、实时思考摘要与步骤流程灯
- [x] **常规工作区下拉操作框与多工作区管理（`SettingsModal.tsx` / `SessionSidebar.tsx` / `updaterAndAuth.ts`）**：
  - 设置「常规」页中“当前工作区位置”右侧改为可选下拉操作框（`打开文件夹` / `更换工作区`），并新增「工作区列表」支持添加、一键切换、打开与移出收藏；
  - 左侧栏工作区按钮升级为多工作区下拉切换面板，持久化存储于 `<agent-dir>/pi-shell-meta.json`。
- [x] **会话删除与无损归档（`SessionSidebar.tsx` / `sessionScanner.ts` / `updaterAndAuth.ts`）**：
  - 每条会话悬停显示 `···` 更多菜单（重命名 / 克隆分支 / 归档 / 删除）；
  - 删除优先移入 Windows 回收站（`shell.trashItem`）防误删；归档仅在壳子元数据中打标并收纳至底部 `▸ 已归档 (N)` 折叠区，不破坏原始 `.jsonl` 文件。
- [x] **高频原生 `/` 快捷命令与上下文遥测浮卡（`Composer.tsx` / `ContextTelemetryPopover.tsx` / `App.tsx`）**：
  - 在保留 Pi `get_commands`（`/mcp`、`/llama`、扩展与 Skills）基础上，补齐官方 8 个高频快捷 RPC 命令（`/new`、`/compact`、`/name`、`/tree`、`/clone`、`/export`、`/copy`、`/settings`）；
  - 在对话框底部右侧新增极简遥测微标（`tok/s` 生成速度、Prompt 缓存命中率 `%`、迷你环形上下文占用 `%`），点击展开多色分段进度条与上下文余量详情浮卡及一键压缩。
- [x] **实时思考摘要（Live Focus）与复杂任务步骤流程灯（`MessageList.tsx` / `TaskStepsTracker.tsx`）**：
  - 对话流运行中实时提炼最新思考短句与当前工具动作，思考折叠态直接附带一句话摘要；
  - 多步骤任务（Markdown Checklist 或 `>=2` 步连续工具执行）自动在对话框上方浮现紧凑的步骤流程灯卡片（待办 / 旋转进行中 / 绿勾完成 / 失败），简单问答自动隐藏。

### 第五阶段：原生 Playwright 浏览器能力、三区域拖拽调宽与右上角「执行轨迹」白盒面板
- [x] **原生浏览器能力接入（`@playwright/mcp` + `ui-browser-verify` Skill）**：
  - 全局安装 `@playwright/mcp` 至 `D:\aiwork\dev-env\npm-global`（`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，零 C 盘下载），并写入 Pi 原生 `D:\aiwork\piwork\pi-agent\mcp.json`（复用本机 Chrome、用户目录与输出目录锁定在 D 盘、`exposure: "deferred"` 省 Token 保护缓存），通过 `pi.cmd mcp list` 验证 25 项浏览器工具就绪；
  - 新建原生前端验收技能 `D:\aiwork\piwork\pi-agent\skills\ui-browser-verify\SKILL.md`，让模型在前端/界面修改后按需加载并调用浏览器检查控制台报错与截图验收。
- [x] **主界面 3 大模块水平拖拽调宽（`ResizeHandle.tsx` / `App.tsx` / `SessionSidebar.tsx` / `MessageList.tsx` / `TreeDrawer.tsx`）**：
  - 左侧会话栏（`192–420px`）、中间聊天对话流与输入框列（`520–1320px` 对称拉宽/收紧）、右侧抽屉（`280–600px`）全部支持隐形边界把手拖拽调宽、双击恢复默认宽度，并持久化保存至 `localStorage`。
- [x] **右上角可折叠「执行轨迹摘要」白盒面板（`traceAnalyzer.ts` / `ExecutionTraceDrawer.tsx` / `TopHeader.tsx`）**：
  - 100% 源自 Pi 原生流式事件、会话记录与环境扫描，零额外 Token 消耗；
  - 包含「能力调用概览（待命 vs 点亮对比）」、「00 开局环境快照（规则/Skills/MCP/模型）」、「本轮/全会话执行时间轴（来源归属标签、耗时、报错标红、点击定位跳转主聊天流）」与「文件读写清单汇总」。
- [x] **设置中心「扩展与习惯」页签（`SettingsModal.tsx` / `updaterAndAuth.ts` / `main.ts` / `preload.ts`）**：
  - 支持直接可视化启停原生 MCP 服务、切换工具暴露模式（`deferred` / `direct` / `codemode` / `hidden`）、查看已发现的原生 Skills，以及编辑保存全局 `AGENTS.md`（附一键填入前端浏览器验收习惯模板）并自动热同步 Pi 内核。

### 第六阶段：顶栏内置浏览器、回复复制与右键菜单、链接双模打开与文件卡片右侧预览
- [x] **顶部一键开关「内置浏览器」面板（`BrowserDrawer.tsx` / `TopHeader.tsx` / `electron/main.ts`）**：
  - 顶栏右上角常驻极简「浏览器」按钮，点击即可在右侧展开/收起内置 Chromium `<webview>` 浏览器（Electron `sessionData` 重定向至 `D:\aiwork\dev-env\pishell-browser-data`，绝不膨胀 C 盘），支持前进/后退/刷新/起始页快捷书签、地址栏输入、一键交由外部浏览器打开、左边界平滑拖拽调宽及收起后页面保活驻留。
- [x] **回复复制与全局极简自定义右键菜单（`ContextMenu.tsx` / `MessageList.tsx`）**：
  - 每条 AI 回复底部提供一键「复制」按钮；
  - 选中任意文本右键即可弹出「复制选中内容」（含右键按下瞬间选区保活机制防误清空），同时支持在 AI 回复区域右键「复制整条回复」及输入框内「剪切 / 复制 / 粘贴 / 全选」。
- [x] **回复链接右键双模打开（`MessageList.tsx` / `ContextMenu.tsx` / `electron/main.ts`）**：
  - 自动解析 Markdown `[标题](https://...)` 与裸 `http(s)://` 网址为可交互链接；
  - 右键点击链接同时提供「在客户端浏览器打开」「在外部浏览器打开」「复制链接地址」，左键默认在右侧内置浏览器打开（`Ctrl+左键`走外部浏览器），主进程同步拦截意外导航防劫持主窗口。
- [x] **文件卡片化与右侧实时文件预览抽屉（`FileCard.tsx` / `FilePreviewDrawer.tsx` / `ToolCallCard.tsx` / `ExecutionTraceDrawer.tsx`）**：
  - 用户附件、AI 回复关联/修改的文件以及 `[文件名](file:///...)` / 路径引用均升级为精致可点击的文件卡片；
  - 单击卡片、工具卡「预览」按钮或执行轨迹文件清单即可在右侧展开「文件预览」抽屉，原生支持代码行号与 `#L` 行锚点高亮、Markdown 排版/源码切换、图片缩放预览、HTML/PDF 一键交由内置浏览器渲染，以及复制正文、在资源管理器中显示和默认应用打开。

### 第七阶段：正统高层任务拆解与「执行轨迹」极简分层重塑
- [x] **Pi 原生复杂任务拆解扩展（`D:\aiwork\piwork\pi-agent\extensions\task-steps.ts`）**：
  - 遵循 Pi v1.9.1 官方扩展规范注册 `update_steps` 高层任务拆解工具，仅在复杂多阶段任务由模型自主汇报人话里程碑，状态随原生 `.jsonl` 分支自动持久化。
- [x] **任务计划面板彻底去假存真（`TaskStepsTracker.tsx` / `MessageList.tsx`）**：
  - 彻底移除拿底层工具调用充数的兜底逻辑；输入框上方「任务计划」仅展示真实高层阶段目标（`update_steps` 或规范 Markdown 清单）并配极细进度条，简单问答完全隐藏；同时不在正文流堆砌原始 `update_steps` JSON 工具卡。
- [x] **「执行轨迹」面板去冗分层重塑（`traceAnalyzer.ts` / `ExecutionTraceDrawer.tsx`）**：
  - 移除重复的大字 KPI 卡片与重复罗列的环境框，顶部浓缩为单行能力点亮胶囊条 + 32px 可折叠环境微条；
  - 主体升级为两级竖线时间轴（第一层按本轮思考意图/阶段分组，第二层单行紧凑动作行 + 自动折叠连续同类重试 `×N` + 同步捕捉模型 API 限流异常），底部浓缩为单行折叠「涉及文件」条。

### 第八阶段：AI 原生操控右侧内置浏览器与 v1.0.0 Windows 发行版打包
- [x] **Pi 原生直连右侧内置浏览器（`electron/builtinBrowserBridge.ts` / `templates/extensions/builtin-browser.ts` / `BrowserDrawer.tsx`）**：
  - 主进程建立仅监听 `127.0.0.1:0` 且带一次性 32 字节随机 Bearer Token 鉴权的回环控制桥；
  - 自动分发 `builtin-browser.ts` 扩展，向模型注册 `builtin_browser_open` / `builtin_browser_eval` / `builtin_browser_screenshot` / `builtin_browser_console` 四大原生工具，直接驱动 Pi Shell 右侧 `<webview>` 内置浏览器（完全支持本地 HTML `file://` 与实时截图查看，不再误弹外部 Chrome）；
  - 同步为 `mcp.json` 里的 `playwright` 补齐 `--allow-unrestricted-file-access` 并澄清外部 Chrome 适用边界。
- [x] **v1.0.0 开源发布整理**：新增 MIT `LICENSE`、升级 `package.json` 至 `1.0.0`、移除未使用的旧版 `StatusFooter.tsx`、增强任意 Windows 电脑默认工作区兜底并内置 `templates/` 扩展与 Skill 模板、全面重写 `README.md`。
- [x] **全应用深度体检与 10 项关键稳定性修复**：
  - 彻底移除会触发 Electron Windows 输入焦点死锁的 `window.confirm()`，改用极简应用内删除确认弹窗；
  - 内置浏览器关闭时真正卸载 `<webview>` 释放内存并显式归还主窗口焦点，并新增 `builtin_browser_close` 原生工具支持用时自动弹出、不用时随时关闭；
  - 修复中文 IME 拼音选词按回车误发送消息、拖拽边界离开窗口导致 `userSelect` 残留、文件拖拽遮罩偶发卡死、右上角通知气泡遮挡顶栏按钮、`api.onEvent` 切换工作区后闭包过时、切换会话遥测状态残留、带附件会话标题含英文前缀以及弹窗 `Esc` 快捷键支持。

### 第九阶段：全厂商动态模型目录与实时 `/models` 接口拉取引擎
- [x] **全厂商动态模型同步引擎（`electron/modelCatalogSync.ts` / `electron/main.ts` / `electron/preload.ts`）**：
  - 彻底清除设置中心全部 18 家提供商卡片上的过时硬编码模型名称（如 `DeepSeek-V3`、`Gemini 2.5 Pro`、`Claude Sonnet 4.5`），改为在主进程实时聚合本机 `@earendil-works/pi-ai` 内置 43+ 厂商目录、`models-store.json` 云端缓存与原生 `models.json`，按通用代数评分自动将最新旗舰模型置顶展示；
  - 弥补 Pi RPC 模式不自动联网刷新目录的缺陷：支持冷启动后台静默增量同步（超过 4 小时自动执行 `pi update --models`）、保存 API Key 时自动同步，以及在设置顶栏和每个厂商抽屉提供一键「刷新模型 / 拉取最新模型」；
  - 新增主进程安全直连各厂商官方 `/models` 实时接口能力（支持 DeepSeek / OpenAI / Anthropic / Google Gemini / Moonshot / Kimi / GLM / Qwen / xAI / Groq / Mistral / MiniMax / OpenRouter 及本地 Ollama `/v1/models` + `/api/tags`），自动过滤非对话模型并安全追加新模型至原生 `models.json`（绝不覆盖 Pi 内置模型的高精度元数据），同时提供按需一键启用与手动输入内测模型 ID 能力；
  - 修复 Moonshot 原生提供商 ID 映射错误（由无效的 `moonshot` 修正为 Pi v1.9.1 原生 `moonshotai-cn`，并保留旧配置兼容迁移与矢量图标适配）。
- [x] **对话框模型选择器与设置面板升级（`Composer.tsx` / `SettingsModal.tsx` / `App.tsx`）**：
  - 对话框模型按钮与下拉列表优先展示人类可读版本名（如 `DeepSeek V4.1 Flash`）并附带上下文窗口徽标（`1M` / `128K`）与等宽 API ID、多厂商自动分组、超过 8 个模型自动提供搜索框，底部新增一键「刷新」按钮；
  - 设置中心每张厂商卡片实时展示动态最新模型与 `+N` 数量徽标，展开抽屉支持查看当前模型、一键直连厂商拉取最新模型、点击启用新发现模型以及手动添加/移除自定义模型 ID。
- [x] **超长思考过程独立可控滚动框与历史阅读防打断（`MessageList.tsx`）**：
  - 思考过程展开后置于独立边框滚动容器内（默认 `max-h-[260px]`，超长思考提供「拉高 460px / 紧凑 260px」一键切换与「复制」按钮，内置 `overscroll-contain` 防滚动穿透），流式思考仅当用户位于思考框底部附近时自动跟随；
  - 主聊天流流式输出期间同步判断用户是否正在向上翻看历史消息，避免强行拉回底部打断阅读。

### 第十阶段：Pi 原生全量 4 层分层轨迹（「简版抽屉 ↔ 主画布全景复盘」）
- [x] **Pi 原生单源全量轨迹引擎（`src/types/trace.ts` / `src/utils/liveTelemetryStore.ts` / `src/utils/sessionTraceBuilder.ts`）**：
  - 全面对接 Pi v1.9.1 原生 `get_entries`（含 `since` 游标增量拉取与防乱序保护）及全部 11 种持久化条目，沿 `leafId -> parentId` 精准回溯活跃分支（彻底隔绝废弃分支串味并标记分叉点 `branchFork`）；
  - 完整还原 `message: system` 分段提示词（自动剥离 XML 外壳 + 中文标题 + Token 估算）与中途热更新 Diff、工具装载/增删清单、压缩前历史无损归档（`archivedTurns`）、`ContextEditEntry` / `LabelEntry` / `BranchSummaryEntry` / `UsageEntry (cache_warm)` / `nestedCalls` 嵌套子调用；
  - 新建按 `sessionId` LRU 5 桶隔离的 `LiveTelemetryStore` 捕获实时精确 TTFT、思考耗时、官方工具 `durationMs` 及瞬态重试/异常，并在历史重载时诚实标注 `~` 推算标识；严守 `Usage.reasoning` 不二次叠加及按轮次剔除用户空闲的有效耗时核算；
  - 采用双层 `useMemo`（`buildPersistedSessionTrace` + `overlayLiveStreamingTrace`）保证高频流式吐字零全量重算。
- [x] **4 层渐进披露全景复盘与双态无缝切换（`src/components/trace/*` / `ExecutionTraceDrawer.tsx` / `TopHeader.tsx` / `MessageList.tsx` / `App.tsx`）**：
  - **每次打开默认进右侧「简版」窄抽屉**，支持 `[⤢ 全景]` 与单步 `[详情 ↗]` 无缝切入主画布「全景复盘」（原聊天区通过 CSS `hidden` 原地保活，零丢失未发附件与滚动位）；顶栏提供 `[← 返回对话]` 与分层 `Esc` 快捷返回；
  - 全景工作台完整呈现 **第 0 层开局装备与系统提示词底座**、**第 1 层 5 项总账与可点击定位的彩色耗时占比条**、**第 2 层按轮次「你问 → AI 想 → AI 做 → AI 答」故事线 + 压缩归档夹 + 里程碑横幅**、**第 3 层右侧 `[白话详情 | 原始数据 (JSON)]` 双页签检查器**（7 类定制视图、红绿 Diff、内联图片预览与 Base64/大字段折叠保护）；
  - 通过 Carbon (`gemini-4-carbon-high`) 与主控两轮严格代码审计 + 1280×820 9/9 Playwright 全链路实景验收（`ConsoleErrors: 0`）。

### 第十一阶段：顶栏独立「对话 | 轨迹」切换栏与扁平双栏轨迹美学重塑
- [x] **顶栏单一主视图切换栏（`TopHeader.tsx` / `App.tsx`）**：
  - 参照 DeepSeek Harness (`dsh`) 在顶栏左侧直接提供独立的 **`对话 | 轨迹`** 分段切换栏，彻底移除冲突的双重入口（取消原先 `[← 返回对话]`、`[全景轨迹]` 徽标、右侧重复 `[轨迹]` 按钮及右侧窄抽屉）；
  - 切入「轨迹」时原聊天区继续通过 CSS `hidden` 原地保活，未发送草稿、附件与历史滚动位 100% 不丢失，按 `Esc` 仍支持逐层退回「对话」。
- [x] **彻底扁平化双栏布局与默认简版（`TracePanoramaView.tsx` / `TraceStorylineList.tsx` / `TraceInspectorPanel.tsx`）**：
  - 彻底清除原先顶部 ~480px 的多层盒装卡片堆叠（移除独立子标题栏、开局装备大卡片、5 格 KPI 九宫格、圆角搜索盒、黄色归档箱与彩虹药丸里程碑），压实为 **仅 2 条纤薄顶条（总高 70px）+ 91% 视口高度的纯白扁平双栏**；
  - **Strip 1 (40px)**：左侧 **`简版 | 全量`** 切换（**默认进简版**，3 秒看清核心动手、改文件、答复与异常；1 键切全量无损展开全部 11 类 Pi 原生条目）+ 单行纯文本总账（耗时 / 轮次与动手 / Token 与缓存省流率 / 可点击弹出预览的文件浮层 / 脑容量微条）+ 右侧 `全会话 | 本轮`、`全折`、`刷新`；
  - **Strip 2 (30px)**：全宽 6px 交互式彩色耗时时间轴 + 单行极简图例（悬停绝对定位浮层零抖动，点击自动展开并跳转对应步骤）；
  - **左列扁平账本**：34px 无框搜索与克制筛选发丝栏 + 第 0 行 **`开局装配`** 单行入口（点击直接在右侧检查器呈现身份/规矩/工具与 MCP/技能点亮状态/热变更与分段系统提示词）+ 纯白 1px 分割线平铺轮次与对齐步骤行（选中采用 Linear/Antigravity 左侧 2px 深色指示条，1280×820 首屏直达所有核心步骤）；
  - **右列扁平检查器**：改用清爽下划线双页签（`白话详情` | `原始数据 (JSON)`），切换节点自动重置滚动位，保留全部红绿 Diff、内联图片预览、Token 账单与 Base64 折叠搜索能力；
  - 通过 `npm.cmd run build` 零报错构建与 `1280×820` 6/6 Playwright 交互与视觉截图复核（`ConsoleErrors: 0`、`Overflow: 0`）。

### 第十二阶段：内置浏览器加固、D 盘官方 Git Bash 原生接入与四大纯原生高频特性
- [x] **彻底消除外部 Chrome 误弹与内置浏览器自愈加固（`electron/builtinBrowserBridge.ts` / `BrowserDrawer.tsx` / `templates/extensions/builtin-browser.ts`）**：
  - 为 `@playwright/mcp` 补齐 `--headless` 防静默拉起外部 Chrome，并加固主进程 `web-contents-created` 监听与原子 `wcId` 绑定，解决内置浏览器首次打开时序竞争与关闭后状态残留问题。
- [x] **D 盘官方 PortableGit 与 Pi 原生 `shellPath` 环境配置（`electron/piRpcBridge.ts` / `electron/updaterAndAuth.ts` / `SettingsModal.tsx`）**：
  - 在 `D:\aiwork\dev-env\PortableGit` 部署官方 PortableGit（零 C 盘占用），并写入 Pi 官方 `settings.json` 的 `shellPath`（激活原生 `env` 传输避免 Windows 8KB/多行截断）；在 `设置 → 常规` 新增「命令行环境」状态检测、一键选定 `bash.exe` 与切换 PowerShell 能力。
- [x] **多会话后台并发 Worker 池（`electron/piWorkerPool.ts` / `electron/main.ts` / `SessionSidebar.tsx` / `App.tsx`）**：
  - 升级单桥接器为最多 5 并发原生 `pi --mode rpc` Worker 池：正在流式推理或跑命令的会话在切换对话 / 新建对话时自动无损转入后台继续运行，切回时 0ms 热接管并自动重放挂起的 `extension_ui_request` 确认弹窗；空闲后台 Worker 完成后 30 秒自动优雅回收释放内存；
  - 左侧会话列表实时显示极简状态圆点（蓝色呼吸=后台运行中、绿色=已完成未读、琥珀色呼吸=等待确认），点入后自动清除未读态。
- [x] **当前工作区「改动总览 / Git Diff 复核抽屉」（`electron/gitChanges.ts` / `GitChangesDrawer.tsx` / `TopHeader.tsx` / `App.tsx`）**：
  - 顶栏新增克制「改动 N」入口，打开扁平右侧抽屉查看当前分支、总计 `+新增/-删除`、全部改动文件（`M`/`A`/`U`/`D`/`R`，`-c core.quotepath=false` 与 `-z` 100% 兼容中文及空格路径）以及红绿行号 Diff；
  - 支持一键预览完整文件、内联二次确认撤销单文件改动（未跟踪新文件安全移入 Windows 回收站 `shell.trashItem`）以及底部**严格仅限本地**的 `git commit` 提交条（绝不擅自 push）。
- [x] **后台任务完成 Windows 原生桌面提醒（`electron/piWorkerPool.ts` / `electron/updaterAndAuth.ts` / `SettingsModal.tsx`）**：
  - 后台并发任务完成、前台长任务（≥3s）在窗口失焦时完成、或会话等待扩展交互确认时弹出 Windows 原生桌面通知，点击通知直接聚焦窗口并切回对应会话；在 `设置 → 常规` 提供持久化开关。
- [x] **输入框原生 `!` / `!!` 快捷终端命令（`Composer.tsx` / `MessageList.tsx` / `App.tsx`）**：
  - 直连 Pi 官方 RPC `bash` / `abort_bash` 协议与 `bash_execution_update`（`delta`）实时流：输入 `!命令` 执行并纳入下一轮对话上下文，输入 `!!命令` 仅本地运行不占 AI 上下文；输入框展示清晰模式条与「停止命令」按钮，消息流渲染实时输出卡片与落盘结果（含 `仅本地` 徽标与彩色退出码）；
  - 通过后端实测（`gitChanges.js`、`PiWorkerPool` 并发状态机、真实 Pi RPC `bash`/`abort_bash`）与 `1280×820` 全窗口 Playwright 交互视觉验收（`ConsoleErrors: 0`、`Overflow: 0`）。

### 第十三阶段：对标旗舰桌面 Agent 的 6 项纯原生进阶打磨
- [x] **零依赖 GFM Markdown 渲染与柔和代码语法高亮（`src/components/MarkdownRenderer.tsx` / `MessageList.tsx`）**：
  - 完整支持 GFM 对齐表格、分级标题（`#`~`####`）、有序/无序与任务复选列表、引用块、分割线、加粗/斜体/删除线与多语言代码块语法高亮（含 Diff 红绿着色与一键复制），保留 `file://` 点击预览与链接内置浏览器跳转；零外部依赖、零 `dangerouslySetInnerHTML`。
- [x] **全局快捷面板 `Ctrl+K` 与原生 `.jsonl` 全文历史检索（`electron/sessionScanner.ts` / `CommandPaletteModal.tsx`）**：
  - 按 `Ctrl+K` 或点侧边栏检索图标呼出极简命令浮层，直接读取原生 `.jsonl` 检索全部历史会话标题与正文命中片段（零私有数据库），同时支持一键触发常用动作、切换工作区与模糊切模型。
- [x] **气泡悬停「编辑重发」与零污染纯 Git 轮次代码检查点回滚（`electron/gitCheckpoints.ts` / `MessageList.tsx` / `App.tsx`）**：
  - 每次在 Git 仓库发送提问前，通过 D 盘临时 `GIT_INDEX_FILE` + `git write-tree` 生成无感只读快照（绝不污染 `git log`、`git stash` 与真实暂存区）；悬停用户消息可一键「编辑重发」（原生 `fork`）或展开检查点菜单选择「回滚代码并分叉对话」（自动先留保护快照，新增多余文件移入 Windows 回收站）。
- [x] **D 盘 Git Worktree 并发隔离工作区（`electron/gitWorktrees.ts` / `SessionSidebar.tsx` / `GitChangesDrawer.tsx`）**：
  - Git 仓库下侧边栏「新建对话」旁提供隔离分支按钮，通过标准 `git worktree add` 在 D 盘 `<agent-dir>/worktrees/` 开辟独立分支目录并发运行，彻底避免同仓多任务互覆盖；在右侧 Git 抽屉提供一键纯本地「合并回主分支」与内联确认清理。
- [x] **外部开发工具一键接力（`electron/promptTemplatesAndApps.ts` / `SessionSidebar.tsx` / `GitChangesDrawer.tsx`）**：
  - 在工作区下拉菜单、Git 抽屉顶栏及 `Ctrl+K` 面板提供一键打开 **VS Code / Windows Terminal (PowerShell 回退) / 资源管理器**，保持壳子轻盈不臃肿。
- [x] **Pi 原生指令模板库管理（`electron/promptTemplatesAndApps.ts` / `SettingsModal.tsx`）**：
  - 在 `设置 → 扩展与习惯` 新增 `原生指令模板 (prompts/*.md)` 卡片，支持新建、编辑、示例 `/review` 与回收站删除，保存后立即通过 Pi 原生 `/命令名` 生效；
  - 全部通过真实临时 Git 仓库后端实测（`BACKEND_6UPGRADES_PASS=true`）与 `1280×820` Playwright 全窗口视觉交互验收（`QA_6UPGRADES_PASS=true`、`ConsoleErrors: 0`、`Overflow: 0`）。

### 第十四阶段：v1.2.0 发布前全仓深度体检与 24 项 P0/P1/P2 稳定性修复
- [x] **彻底根除 7 项 P0 级高危缺陷 + `ContextTelemetryPopover` 空链崩溃**：
  - 修复 `SessionSidebar.tsx` 收起侧边栏时 `useMemo` 位于早退 `return null` 之后的 React Hooks 顺序崩溃，并在 `src/main.tsx` 挂载全局 `AppErrorBoundary`；
  - 修复 Windows NTFS 大小写不敏感场景下改名保存 Prompt 模板（`Review.md → review.md`）误自删文件，以及回滚 Git 检查点误把仅改大小写的已恢复文件移入回收站（同步收紧路径越界校验）；
  - 修复 `updaterAndAuth.ts` `readJsonObjectSafe` 未捕获损坏 JSON 导致主进程启动崩溃；修复 `PiWorkerPool` 在 `prompt` 抛错或扩展返回 `disposition: "handled"` 时永久卡死 `isStreaming = true`；
  - 修复 `package.json` 打包态 `asarUnpack`（`build/icon.ico` / `build/icon.png`）、Windows Portable 桌面快捷方式指向 `%TEMP%` 失效及 Toast 通知图标不可读问题；
  - 修复 `gitChanges.ts` 撤销 `renamed` 文件必然失败、空仓库撤销 `added` 破坏索引、以及文件描述符泄漏；修复 `ContextTelemetryPopover.tsx` 读取 `sessionStats?.tokens?.xxx` 缺少可选链的渲染崩溃。
- [x] **加固 15+ 项 P1/P2 竞态、文件锁、安全与交互细节**：
  - `PiWorkerPool` 增加 `activateSession` 串行队列、消除前台转后台双重占位窗口、改用不可变 `slotId` 作 Map Key，并补齐 `disposeSession`（删会话前停 Worker）与 `stopWorkersInDir`（清 Worktree 前释 Windows 目录锁）；
  - `PiRpcBridge` 缓存启动入口并隔离过期子进程事件、Windows 超时强杀走 `taskkill /T /F`；`builtinBrowserBridge` 改用 `pathToFileURL`（兼容 `C#`/`?`/`%`）、`/eval` 加 15s 超时、`/screenshot` 复检销毁态并在主进程接管 `<webview>` 弹窗；
  - 修复点击当前活跃会话/通知误清流式状态、切会话未清扩展弹窗与附件、`liveTelemetryStore` 在 `agent_settled` 收口、`TracePanoramaView` 渲染期调父 `setState`、右键菜单支持密码框粘贴、检查点发消息前 `await`（限 1.8s）与点击外部关闭、以及 `MarkdownRenderer` 不再误把 `Node.js`/`Next.js` 当成文件胶囊；
  - 全部通过 4 套自动化回归测试（`POOL_TEST_ALL_PASS=true`、`BACKEND_6UPGRADES_PASS=true`、`AUDIT_FIXES_ALL_PASS=true`、`QA_6UPGRADES_PASS=true`、`qa-trace-redesign` 6/6 PASS），升级至 **`v1.2.0`** 并发布至 GitHub。

### 第十五阶段：五大旗舰纯原生扩展与可视化协作升级（零私有数据库 · 零私改 System Prompt）
- [x] **交互选择题澄清卡片（`templates/extensions/ask-question.ts` / `ExtensionUiHost.tsx`）**：
  - 对标 Antigravity `ask_question` / Claude Code `AskUserQuestion`，通过官方 `pi.registerTool("ask_question")` 注册结构化决策工具；在桌面端通过官方 RPC `ctx.ui.input` 协议封装渲染为支持单选/多选、`✨ 推荐` 标签与自定义补充输入的极简决策卡片，在纯终端 `pi` 下自动降级为原生 `ctx.ui.select`。
- [x] **联网搜索与纯净网页正文抓取（`templates/extensions/web-tools.ts` / `promptTemplatesAndApps.ts` / `SettingsModal.tsx`）**：
  - `web_fetch` 完全免配置、零费用，自动提取 `<main>`/`<article>` 并清洗 `<script>`/`<style>`/`<nav>` 为清爽 Markdown 正文；
  - `web_search` 采用双档架构：开箱默认免配置免费开放源（Bing RSS / DuckDuckGo 静态页回退），同时在 `设置 → 扩展与习惯` 提供「联网搜索服务 (web_search)」卡片按需升级 **博查 Bocha / Tavily / Brave Search** API Key（落盘 D 盘 `pi-shell-web-search.json`，后端严格脱敏展示绝不返明文）。
- [x] **独立只读子代理外包工具（`templates/extensions/subagent.ts`）**：
  - 注册 `run_subagent` 工具，拉起独立隔离原生子进程（`pi --mode json --no-session --tools read,grep,find,ls`）完成大规模仓库调研与代码审查，仅将精炼结论返还主会话以保护 Prompt 缓存命中率，内置 `PI_SUBAGENT_DEPTH=1` 防套娃递归锁与中断信号联动清理。
- [x] **纯原生「Plan 只读规划模式 + 高危操作安全护栏」（`templates/extensions/safety-and-plan.ts` / `Composer.tsx` / `ExtensionUiHost.tsx`）**：
  - 注册零 Token 原生命令 `/mode auto | guard | plan` 并同步底部极简模式微下拉胶囊（`全自动` / `护栏` / `规划`）；
  - `plan` 模式通过官方 `pi.setActiveTools()` 从工具层物理锁定为只读，模型调研完调用 `submit_plan` 弹出结构化实施计划审批卡片，点击「批准并开始执行」后自动恢复读写工具；
  - `guard` 模式通过官方 `tool_call` 前置拦截高危终端命令（`rm -rf` / `git reset --hard` / `git push -f` / `DROP TABLE` 等）与跨工作区写入，弹出红盾「安全护栏拦截」确认框放行或拒绝。
- [x] **Mermaid 流程图 / 思维导图 / 时序图原生矢量渲染（`src/components/MermaidBlock.tsx` / `MarkdownRenderer.tsx`）**：
  - 采用动态 `import('mermaid')` 独立分包（首屏体积零膨胀）+ `securityLevel: 'strict'`，对话内 ` ```mermaid ` 自动渲染为高清 SVG，内置「图表 | 源码」切换、全屏缩放灯箱、一键复制与导出 SVG；
  - 同步优化 `ToolCallCard.tsx` 与 `TaskStepsTracker.tsx` 对五大新工具的中文摘要识别；通过真实 Pi RPC 6 扩展 0 报错加载验证（`VERIFY_5EXTENSIONS_ALL_PASS=true`）、`1280×820` 全套 Playwright 视觉交互验证（`QA_5AGENT_TOOLS_PASS=true`、`Overflow: 0`、`ConsoleErrors: 0`）及既有审计回归全绿（`AUDIT_FIXES_ALL_PASS=true`），升级至 **`v1.3.0`** 并发布至 GitHub。

### 第十六阶段：v1.3.0 Carbon 四路蜂群全量深度审查与 19 项真机实测缺陷彻底根除
- [x] **根除 5 项 P0 级高危缺陷**：
  - **Plan 只读模式 4 重加固（`safety-and-plan.ts` / `piWorkerPool.ts`）**：模式与工具基线经 `pi.appendEntry("pi-shell-mode", ...)` 随分支持久化、`session_start` 自动还原并兜底恢复可写工具集，根除重开会话永久物理锁死；后台 Worker 切回前台自动重放 `statuses`/`widgets` 彻底消除前后端失步；从 `READONLY_ALLOWED_TOOLS` 移除 `tool_search` 并改为 `tool_call` 白名单拦截，堵死通过 MCP 动态加载 RCE 工具的逃逸；`isPathOutsideWorkspace` 对齐 Pi 内核路径解析（`@`/`~`/`file://`/`/d/...`/`realpathSync`）堵死写穿 C 盘并消除 `..env` 误报；
  - **修复 `ExtensionUiHost.tsx` 后台重渲染清空弹窗表单**：收敛表单初始化 `useEffect` 依赖为 `[activeDialog?.id]`，拆分 `Escape` 监听至 `useRef`，后台 Toast/状态刷新不再清空 `ask_question` / `submit_plan` 已填内容；
  - **消除 RPC 45s 死锁（`ask-question.ts` / `safety-and-plan.ts` / `builtin-browser.ts`）**：所有 `ctx.ui.input`/`select`/`confirm` 传入 `{ signal }`，弹窗期间点击「停止」或切换会话即刻释放；
  - **全仓消除 Windows `shell: true` 空格路径崩溃与命令注入（`electron/*.ts` / `subagent.ts`）**：全仓 `0` 处 `shell: true`（VS Code 自动解析 `Code.exe`，Pi 优先直跑 `cli.js`，`subagent.ts` 改用 `stdin` 传递多行 Prompt）；
  - **修复 `restoreGitCheckpoint` 真实 `.git/index` 错乱**：含 `git add`/`git rm` 暂存工作区回滚后同步校准索引，根除 `D`+`??` 畸形双条目。
- [x] **根除 11 项 P1 级 + 3 项 P2 级实测缺陷**：
  - **打包瘦身 `198 MB`**：`package.json` `build.files` 增加 `"!node_modules/**/*"`，剔除 `app.asar` 中 `10,342` 个纯前端冗余依赖文件；同步把 `app.setPath('userData', ...)` 迁至 D 盘彻底消除 C 盘 `AppData\Roaming\Pi Shell` 缓存；
  - **根除 `MermaidBlock.tsx` `document.body` 垃圾 SVG 泄漏**：开启 `suppressErrorRendering: true` + 串行渲染队列 + `finally` 清理 `#d${renderId}`；
  - **修复 `web-tools.ts` 6 处超时失效与 `<pre>` 泛型损毁**：改用 `AbortSignal.any` 叠加超时、占位符保护代码块还原 `Array<string>`/JSX、校验码点与 2MB/文本 MIME 上限、拦截 `localhost`/`127.0.0.1` 回环、`free` 配置不穿透环境变量；
  - **修复 `subagent.ts` MCP 进程风暴与吞错假阳性**：补充 `--no-mcp --no-skills --no-prompt-templates`，检测 `message_end` `stopReason === "error"` 透传真实报错并记账 `pi.appendUsage`；
  - **修复联网搜索跨厂商 Key 窜写与泄露（`promptTemplatesAndApps.ts` / `SettingsModal.tsx`）**：升级为按厂商分桶存储 `{ provider, apiKeys }` + 环境变量探测 `envSource`；
  - **修复老用户升级扩展不更新（`main.ts`）与打包版更新检查报 `unconfigured`（`updaterAndAuth.ts`）**：引入 `bundledFileHashes` SHA-256 托管升级、同步 `ui-browser-verify/SKILL.md` 优先内置浏览器、为 `task-steps`/`builtin-browser` 补齐 `promptSnippet`；打包版默认回退解析 `package.json` 仓库地址；
  - **修复多模态图片静默丢失（`modelCatalogSync.ts`）**：为动态模型写入 `input: ["text", "image"]` 并加 `models.json` 串行写锁、重定向过滤 `x-goog-api-key`；
  - **修复 Git 重命名 Diff（`oldPath`）、Windows `git.exe` 探测、Worker 池 `taskkill` 等待与新会话通知补全、`sessionScanner` `>4MB` 含图会话检索、护栏「阻止执行」安全聚焦、`submit_plan` `Esc` 保留意见及流式 `/mode` 拦截**；
  - 10/10 自动化套组全部全绿（5 套新真机破坏性复验 19/19 PASS + `VERIFY_5EXTENSIONS_ALL_PASS` + `AUDIT_FIXES_ALL_PASS` + `QA_5AGENT_TOOLS_PASS` + `POOL_TEST_ALL_PASS` + `BACKEND_6UPGRADES_PASS`），升级至 **`v1.3.1`** 并发布至 GitHub。

### 第十七阶段：Windows 快捷键多文件/文件夹/截图全能粘贴与回复文件卡片去噪
- [x] **完整打通 Windows `Ctrl+V` 快捷键粘贴任意文件、多文件、文件夹与截图（`electron/updaterAndAuth.ts` / `main.ts` / `preload.ts` / `Composer.tsx`）**：
  - 主进程新增 `readClipboardAttachments()`（IPC `pi:read-clipboard-attachments`）：检测到系统剪贴板包含 `FileNameW` / `text/uri-list` 时通过 PowerShell STA `GetFileDropList`（UTF-8 Base64 传输防中文乱码，原生 `FileNameW` 兜底）一次性读取多选文件与文件夹真实路径，无文件时回退读取位图截图；普通纯文本与 Word/Excel 富文本复制 0 干扰；
  - `readDroppedFilePaths()` 同步支持文件夹以轻量目录路径胶囊挂载（点击直接定位打开资源管理器）；
  - `Composer.tsx` 同步支持输入框内 `Ctrl+V` 与主界面空白区全局 `Ctrl+V` 快捷粘贴并自动聚焦输入框。
- [x] **回复正文行内路径排版统一与底部假文件卡片彻底去噪（`MessageList.tsx` / `MarkdownRenderer.tsx`）**：
  - `collectAssistantFileCards()` 不再从回复正文普通反引号中盲目抓取虚构文件（如 `.docx` 内部 `word/document.xml`、`styles.xml`、`fontTable.xml`、`settings.xml`），也不再为纯 `read` 查看重复铺设大卡片，仅保留 `write`（已写入）/ `edit`（已修改）真实产出文件及明确 `file://` 链接；
  - `isLikelyLocalFilePath()` 要求包含明确路径分隔符，裸文件名一律保持纯净行内 `<code>`，带路径分隔符的行内路径采用与 `<code>` 等高对齐的轻盈无图标样式（仅悬停下划线提示可预览）。

### 第十八阶段：杂志级回复排版精修（零 Token · 纯前端视觉升级）
- [x] **中英文排版质感与行内代码去“补丁感”（`src/index.css` / `src/utils/proseDensity.ts` / `SettingsModal.tsx`）**：
  - `code/pre/kbd` 字体栈在等宽拉丁字体后显式补齐现代中文无衬线字体（`PingFang SC` / `Microsoft YaHei UI`），彻底解决 Windows 反引号中文发虚错位问题；行内 `<code>` 去除硬边框改为柔和浅灰圆角底；
  - 引入 `.pi-prose`（默认 `15px` + `1.78` 行高 + 原生 `text-autospace: normal` 盘古之白视觉微距 + `tabular-nums` + 标点避头尾），在 `设置 → 常规` 新增「对话阅读排版」（`紧凑 14px` / `舒适 15px` / `宽松 16px`）实时无刷新切换。
- [x] **标题“上疏下密”呼吸感、GitHub Callout 卡片、懒加载 KaTeX 公式与流式防闪烁（`MarkdownRenderer.tsx` / `MathRenderer.tsx` / `MessageList.tsx`）**：
  - 标题与段落改用“上宽下窄”归属感留白与三级炭灰字重对比；
  - 支持 `> [!NOTE]` / `[!TIP]` / `[!IMPORTANT]` / `[!WARNING]` / `[!CAUTION]` 柔和语义提示卡片；
  - 新增 `MathRenderer.tsx` 动态懒加载 KaTeX（独立异步分包 + 严格 `trust: false` 防 XSS），支持行内 `$...$`/`\(...\)` 与居中块级 `$$...$$`/`\[...\]`（内置价格 `$0.05` 防误判与悬停复制 LaTeX）；
  - 代码块顶栏新增「折行」开关，表格右上角新增悬停「复制表格」按钮，流式输出末尾自动补齐未闭合 `**`/`\`` 标记防闪烁并配柔和呼吸光标；通过 `QA_TYPOGRAPHY_UPGRADE_PASS=true`、`AUDIT_FIXES_ALL_PASS=true`、`QA_PASTE_AND_CLEAN_REPLY_PASS=true`。

### 第十九阶段：渐进式 HTML/SVG 沙箱预览（方案 B+）、排版微调与安装目录专属默认工作区
- [x] **根除每次更新/重启强制复活 `D:\aiwork` 为默认工作区的底层缺陷（`electron/updaterAndAuth.ts` / `electron/main.ts` / `src/App.tsx` / `SettingsModal.tsx` / `.gitignore`）**：
  - 彻底移除主进程与前端初始态中硬编码的 `D:\aiwork` 默认兜底逻辑；
  - `ShellMetaDoc` 新增 `lastWorkspace` 字段与 `resolveStartupWorkspaceDir()`：启动/更新后优先恢复用户上次选用的工作区或收藏列表首位有效目录；在「全部」视图点开旧历史会话时不再把已删除目录静默写回收藏列表；
  - 新增 `getDedicatedDefaultWorkspaceDir()`：仅在全新安装或工作区列表为空时，自动在客户端安装目录下创建专属 `workspace` 子目录（只读安装目录自动降级至 `<agent-dir>\workspace`，开发态加入 `.gitignore` 避免污染仓库）。
- [x] **方案 B+ 纯前端渐进增强——HTML / SVG 沙箱预览卡片（`src/components/ArtifactPreviewBlock.tsx` / `MarkdownRenderer.tsx`）**：
  - 零系统提示词改动、零额外 Token 消耗、不强制 AI 输出特定格式；
  - **` ```svg `**（及含完整 `<svg>` 的 ` ```xml `）：流式输出完成后自动默认展示矢量「预览」，采用静态去脚本消毒 + 零脚本 `<iframe sandbox="">` + 严格 CSP 双层防护，内置「预览 | 源码」切换、全屏缩放灯箱（`40%~240%` + `Esc` 捕获关闭）、导出 `.svg` 与复制源码；
  - **` ```html ` / ` ```htm `**：默认保持语法高亮「源码」（零打扰），顶栏提供「预览 | 源码」切换、`折行`、刷新重演、全屏灯箱与导出 `.html`；预览运行在严格隔离的 `<iframe sandbox="allow-scripts">`（严禁 `allow-same-origin` / `allow-top-navigation` / `allow-popups`），无法访问宿主与本地权限。
- [x] **两处对话排版精细打磨（`src/components/MarkdownRenderer.tsx`）**：
  - 自动识别模型常写的单行纯加粗短小节行（如 `**唯一实质改动**`、`**连带变化**`，自动排除带句末陈述标点的整句总结），赋予清晰的“上疏下密”小节留白；
  - 无序列表改用柔和 `4.5px` 细圆点（二级嵌套自动切换空心细环），与中文正文基线精准垂直居中对齐；通过 `QA_ARTIFACTS_AND_WORKSPACE_PASS=true`、`QA_TYPOGRAPHY_UPGRADE_PASS=true`、`QA_PASTE_AND_CLEAN_REPLY_PASS=true`、`AUDIT_FIXES_ALL_PASS=true`。

### 第二十阶段：4 级上游上下文自动识别、Pi 原生 4 扩展集成与 Carbon 蜂群双轮闭环审查
- [x] **4 级上游上下文窗口与最大输出自动识别链（`electron/modelCatalogSync.ts`）**：
  - 彻底消灭模型上下文硬编码或静默退回 `128K` 的隐患，对任意现存及未来新导入模型全自动识别真实上游 `contextWindow` 与 `maxTokens`：
    1. **第 1 级（上游实时接口全字段解析）**：优先采信实时返回（`raw.contextWindow || known?.contextWindow`），全量解析 `context_length`、`context_window`、`inputTokenLimit`、`max_input_tokens`、`max_context_length`、`max_model_len`、`context_size`、`n_ctx`、`top_provider.context_length`、`limits.context`；本地 Ollama 并发探测 `/api/show`（`Modelfile PARAMETER num_ctx` 优先于 GGUF 默认架构值）；增加 `[1024, 100_000_000]` 合理下界防御拦截中转站以 K 为单位的畸形值；
    2. **第 2 级（Pi 官方实时云端目录）**：保留 `models-store.json` 与内置目录；
    3. **第 3 级（公开上游规格库实时反查）**：免 API Key 按需查询 `models.dev/api.json` 与 OpenRouter 公开目录（30 分钟内存 TTL + D 盘 `<agent-dir>/pi-shell-upstream-specs-cache.json` 离线缓存 + 冲突歧义不误猜），并安全回填存量缺省模型；
    4. **第 4 级（手动指定与来源可观测）**：`SettingsModal` 展示单色窗口徽章（如 `1M` / `200K` / `默认 128K`）与悬停来源说明，手动添加模型支持可选 `contextWindow`（带 `contextWindowManual: true` 保护与 `[1024, 100_000_000]` 前端/后端双校验）。
- [x] **集成 4 个 Pi 官方原生扩展 + `builtin:codemode` 桌面端直连管理（`templates/extensions/{trigger-compact,handoff,bookmark,protected-paths}.ts` / `electron/main.ts` / `updaterAndAuth.ts` / `preload.ts` / `TreeDrawer.tsx` / `SettingsModal.tsx`）**：
  - **`builtin:codemode`**：首次迁移默认启用原生 `settings.json` `defaultTools: ["+codemode"]`（尊重用户后续手动关闭，不复活），在 `设置 → 扩展与习惯` 新增「Pi 原生增强能力」白底卡片一键启停并在空闲态自动热重载；
  - **`trigger-compact.ts`**：运行时实时读取 `ctx.getContextUsage().contextWindow`，采用单调平滑自适应算法（`≤256K` 75%、`256K~600K` 平滑至 360K、`>600K` 按 `max(360K, 40%)` 随 1M→400K / 2M→800K 自然伸缩），支持 `/autocompact`（`auto | percent | tokens | off`）与 `/trigger-compact`；
  - **`handoff.ts`**：100% 沿用官方交接提示词与会话序列化逻辑，完整适配桌面端 RPC 模式（`ctx.ui.input` + 宽屏 `max-w-2xl` `ctx.ui.editor` 弹窗审阅 + `__pi_shell_session_replaced__` 信号清屏重置与 `setImmediate` 异步起跑，彻底避免 45s RPC 超时与新旧会话画布串台）；
  - **`bookmark.ts` + `TreeDrawer.tsx`**：支持 `/bookmark`、`/unbookmark`、`/bookmarks` 书签管理与分支跳转，右侧原生分支树实时展示柔和琥珀书签徽章并提供「仅书签」过滤；
  - **`protected-paths.ts`**：默认拦截 `.env`、`.env.*`、`.git/`、`node_modules/`、`auth.json`、`mcp-auth.json` 的写入/编辑（含 Windows `\\?\` 设备前缀与 NTFS ADS `::$DATA` 流绕过封堵），支持 `/protect` 与设置面板动态增删规则。
- [x] **Carbon 4 路蜂群（`gemini-4-carbon-high`）独立双轮对抗式审查与全量验证**：
  - 第 1 轮对抗审查发现并 100% 根除 1 个 P0（`/handoff` 45s 超时与换会话串台）、4 个 P1（`/bookmark` 实时刷新、`trigger-compact` 动态调低阈值与 90s 冷却重试、中文 IME 回车误触、`contextWindow` 下界防每轮误压）、5 个 P2（混写 `defaultTools` 切换、Codemode 空闲热重载、`editor` 宽弹窗、保存失败回滚与 Ollama `num_ctx` 优先级、Windows NTFS ADS 绕过）；
  - 第 2 轮独立复审 `RE_AUDIT_PASS=true`（0 P0 / 0 P1 / 0 P2）；5 套全量端到端与回归验证全绿（`QA_UPSTREAM_AND_NATIVE_PLUGINS_PASS=true` + 4 套既有回归全绿，真实 `pi --mode rpc` 10 扩展 0 报错加载），升级至 **`v1.4.0`** 并发布至 GitHub。

### 第二十一阶段：右侧文件预览抽屉原生支持 `.docx` / `.xlsx` / `.pptx`（本地 OfficeCLI 沙箱渲染）
- [x] **主进程零临时文件 Office 渲染引擎（`electron/updaterAndAuth.ts` / `src/types/pi.ts`）**：
  - 扩展 `NativeFilePreviewResult` / `FilePreviewResult`，新增 `kind: 'office'`、`htmlContent`、`officeFormat`（`'docx' | 'xlsx' | 'pptx'`）与 `officeEngine`；
  - 新增 `resolveOfficeCliExecutable()`（全链路零 `shell: true`，依次安全探测 `OFFICECLI_PATH`、`D:\aiwork\dev-env\bin\officecli.exe`、`~/.dsh/officecli/officecli.exe`、`~/.officecli/officecli.exe`、`scoop/shims/officecli.exe`、`PATH` 中 `.exe` 与静态解析 `.cmd` 包装器）；
  - 新增 `renderOfficeDocumentToHtml()`：直调 `execFile(exePath, ['view', absPath, 'html'])` 将 Office 文档实时转为自包含、带 CSP 的 HTML5 字符串（零磁盘临时文件、40MB 上限、25s 超时防卡死、`windowsHide: true`），内置按 `absPath|mtimeMs|sizeBytes` 索引的 LRU 8 份内存缓存（冷渲染 `~695ms`、缓存命中 `1ms`），未安装 `officecli` 或异常时优雅降级为「默认应用打开」。
- [x] **右侧抽屉沙箱直览与全屏灯箱（`src/components/FilePreviewDrawer.tsx` / `FileCard.tsx` / `MarkdownRenderer.tsx`）**：
  - 在 `FilePreviewDrawer` 中通过隔离 `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={data.htmlContent} />`（严禁 `allow-same-origin` / `allow-top-navigation` / `allow-popups`）完整呈现 Word 版面、Excel 多 Sheet 切换与 PPT 幻灯片翻页，避免双重滚动条，并在抽屉顶栏提供 `全屏` 按钮进入 `92vw × 88vh` 沉浸灯箱（支持捕获阶段 `Esc` 优先关闭）；
  - `FileCard.tsx` 为 Word（蓝）、Excel（绿）、PPT（橙）补充专属文件图标色标，`MarkdownRenderer.tsx` 放行 `docx|xlsx|pptx` 带路径分隔符行内路径点击即预览；
  - 通过真实中文 `.docx` / `.xlsx` / `.pptx` 全流程自动化与截图验收（`QA_OFFICE_PREVIEW_PASS=true`、`Overflow: 0`、`ConsoleErrors: 0`、`PageErrors: 0`）及核心回归全绿（`QA_UPSTREAM_AND_NATIVE_PLUGINS_PASS=true`、`AUDIT_FIXES_ALL_PASS=true`）。

### 第二十二阶段：OfficeCLI 迁 D 盘跨 Agent 共享、左侧「技能」库、右侧延迟生效「能力」栏与「会话偏好」
- [x] **OfficeCLI 与 11 个官方技能无损迁移至 D 盘跨 Agent 共享底座（`D:\aiwork\agent-shared\`）**：
  - 将 `officecli.exe`（v1.0.163）、`gates.py`/`gates.cmd`、`schema_fix.py` 与全部 11 个官方技能（含新补装的 `morph-ppt-3d`）统一迁至 `D:\aiwork\agent-shared\officecli\` 与 `D:\aiwork\agent-shared\skills\`，顺手清理 C 盘 `33.5MB` 旧版 `officecli.exe.old` 备份；
  - 通过 Windows 原生 NTFS 目录联接（`mklink /J`，占 C 盘 0 字节）、用户级 `PATH`、WindowsApps 垫片与 `.dsh\AGENTS.md` 路径更新实现 100% DSH 保活与全 Agent 单一事实源共享；同步将 `resolveOfficeCliExecutable()` 首位优先级切至 D 盘路径。
- [x] **纯原生按会话隔离装载与防误触延迟生效后端（`electron/skillsLibrary.ts` / `piRpcBridge.ts` / `piWorkerPool.ts` / `updaterAndAuth.ts` / `templates/extensions/safety-and-plan.ts`）**：
  - 100% 走 Pi 官方原生 CLI 参数（`--no-skills --skill <path>`、`--exclude-tools`、`--tools +codemode`、`--no-mcp`、`--no-context-files`），零全局配置污染、支持多会话独立记忆各自装载清单；
  - `skillsLibrary.ts` 自动聚合 D 盘共享库、Pi 内置、`pi-plugins`、当前工作区与自定义外部目录，精确估算目录/正文 Token 与附属资源数，智能将 OfficeCLI 11 项归组并凸显 `officecli` 总纲单入口（`~97 tok`），支持在线编辑、空白新建、Git 零 `shell: true` 克隆与回收站安全删除；
  - `safety-and-plan.ts` 支持读取新会话默认安全权限（`PI_SHELL_DEFAULT_MODE`）并在只读兜底恢复时尊重会话级 `PI_SHELL_EXCLUDED_TOOLS`。
- [x] **三栏可拖拽「能力」栏 + 左侧「技能」管理工作台 + 设置「会话偏好」（`CapabilitiesPanel.tsx` / `SkillsManagerView.tsx` / `SessionSidebar.tsx` / `TopHeader.tsx` / `SettingsModal.tsx` / `MessageList.tsx` / `App.tsx`）**：
  - 右侧新增可拖拽调宽与一键折展的 **`能力`** 第 3 栏（独立记忆 `260px` 轻面板宽度与 `540px` 宽内容抽屉宽度），默认全部不勾选（100% 纯 4 工具裸机）；勾选后立即呈现「已暂存 · 发送消息后生效」提示与「还原」按钮，误触取消 0 重启 0 缓存损耗，发出消息瞬间才按需启动；
  - 左侧栏底部新增 **`技能`** 全画布双栏管理页（搜索、来源筛选、套件折叠、星标置顶、在线预览/编辑 `SKILL.md`、导入与来源目录管理），进入技能页时自动隐藏右侧能力栏以释放全宽阅读空间；
  - `设置 → 常规` 新增对标 DSH 风格的 **「会话偏好」** 卡片：新会话默认模型（直写原生 `settings.json`）、新会话默认思考强度（直写 `defaultThinkingLevel`）、会话默认权限（`全自动 / 安全护栏 / 只读规划`）、思考与步骤展示（`简洁折叠 / 过程展开答完收起 / 保持展开`）、右侧能力栏默认展开状态及新会话默认内置工具基线；
  - 通过全部端到端与回归验证（`ALL_SKILLS_CAPABILITIES_PREFS_QA_PASS=true`、`QA_OFFICE_PREVIEW_PASS=true`、`QA_UPSTREAM_AND_NATIVE_PLUGINS_PASS=true`，0 报错、0 溢出）。

### 第二十三阶段：动态轨迹真值同步修复、极简能力/技能页瘦身与 DeepSeek Flash + Carbon 双模型闭环审查
- [x] **彻底修复轨迹面板「开局装配」静态写死不随能力动态同步的 Bug（`src/utils/sessionTraceBuilder.ts` / `TraceInspectorPanel.tsx` / `TraceStorylineList.tsx`）**：
  - 有持久化 `message: system` 时，Skills 严格从重放后的 `sections.skills` XML（`<skill><name/description/location>`）解析，MCP 严格合并 `sections.mcp_servers`、`sections.codemode`（兼容 `+codemode` 默认常开时 `mcp` 扩展删除 `mcp_servers` 仅留 `codemode` 段落的上游机制）与活跃 `mcp` 工具，Rule Files 严格匹配 `sections.project_context`（先 XML 反转义再完整路径归一化防同名 `AGENTS.md` 误判）；
  - 0 消息新会话按 `committedLoadout` 过滤展示；增强 `matchSkillNameNormalized()` 确保 `read` 读取 `D:\aiwork\agent-shared\skills\officecli\SKILL.md` 等跨目录共享技能精准点亮命中计数；支持中途热切换动态更新。
- [x] **5 组内置工具恢复默认常开（仅 `~1.4K tok` / 90% 走缓存）与界面极致减噪（`electron/skillsLibrary.ts` / `updaterAndAuth.ts` / `CapabilitiesPanel.tsx` / `SkillsManagerView.tsx` / `SettingsModal.tsx` / `App.tsx`）**：
  - 实测 `web / browser / codemode / subagent / interactive` 合计仅 ~1.4K tok 且由模型按需自主触发，彻底移除右侧栏「内置工具 (0/5)」与设置「新会话默认内置工具」冗余项；
  - 右侧「能力」栏瘦身为紧凑单行 Skills + MCP 按需开关（无暂存变更时隐藏状态条，保留延迟至发消息生效的防误触保缓存机制）；
  - 左侧「技能」页将 3 层顶栏合并为唯一 48px 顶栏，左栏改为去冗余药丸的扁平列表，右栏阅读预览自动剥离顶部 YAML Frontmatter（含 BOM 与 `---` 水平线保护，编辑态完整保留）并将共享库提示缩为内联 `DSH 共享` 徽章。
- [x] **DeepSeek Flash (`deepseek/deepseek-flash`) + Carbon (`gemini-4-carbon-high`) 双模型蜂群独立评审与第 2 轮复验清零**：
  - 联手查出并 100% 根除 4 个真 P1（`+codemode` 下勾选 MCP 轨迹漏显、含连字符 MCP 服务名排除按上游 `pi-mcp` 规则清洗为 `_`、`SkillsManagerView` 快切 `loadDetail` 异步竞态、`App.handleSendPrompt` `applySessionLoadout` 前置于 Git 检查点并补 `sessionGen` 与暂存快照保护）+ 4 个 P2（通知跳会话同步装载、`stagedDirtyRef` 移入 `useEffect` 与函数式清空、`FRONTMATTER_RE` 防误吞与空筛选回退、规则路径 XML 反转义）；
  - 第 2 轮 Carbon 复验 `RE_AUDIT_PASS=true`（0 P0 / 0 P1 / 0 P2，全量构建与 1280×820 5 场景截图 0 报错、0 溢出）。

---

## 🚧 后续可选演进方向
- [ ] 需要正式生成 Windows `.exe` 安装包发行产物时，在有网环境下安装打包器依赖并执行 `npm.cmd run dist:win`（产物输出至 `release/` 目录）
- [ ] 根据日常高频研发需求，按需接入自定义 Pi Extensions 或团队内部 MCP 工具（Pi Shell 已通过 `get_commands` 与 `ExtensionUiHost` 原生自动支持，无需改壳子代码）
