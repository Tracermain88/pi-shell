# Pi Shell — 极简高审美纯原生 Pi Windows 桌面客户端

> 一款 **100% 忠于 `Pi (@earendil-works/pi-coding-agent v1.9+)` 原生协议**、兼具 **Linear / Raycast / Claude Desktop 级克制美学** 的 Windows 现代桌面客户端（`v0.2.0`）。  
> **零私有聊天数据库 · 零 System Prompt 篡改 · 零私有账号库**——完全通过官方 `pi --mode rpc` 管道、原生 `sessions/*.jsonl` 会话树以及原生 `auth.json` / `models.json` 直接协同，桌面端与命令行 `pi` 100% 双向无缝互通。

---

## ✨ 核心产品特性（v0.2.0）

1. **克制不冗余的极简桌面工作台（`TopHeader` + 可折叠 `SessionSidebar`）**：
   - 48px 极简桌面顶栏右侧仅收敛保留 3 个核心入口：**「更新 Pi」版本状态胶囊**、**「分支树」抽屉开关**、**独立的「设置」按钮**（支持 `Ctrl+,` 快捷键）；
   - 左侧工作区与原生 `.jsonl` 会话栏支持一键折叠，瞬间释放沉浸式大屏编码视野；32px 底栏紧凑呈现连接状态、模型/思考深度切换、上下文窗口占用进度条与一键 `/compact` 压缩、HTML 导出。
2. **18 家官方原生提供商 · 品牌小卡片设置中心（`SettingsModal` + `ProviderIcons`）**：
   - 100% 严格对齐 Pi v1.9.1 官方 `subscriptions.md`、`providers.md` 与 `models.md`，定制 32×32 矢量 SVG 品牌徽章，以 **2 列小卡片网格 + 内联配置抽屉** 呈现三大原生通道：
     - **订阅免按量 / 套餐直连（7 家）**：`openai-codex`（ChatGPT Plus/Pro Codex 订阅）、`github-copilot`、`google-ai-ultra`（含 Gemini 4 系列）、`kimi-coding`（Kimi Code 会员）、`zai-coding-cn`（智谱 GLM Coding Plan 国内版）、`qwen-token-plan-individual-cn`（阿里云百炼千问个人版 Token Plan）、`xai`（SuperGrok / X Premium）；
     - **官方 API Key 按量直连与网关（10 家）**：`anthropic`、`openai`、`google`、`deepseek`、`openrouter`、`minimax-cn`、`moonshot`、`groq`、`mistral`、`radius`；
     - **本地私有离线免 Key（1 家）**：`ollama`（兼容 Ollama / llama.cpp / LM Studio / vLLM 等 OpenAI 协议端点，自动写入原生 `<agent-dir>/models.json`）。
   - 直接读写原生 `<agent-dir>/auth.json`（API Key 采用 `sk-•••6789` 首尾脱敏展示，绝不向前端暴露明文），支持一键拉起 `pi auth login <id>` 完成官方浏览器/设备码授权，配置保存后立即热同步主界面可用模型。
3. **外壳与内核解耦 · 一键无感热更新 Pi（`updaterAndAuth`）**：
   - 启动时静默对比本机 `pi` 版本与 npm 官方最新稳定版，有新版本时顶栏温和提醒；
   - 点击一键更新后，自动优雅暂停后台 `pi --mode rpc` 子进程（彻底规避 Windows 文件句柄占用锁死），执行官方 `pi update --all` 并实时展示终端日志，升级完毕自动热重连当前会话。
4. **多维文件/图片/拖拽/`@` 检索 · 100% 无损原生附件（`Composer`）**：
   - 支持 **左下角「附件」多选文件**、**「图片」选择**、**`Ctrl+V` 剪贴板粘贴截图**、**Windows 资源管理器直接拖拽入框**（基于 Electron 32+ `webUtils.getPathForFile` 精准解析磁盘路径）以及 **输入 `@` 秒级模糊搜索工作区文件**；
   - **零上下文污染编码策略**：图片附件作为原生 `images: PiImageContent[]` 原样透传给多模态模型；代码与文档附件**绝不粗暴塞入几万字原文撑爆上下文**，而是生成干净的 `Attached files in workspace (read as needed):` 路径引导头，交由 Pi 最擅长的原生 `read` 工具按需精准读取。
5. **全协议流式渲染、红绿 Diff 工具卡片与运行中调度**：
   - 严格按 LF (`\n`) UTF-8 字节流解析 JSONL；支持可折叠 Thinking 思考流、Pi 原生 4 工具（`read` / `write` / `edit` / `bash`）卡片与 `edit` 行级红绿对比 Diff；
   - 运行中支持 **Steer（立即插话纠偏）**、**FollowUp（完成后排队）** 与优雅终止，完整支持原生会话树分叉（`get_tree` / `fork`）及 9 类 `extension_ui_request` 扩展交互子协议。

---

## 📁 D 盘统一目录规范（零 C 盘污染）

- **Pi 全局程序与缓存**：`D:\aiwork\dev-env\`（含 `npm-global`、`npm-cache`、`electron-cache`）
- **Pi 原生数据目录（`PI_CODING_AGENT_DIR`）**：`D:\aiwork\piwork\pi-agent`（存放原生 `auth.json`、`models.json`、`sessions/*.jsonl`）
- **Pi Shell 桌面客户端源码**：`D:\aiwork\piwork\pi-shell`

---

## 🚀 快速启动与 Windows 打包分发

### 1. 日常一键双击启动（推荐）
直接双击项目根目录下的 **[`启动PiShell.bat`](./启动PiShell.bat)**，脚本会自动绑定 `D:\aiwork\piwork\pi-agent` 数据目录并无黑框拉起桌面客户端；打开后点击右上角 **「设置」** 即可在小卡片中心配置订阅登录或 API Key。

### 2. 开发者命令行运行
```powershell
cd D:\aiwork\piwork\pi-shell

# 开发热重载模式（Vite + Electron 并行）
npm.cmd run dev

# 生产态全量类型检查与前端/主进程编译
npm.cmd run build

# 编译并直接启动桌面窗口
npm.cmd start
```

### 3. 构建 GitHub Windows 安装包与便携版
`package.json` 已内置完整的 `electron-builder` Windows 分发配置（应用 ID：`com.pishell.native`，品牌图标：`build/icon.svg`）：
- **NSIS 安装向导版**：已设置 `oneClick: false` 与 `allowToChangeInstallationDirectory: true`，Windows 用户下载后**可自由选择安装到 D 盘或任意非系统盘**；
- **Portable 便携单文件版**：免安装即拷即用。

```powershell
# 首次打包若尚未安装 electron-builder 二进制包，先执行一次 npm.cmd install
npm.cmd run dist:win
```

---

## 🗂️ 源码目录结构

```text
pi-shell/
├── build/
│   └── icon.svg                    # 512×512 极简曜石黑 π 品牌矢量图标
├── electron/
│   ├── main.ts                     # Electron 主进程窗口管理、IPC 注册与热重启编排
│   ├── preload.ts                  # contextBridge 安全暴露 window.piShell 与拖拽路径提取
│   ├── piRpcBridge.ts              # 纯 LF (\n) UTF-8 JSONL 原生 `pi --mode rpc` 进程桥
│   ├── sessionScanner.ts           # 零私有数据库磁盘原生 `sessions/*.jsonl` 扫描器
│   └── updaterAndAuth.ts           # 原生 auth.json/models.json 读写、Pi 版本检测/热更新与附件检索
├── src/
│   ├── constants/
│   │   └── providers.ts            # 18 家 Pi v1.9.1 官方原生提供商分类目录
│   ├── types/
│   │   └── pi.ts                   # 前后端共享 RPC 协议、模型设置、热更新与附件契约
│   ├── components/
│   │   ├── TopHeader.tsx           # 48px 极简桌面顶栏（更新胶囊 / 分支树 / 独立设置按钮）
│   │   ├── SettingsModal.tsx       # 左右双栏高审美设置中心（模型卡片网格 / 内核热更新 / 原生路径）
│   │   ├── ProviderIcons.tsx       # 18 家原生提供商 32×32 圆角矢量品牌图标库
│   │   ├── Composer.tsx            # 多途径文件/图片附件、拖拽、`@` 文件检索、`/` 命令与 Steer/FollowUp
│   │   ├── SessionSidebar.tsx      # 可折叠原生工作区与会话侧边栏
│   │   ├── MessageList.tsx         # 居中品牌欢迎页与流式多模态对话列表
│   │   ├── ToolCallCard.tsx        # 原生工具实时输出折叠卡片与 edit 红绿 Diff 高亮
│   │   ├── TreeDrawer.tsx          # 原生 get_tree 会话分支脉络与一键分叉抽屉
│   │   ├── ExtensionUiHost.tsx     # 9 类 extension_ui_request 原生扩展弹窗/通知/挂件宿主
│   │   └── StatusFooter.tsx        # 32px 状态底栏（模型/思考切换、上下文占用条、压缩与导出）
│   ├── App.tsx                     # 桌面客户端状态总控与流式事件引擎
│   ├── index.css                   # Tailwind CSS v4 极简浅色桌面视觉规范
│   └── main.tsx                    # React 渲染挂载入口
├── PRD.md                          # 产品设计规范文档（v2.0）
├── PROGRESS.md                     # 开发里程碑与交接班日志
├── package.json                    # 依赖声明、构建脚本与 electron-builder Windows 分发配置
└── 启动PiShell.bat                 # Windows 一键双击启动脚本
```

---

## 📂 防失忆协作文档
- [PRD.md](./PRD.md)：纯原生 Windows 桌面产品设计规范（v2.0）
- [PROGRESS.md](./PROGRESS.md)：阶段进度与交接日志（新开对话先读这里即可无感续接）
- [.agents/rules/project-rules.md](./.agents/rules/project-rules.md)：纯原生架构红线与新手友好中文注释守则
