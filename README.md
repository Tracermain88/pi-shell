# Pi Shell (`v1.4.0`)

> **一款极简高审美、100% 忠于 `Pi (@earendil-works/pi-coding-agent)` 原生协议的 Windows 桌面客户端。**
>
> **零私有聊天数据库 · 零 System Prompt 篡改 · 零私有账号库**——完整对接官方 `pi --mode rpc` 流式管道、原生 `sessions/*.jsonl` 树状会话与原生 `auth.json` / `models.json` / `mcp.json`，桌面端与命令行 `pi` 100% 双向无缝互通。

---

## ✨ 核心特性

### 1. 极简无边框桌面工作台与全模块拖拽调宽
- **一体化 40px 无边框顶栏**（Windows 原生窗口控制按钮融合），空会话居中留白、开始对话后自然沉底对齐；
- **3 大模块自由拖拽调宽**：左侧会话栏、中间聊天对话与输入框列、右侧功能抽屉均支持隐形边界拖拽与双击重置，宽度偏好自动记忆；
- **多工作区管理 + 会话归档与回收站删除**：原生扫描磁盘 `.jsonl` 会话，删除优先移入 Windows 回收站防误删，归档仅记录壳子轻量元数据，绝不破坏原始文件。

### 2. 全厂商动态模型同步 · 18 家原生小卡片设置中心
- 严格依据 Pi 官方 `providers.md`、`subscriptions.md` 与 `models.md`，覆盖订阅免按量套餐（7 家）、官方 API Key 直连/网关（10 家）及本地免 Key 模型（Ollama / llama.cpp 等）；
- **全厂商实时动态拉取最新模型**：自动整合 Pi 内置目录 + `pi.dev` 云端目录（`pi update --models`）+ 主进程安全直连厂商官方 `/models` 实时接口（支持 DeepSeek / OpenAI / Anthropic / Google Gemini / Moonshot / Kimi / GLM / Qwen / xAI / Groq / Mistral / MiniMax / OpenRouter 及本地 Ollama 扫描），安全写入原生 `<agent-dir>/models.json` 且绝不覆盖内置高精度元数据；
- 对话框模型选择器清晰展示版本名（如 `DeepSeek V4.1 Flash`）、上下文窗口徽标（`1M`）与等宽 API ID，支持多厂商分组、关键词搜索与一键刷新。

### 3. 内置浏览器（支持 AI 直连操控）+ 文件卡片右侧实时预览
- **顶栏常驻「浏览器」按钮**：随时在右侧展开/收起内置 Chromium 浏览器（支持前进/后退/刷新/起始页/外部浏览器打开，关闭即自动卸载释放内存并归还输入焦点）；
- **AI 原生操控右侧内置浏览器**：内置原生 Pi 扩展 `builtin-browser.ts`（提供 `builtin_browser_open` / `builtin_browser_eval` / `builtin_browser_screenshot` / `builtin_browser_console` / `builtin_browser_close`），用时自动弹出右侧内置浏览器、不用时随时关闭，不再误弹外部浏览器；
- **回复链接右键双模打开 & 选中文本右键复制**：每条回复底部一键复制，选中任意文本右键即可复制；右键点击链接可自由选择「在客户端浏览器打开」或「在外部浏览器打开」；
- **文件卡片化与右侧预览抽屉**：用户附件、工具读写文件与回复引用路径统一呈现为文件卡片，单击即在右侧预览代码（含行号与 `#L` 锚点高亮）、Markdown 排版/源码、图片与 HTML/PDF。

### 4. 顶栏独立「对话 | 轨迹」4 层全量白盒观测
- **顶栏单入口切换（`对话 | 轨迹`）**：切入轨迹时聊天草稿、附件与滚动位原地保活，按 `Esc` 逐层返回；默认进入清爽**简版**（3 秒看清核心动手、改文件、答复与异常），一键切**全量**无损展开 Pi 原生全部 11 类持久化条目与系统提示词热变更 Diff；
- **原生高层任务拆解（`update_steps`）**：内置原生 Pi 扩展 `task-steps.ts`，仅在复杂多阶段任务时在对话框上方展示清晰的人话里程碑与进度条；
- **GFM Markdown 渲染与柔和语法高亮**：零外部依赖支持对齐表格、分级标题、任务列表、引用块与多语言代码块柔和着色；超长思考过程置于可控滚动框内（默认 260px，支持一键拉高至 460px 与复制），绝不挤飞历史聊天；支持运行中 Steer 插话、FollowUp 排队与原生树状分支分叉（`fork`）。

### 5. 多会话后台并发池 · Git 改动/检查点/Worktree · `!` 快捷终端
- **多会话后台并发 Worker 池 + Windows 原生桌面提醒**：正在流式推理或跑命令的会话，切走或新建对话时自动无损转入后台并发运行（最多 5 并发原生 `pi --mode rpc` 进程），侧边栏以蓝/绿/琥珀极简圆点展示状态，后台完成或等待确认时弹出系统通知，点击直达对应会话；
- **工作区「改动总览 / Git Diff」与「代码 + 对话」检查点回滚**：顶栏一键打开右侧红绿行号 Diff 抽屉，支持单文件安全撤销（新文件移入回收站）与仅限本地的 `git commit`；每次提问前以零污染临时索引自动记录代码快照，悬停消息即可「编辑重发」或「回滚代码并分叉对话」；
- **D 盘 Git Worktree 隔离并发 + 原生 `!`/`!!` 快捷终端 + `Ctrl+K` 全文检索**：Git 仓库支持一键在 D 盘创建隔离分支并发开发并一键本地合并；输入框直接跑 `!命令`（进上下文）与 `!!命令`（仅本地）；随时 `Ctrl+K` 检索全部原生 `.jsonl` 历史会话标题与正文并一键接力 VS Code / Windows Terminal。

### 6. 外壳 + 内核双轨更新中心与原生扩展管理
- **软件更新中心**：独立检测并一键升级 **Pi Shell 客户端（GitHub）** 与 **Pi Coding Agent 内核（`pi update --all`）**；
- **扩展与习惯页签**：可视化启停原生 MCP 服务、切换工具暴露模式（`deferred` / `direct` / `codemode` / `hidden`）、查看已发现 Skills、编辑全局 `AGENTS.md`、管理原生指令模板（`prompts/*.md`）以及配置联网搜索源（免费免配 / 博查 Bocha / Tavily / Brave Search）；
- **Windows 命令行环境检测**：在 `设置 → 常规` 一键指定本机 Git Bash（写入原生 `settings.json` 的 `shellPath`）或切换 Pi 原生 PowerShell 模式。

### 7. 五大纯原生协作扩展与 Mermaid 矢量图表
- **交互选择题澄清卡片（`ask_question`）**：需求存在歧义时自动弹出支持单选/多选、`✨ 推荐` 标签与自定义补充的决策卡片，纯终端 `pi` 下自动降级为原生 `ctx.ui.select`；
- **联网搜索与纯净网页抓取（`web_search` / `web_fetch`）**：`web_fetch` 永久免配抽取纯净 Markdown 正文；`web_search` 默认免配置开放源，支持在设置页按需升级博查 / Tavily / Brave API Key（严格脱敏）；
- **独立只读子代理（`run_subagent`）**：大仓库排查与代码审查自动外包给独立只读原生子进程（`--mode json --no-session --tools read,grep,find,ls`），保护主会话上下文与 Prompt 缓存命中率；
- **只读规划模式 (Plan) + 高危操作安全护栏（`/mode auto | guard | plan`）**：底部微下拉 0 Token 瞬时切换三档安全模式；`plan` 模式通过官方 `pi.setActiveTools()` 物理锁定只读并在调研完弹出 `submit_plan` 审批卡片，批准后自动解锁；`guard` 模式拦截 `rm -rf` / `git reset --hard` / 跨工作区写文件等高危动作弹窗确认；
- **Mermaid 流程图 / 思维导图 / 时序图原生矢量渲染**：动态懒加载独立分包（首屏零膨胀），支持 `图表 | 源码` 切换、全屏缩放灯箱、一键复制与导出 SVG。

### 8. 杂志级阅读体验 · HTML/SVG 沙箱预览 · 4 级上游上下文自动识别 · 原生增强闭环（v1.4.0 新增）
- **杂志级中文排版与渐进式沙箱预览**：修复 Windows 反引号中文字体发虚、支持三档阅读密度（`紧凑 14px` / `舒适 15px` / `宽松 16px`）、GitHub Callout 卡片、动态懒加载 KaTeX 数学公式、流式防闪烁、独立加粗小节与柔和细圆点；` ```svg `（零脚本 `sandbox=""`）与 ` ```html `（隔离 `sandbox="allow-scripts"`）支持内联/全屏沙箱预览与一键导出；
- **Windows `Ctrl+V` 全能粘贴与回复去噪**：支持快捷键直接粘贴资源管理器多文件、中文路径、文件夹与截图；回复底部文件卡片严格去噪，仅呈现真实 `write`/`edit` 产出与显式 `file://` 链接；
- **4 级上游上下文窗口自动识别链**：按「上游实时接口全字段 & Ollama `/api/show` → Pi 官方云端目录 → `models.dev` / OpenRouter 公开规格库 → 手动指定保护」自动识别任何现存及未来导入模型的真实 `contextWindow` 与 `maxTokens`，杜绝静默回退 `128K`；
- **原生增强闭环 + 安装目录专属默认工作区**：内置托管 `builtin:codemode` 开关与 4 个官方原生扩展（按上游真实窗口自适应缩放的 `trigger-compact` / `/autocompact`、RPC 宽屏审阅版 `/handoff`、带右侧分支树徽章与过滤的 `/bookmark`、含 Windows NTFS ADS 防绕过的 `protected-paths` / `/protect`）；彻底移除硬编码根目录，默认记住上次工作区，全新安装自动在安装目录下创建独立 `workspace`。

---

## 📦 Windows 快速安装与使用

### 前置要求
1. Windows 10 / 11 (x64)
2. 已安装 [Node.js](https://nodejs.org/) 与官方 Pi CLI：
   ```powershell
   npm install -g @earendil-works/pi-coding-agent
   ```

### 安装方式（二选一）
前往本仓库 **Releases** 页面下载最新版本：
- **`Pi Shell-Setup-1.4.0-x64.exe`（推荐安装版）**：支持自定义安装目录（可自由选择 D 盘等非系统盘），自动创建桌面快捷方式与开始菜单入口；
- **`Pi Shell-Portable-1.4.0-x64.exe`（便携免安装版）**：单文件即下即用，无需安装。

首次启动后，点击左下角 **「设置」→「模型与账号」** 登录订阅账号或填入 API Key 即可开始对话。

---

## 🛠️ 本地开发与构建

```powershell
# 安装依赖
npm install

# 开发热重载（Vite + Electron）
npm run dev

# 生产编译（TypeScript + Vite）
npm run build

# 启动生产桌面窗口
npm start

# 打包 Windows NSIS 安装包与便携版（输出至 release/）
npm run dist:win
```

---

## 🗂️ 目录结构

```text
pi-shell/
├── build/                          # 桌面端品牌图标（icon.ico / icon.png / icon.svg）
├── electron/
│   ├── main.ts                     # Electron 主进程、窗口与全量桌面 IPC
│   ├── preload.ts                  # contextBridge 安全预加载桥
│   ├── piRpcBridge.ts              # 严格 LF (\n) UTF-8 原生 `pi --mode rpc` 通信桥
│   ├── piWorkerPool.ts             # 多会话并发 Worker 池（最多 5 并发）与原生桌面通知中心
│   ├── builtinBrowserBridge.ts     # 127.0.0.1 鉴权回环桥（连接 Pi 扩展与右侧内置浏览器）
│   ├── gitChanges.ts               # 工作区 Git 改动总览、红绿 Diff、安全撤销与本地提交
│   ├── gitCheckpoints.ts           # 零污染纯 Git 轮次代码检查点快照与安全回滚引擎
│   ├── gitWorktrees.ts             # D 盘 Git Worktree 隔离并发分支与本地合并管理器
│   ├── promptTemplatesAndApps.ts   # Pi 原生 prompts/*.md 模板管理与外部工具一键接力
│   ├── modelCatalogSync.ts         # 全厂商动态模型目录聚合与实时 /models 接口拉取引擎
│   ├── sessionScanner.ts           # 原生磁盘 sessions/*.jsonl 扫描与单遍全文检索器
│   └── updaterAndAuth.ts           # 原生凭证/MCP/AGENTS.md/Shell 环境、双轨更新与文件预览
├── templates/
│   ├── extensions/
│   │   ├── task-steps.ts           # Pi 原生高层任务拆解扩展（update_steps）
│   │   ├── builtin-browser.ts      # Pi 原生右侧内置浏览器直连扩展
│   │   ├── ask-question.ts         # Pi 原生交互选择题澄清卡片扩展（ask_question）
│   │   ├── web-tools.ts            # Pi 原生联网搜索与纯净正文抓取扩展（web_search / web_fetch）
│   │   ├── subagent.ts             # Pi 原生独立只读子代理外包扩展（run_subagent）
│   │   └── safety-and-plan.ts      # Pi 原生只读规划 (Plan) 与高危操作安全护栏扩展（/mode / submit_plan）
│   └── skills/
│       └── ui-browser-verify/      # 前端界面浏览器验收原生 Skill 模板
├── src/
│   ├── components/                 # React 桌面界面组件（顶栏/侧栏/对话框/内置浏览器/文件预览/执行轨迹/设置）
│   ├── constants/providers.ts      # 18 家 Pi 官方原生模型提供商目录
│   ├── types/pi.ts                 # 前后端共享原生 RPC 与桌面 IPC 类型契约
│   └── utils/traceAnalyzer.ts      # 分层执行轨迹解析引擎
└── package.json                    # 构建脚本与 electron-builder Windows 分发配置
```

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
