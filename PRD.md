# Pi Shell · 纯原生 Windows 桌面客户端产品设计规范（PRD v2.0）

## 1. 产品定位与分发形态

**Pi Shell** 是专为最新版 `Pi (@earendil-works/pi-coding-agent v1.9+)` 打造的 **极简、高审美、100% 纯原生协议** Windows 桌面客户端。采用与 VS Code / Cursor / Claude Desktop 同源的 **Electron + React + TypeScript** 架构，旨在让开发者既能拥有媲美 Linear / Raycast 的现代桌面交互体验，又能 100% 保留命令行 `pi` 的满血工程能力。

### GitHub Releases 标准 Windows 产品分发
- **NSIS 自定义目录安装包（`Pi-Shell-Setup-x64.exe`）**：在 `package.json` 的 `electron-builder` 配置中显式开启 `oneClick: false` 与 `allowToChangeInstallationDirectory: true`。用户从 GitHub 下载安装包后，可自由将程序安装至 **D 盘或任意非系统盘**，结合 `PI_CODING_AGENT_DIR` 环境变量实现 **C 盘零缓存、零污染**。
- **Portable 免安装便携版（`Pi-Shell-Portable-x64.exe`）**：单文件即拷即用，无需管理员权限。
- **本地源码一键启动（`启动PiShell.bat`）**：针对源码克隆用户提供双击自检构建与无黑框启动能力。

---

## 2. 三条绝不逾越的纯原生红线（零能力折损承诺）

1. **零私有会话数据库**：所有历史与新建会话直接来自 `PI_CODING_AGENT_DIR/sessions/*.jsonl` 原生树状文件。在桌面端新建、重命名、克隆或分叉（`fork`）的任一会话，打开终端运行 `pi` 均可无缝接续。
2. **零系统提示词（System Prompt）篡改**：绝不注入任何私有角色设定，绝不包裹或改写工具定义，绝不自造非原生的多 Agent 编排层，确保底层大模型发挥 100% 官方原生推理与工具调用水准。
3. **零私有凭证配置库**：所有模型账号登录、API Key 写入与本地端点配置，100% 直接落地到 Pi 官方的 `<agent-dir>/auth.json` 与 `<agent-dir>/models.json`，与 CLI 共享同一套凭证体系。

---

## 3. 克制不冗余的桌面美学与布局原则

为彻底杜绝“套壳软件越做越臃肿”的通病，Pi Shell 严格遵循 **“高频极简外露、低频优雅收纳”** 的视觉铁律：

- **清爽三段式主工作台**：
  - **可折叠左侧边栏（`SessionSidebar`）**：仅承载工作区目录切换、当前/全局原生会话列表与底部设置快捷入口，支持一键收起释放沉浸大屏。
  - **48px 极简桌面顶栏（`TopHeader`）**：左侧展示侧栏开关、当前会话名与工作目录胶囊；右侧严格收敛为 **3 个核心动作入口**——**「更新 Pi」版本状态按钮**、**「分支树」开关**与**独立的「设置」齿轮按钮**。
  - **32px 精密状态底栏（`StatusFooter`）**：紧凑呈现 RPC 在线状态、模型快速切换、思考深度（Thinking Level）、上下文窗口占用率、一键 `/compact` 压缩与 HTML 导出。
- **高可读性克制视觉**：采用柔和暖白层次底色、1px 细腻分割线（`#E6E6E3` / `#EAEAE6`）、统一圆角品牌矢量图标与翠绿在线状态点，拒绝刺眼大色块与多余装饰线。

---

## 4. 独立设置中心与模型小卡片网格设计（`SettingsModal`）

点击顶栏独立「设置」按钮（或空状态引导按钮），呼出经典 **左右双栏（`max-w-4xl`）模态设置中心**，下设三大页面：

### 4.1 模型与账号（原生小卡片网格）
100% 严格对齐 Pi v1.9.1 官方文档（`docs/subscriptions.md`、`docs/providers.md`、`docs/models.md`），内置 **18 家官方原生提供商**（绝不虚构非原生渠道），以 **2 列响应式品牌 SVG 图标小卡片** 呈现：

1. **订阅免按量 · 会员套餐直连（`subscription`）**：
   - 支持直接复用用户已付费的订阅额度，无需额外按 Token 计费：
   - **OAuth 浏览器/设备码登录**：`openai-codex`（ChatGPT Plus/Pro Codex 额度）、`github-copilot`、`google-ai-ultra`（含 Gemini 4 Hydrogen / Neon / Carbon 等）；
   - **双模认证（OAuth 或套餐 Key）**：`kimi-coding`（Kimi Code 会员）、`xai`（SuperGrok / X Premium 或 API Key）；
   - **专属套餐 Key 直连**：`zai-coding-cn`（智谱 GLM Coding Plan 国内版）、`qwen-token-plan-individual-cn`（阿里云百炼通义千问个人版 Token Plan）。
2. **官方 API Key · 按量直连与网关（`api_key`）**：
   - 涵盖 `anthropic`、`openai`（支持 API Key 与 ChatGPT 登录）、`google`、`deepseek`、`openrouter`、`minimax-cn`、`moonshot`、`groq`、`mistral` 及 Pi 官方网关 `radius`。
3. **本地私有模型 · 离线免 Key（`local`）**：
   - `ollama`（兼容 Ollama / llama.cpp / LM Studio / vLLM 等 OpenAI 协议端点，默认 `http://127.0.0.1:11434/v1`，自动按规范写入 `<agent-dir>/models.json`）。

- **点选卡片内联展开配置**：每张小卡片实时展示 `● 已就绪` 绿点、凭证来源（`auth.json` / `环境变量` / `models.json`）及首尾保留脱敏 Key（如 `sk-•••9a2f`，绝不向前端暴露明文密钥）。保存或解除绑定后，主界面模型下拉列表立即热同步。

### 4.2 Pi 内核与更新（一键无缝跟进官方新版本）
- **外壳与内核解耦升级**：当 Pi 官方发布新版本、新模型目录或新扩展能力时，用户无需重新下载安装 Pi Shell。
- **静默版本探测（`checkPiUpdate`）**：后台检测本机 `pi` 版本与路径，并以带超时保护的异步请求对比 npm 官方源 `@earendil-works/pi-coding-agent` 最新稳定版（离线环境优雅降级不报错）。
- **无锁死热升级（`runPiUpdate`）**：点击「立即一键更新 Pi 内核」后，Electron 主进程先优雅停止当前 `pi --mode rpc` 子进程释放 Windows 文件句柄，再执行官方 `pi update --all`（或全局覆盖安装最新版），实时回显终端更新日志，并在升级完成后自动重启 RPC 桥接。

### 4.3 存储与原生架构透明页
- 直观展示当前生效的 `PI_CODING_AGENT_DIR` 与项目工作目录，支持一键在 Windows 资源管理器中打开，附带三条零魔改架构透明说明。

---

## 5. 对话框原生附件与多模态交互策略（`Composer`）

在不破坏输入框简洁感的前提下，提供完备的现代桌面附件工作流，且 **100% 保护模型上下文质量**：

### 5.1 四种自然添加途径
1. **左下角「添加附件」按钮**：调用系统原生多选文件对话框（`pickAttachments`），支持任意代码、Markdown、配置文档与图片。
2. **左下角「添加图片」按钮与 `Ctrl+V` 剪贴板直粘**：截屏后直接粘贴即刻生成缩略图胶囊。
3. **全区域文件/图片拖拽（Drag & Drop）**：从 Windows 资源管理器拖入文件时浮现虚线高亮引导层，利用 Electron 32+ `webUtils.getPathForFile` 精准提取磁盘绝对路径并解析为附件胶囊。
4. **输入 `@` 秒级工作区文件补全**：自动非阻塞扫描当前 `cwd` 文件树（跳过 `node_modules`、`.git`、`dist` 等构建产物），支持模糊搜索一键引用。

### 5.2 差异化零污染发送编码
- **图片附件（`kind: 'image'`）**：提取纯净 Base64 与 MIME 类型，直接封装进 Pi RPC 标准 `images: PiImageContent[]` 字段原样透传给多模态视觉模型。
- **代码/文档附件（`kind: 'file'`）**：**严禁把几十 KB 甚至上百 KB 的原始文件内容粗暴拼接到用户消息中撑爆上下文窗口**。发送时仅在用户消息顶部生成干净标准的路径清单头：
  ```text
  Attached files in workspace (read as needed):
  - src/App.tsx
  - package.json

  <用户原本的问题>
  ```
  交由 Pi 内核调用其原生 `read` 工具按需分段、带行号精准读取，既节省 Token 又完全符合 Pi 原生 Agent 最佳实践。

---

## 6. 核心工程模块清单

| 模块路径 | 核心职责 |
| --- | --- |
| `src/types/pi.ts` | Pi v1.9.1 RPC 协议、消息块、Extension UI、模型目录、内核更新与附件共享契约 |
| `src/constants/providers.ts` | 18 家 Pi v1.9.1 原生支持提供商目录（订阅套餐 / API Key / 本地端点） |
| `electron/piRpcBridge.ts` | 纯 `\n` UTF-8 JSONL RPC 进程桥、请求响应关联与原生 `.jsonl` 会话扫描器 |
| `electron/updaterAndAuth.ts` | 原生 `auth.json` / `models.json` 安全读写、OAuth 终端拉起、Pi 版本检测与热升级、附件与 `@` 文件扫描 |
| `electron/main.ts` & `preload.ts` | Windows 现代桌面窗口宿主、IPC 路由注册与 `window.piShell` 安全桥接 |
| `src/components/TopHeader.tsx` | 极简桌面顶栏（侧栏切换、工作区胶囊、Pi 更新胶囊、分支树开关、独立设置入口） |
| `src/components/SettingsModal.tsx` & `ProviderIcons.tsx` | 32×32 矢量品牌图标库与左右双栏高审美设置中心 |
| `src/components/Composer.tsx` | 多途径图片/文件附件、拖拽、`@` 文件检索、`/` 原生命令补全与 Steer/FollowUp 队列调度 |
| `src/components/MessageList.tsx` & `ToolCallCard.tsx` | 流式增量对话渲染、空状态品牌引导、原生 4 工具折叠卡片与 `edit` 红绿 Diff 高亮 |
| `src/components/TreeDrawer.tsx` & `ExtensionUiHost.tsx` | 原生 `get_tree` 分支脉络抽屉与 9 类 `extension_ui_request` 交互宿主 |
| `build/icon.svg` & `package.json` | 极简曜石黑 `π` 品牌图标与 `electron-builder` Windows NSIS（可选 D 盘目录）+ Portable 分发配置 |
