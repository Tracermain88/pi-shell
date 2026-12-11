# Pi Shell (`v1.0.0`)

> **一款极简高审美、100% 忠于 `Pi (@earendil-works/pi-coding-agent)` 原生协议的 Windows 桌面客户端。**
>
> **零私有聊天数据库 · 零 System Prompt 篡改 · 零私有账号库**——完整对接官方 `pi --mode rpc` 流式管道、原生 `sessions/*.jsonl` 树状会话与原生 `auth.json` / `models.json` / `mcp.json`，桌面端与命令行 `pi` 100% 双向无缝互通。

---

## ✨ 核心特性

### 1. 极简无边框桌面工作台与全模块拖拽调宽
- **一体化 40px 无边框顶栏**（Windows 原生窗口控制按钮融合），空会话居中留白、开始对话后自然沉底对齐；
- **3 大模块自由拖拽调宽**：左侧会话栏、中间聊天对话与输入框列、右侧功能抽屉均支持隐形边界拖拽与双击重置，宽度偏好自动记忆；
- **多工作区管理 + 会话归档与回收站删除**：原生扫描磁盘 `.jsonl` 会话，删除优先移入 Windows 回收站防误删，归档仅记录壳子轻量元数据，绝不破坏原始文件。

### 2. 18 家官方原生模型提供商 · 品牌小卡片设置中心
- 严格依据 Pi 官方 `providers.md`、`subscriptions.md` 与 `models.md`，覆盖订阅免按量套餐（7 家）、官方 API Key 直连/网关（10 家）及本地免 Key 模型（Ollama / llama.cpp 等）；
- 直接读写原生 `<agent-dir>/auth.json` 与 `models.json`，支持一键 `pi auth login` 订阅授权与脱敏 Key 保存，修改后主界面实时热同步。

### 3. 内置浏览器（支持 AI 直连操控）+ 文件卡片右侧实时预览
- **顶栏常驻「浏览器」按钮**：随时在右侧展开/收起内置 Chromium 浏览器（支持前进/后退/刷新/起始页/外部浏览器打开，收起后保活驻留）；
- **AI 原生操控右侧内置浏览器**：内置原生 Pi 扩展 `builtin-browser.ts`（提供 `builtin_browser_open` / `builtin_browser_eval` / `builtin_browser_screenshot` / `builtin_browser_console`），可直接让模型在右侧面板中打开本地 HTML / 网页、交互、查错并截图验收，不再误弹外部浏览器；
- **回复链接右键双模打开 & 选中文本右键复制**：每条回复底部一键复制，选中任意文本右键即可复制；右键点击链接可自由选择「在客户端浏览器打开」或「在外部浏览器打开」；
- **文件卡片化与右侧预览抽屉**：用户附件、工具读写文件与回复引用路径统一呈现为文件卡片，单击即在右侧预览代码（含行号与 `#L` 锚点高亮）、Markdown 排版/源码、图片与 HTML/PDF。

### 4. 高层任务拆解 + 极简分层「执行轨迹」白盒观测
- **原生高层任务拆解（`update_steps`）**：内置原生 Pi 扩展 `task-steps.ts`，仅在复杂多阶段任务时在对话框上方展示清晰的人话里程碑与进度条；
- **右上角可折叠「执行轨迹」面板**：两级竖线时间轴呈现每轮思考意图、能力点亮对比（Pi 内置 / MCP / Skill / 内置浏览器）、耗时与报错折叠，点击任意步骤直达对话对应位置；
- **实时性能遥测与思考摘要**：对话框底部内聚展示 `tok/s` 生成速度、Prompt 缓存命中率、上下文环形水位与构成明细，并支持运行中 Steer 插话、FollowUp 排队与原生树状分支分叉（`fork`）。

### 5. 外壳 + 内核双轨更新中心与扩展习惯管理
- **软件更新中心**：独立检测并一键升级 **Pi Shell 客户端（GitHub）** 与 **Pi Coding Agent 内核（`pi update --all`）**；
- **扩展与习惯页签**：可视化启停原生 MCP 服务、切换工具暴露模式（`deferred` / `direct` / `codemode` / `hidden`）、查看已发现 Skills 以及编辑全局 `AGENTS.md`。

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
- **`Pi Shell-Setup-1.0.0-x64.exe`（推荐安装版）**：支持自定义安装目录（可自由选择 D 盘等非系统盘），自动创建桌面快捷方式与开始菜单入口；
- **`Pi Shell-Portable-1.0.0-x64.exe`（便携免安装版）**：单文件即下即用，无需安装。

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
│   ├── builtinBrowserBridge.ts     # 127.0.0.1 鉴权回环桥（连接 Pi 扩展与右侧内置浏览器）
│   ├── sessionScanner.ts           # 原生磁盘 sessions/*.jsonl 会话树扫描器
│   └── updaterAndAuth.ts           # 原生凭证/MCP/AGENTS.md 读写、双轨更新与文件预览
├── templates/
│   ├── extensions/
│   │   ├── task-steps.ts           # Pi 原生高层任务拆解扩展（update_steps）
│   │   └── builtin-browser.ts      # Pi 原生右侧内置浏览器直连扩展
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
