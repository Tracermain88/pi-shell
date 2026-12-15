/**
 * ============================================================
 * 【模块说明】Electron 安全预加载桥（electron/preload.ts）
 * 【核心职责】
 *   1. 通过 contextBridge 安全地将主进程能力挂载到 `window.piShell`，
 *      100% 严格对齐 `src/types/pi.ts` 中的 `PiShellApi` 契约签名。
 *   2. 使用 Electron 32+ 标准 `webUtils.getPathForFile(file)` 能力暴露
 *      `getPathForFile` / `getFilePath` 辅助函数，让前端在拖拽本地文件/图片到对话框时
 *      能够安全精准地获取真实磁盘绝对路径，而无需开启危险的 nodeIntegration。
 * ============================================================
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

/** 安全提取前端拖拽 File 对象对应的本地磁盘绝对路径 */
function resolveDroppedFilePath(file: File): string {
  try {
    return webUtils.getPathForFile(file) || '';
  } catch {
    return '';
  }
}

contextBridge.exposeInMainWorld('piShell', {
  // --- 原有 9 个核心 RPC 与会话方法 ---
  startBridge: (cwd?: string, sessionPath?: string) =>
    ipcRenderer.invoke('pi:start-bridge', cwd, sessionPath),

  getRuntimeInfo: () => ipcRenderer.invoke('pi:get-runtime-info'),

  sendCommand: (command: Record<string, unknown>) =>
    ipcRenderer.invoke('pi:send-command', command),

  sendExtensionUiResponse: (payload: {
    id: string;
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
  }) => ipcRenderer.invoke('pi:extension-ui-response', payload),

  listNativeSessions: (filterCwd?: string) =>
    ipcRenderer.invoke('pi:list-sessions', filterCwd),

  pickWorkspaceFolder: () => ipcRenderer.invoke('pi:pick-folder'),

  openAuthTerminal: () => ipcRenderer.invoke('pi:open-auth-terminal'),

  onEvent: (listener: (event: Record<string, unknown>) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, data: Record<string, unknown>) => {
      listener(data);
    };
    ipcRenderer.on('pi:event', handler);
    return () => {
      ipcRenderer.removeListener('pi:event', handler);
    };
  },

  onRuntimeChange: (listener: (info: Record<string, unknown>) => void) => {
    const handler = (_e: Electron.IpcRendererEvent, info: Record<string, unknown>) => {
      listener(info);
    };
    ipcRenderer.on('pi:runtime', handler);
    return () => {
      ipcRenderer.removeListener('pi:runtime', handler);
    };
  },

  // --- 新增：原生 Provider 凭证管理、脱敏状态探测与 OAuth 登录 ---
  getProviderStatuses: () => ipcRenderer.invoke('pi:get-provider-statuses'),

  saveProviderApiKey: (providerId: string, apiKey: string) =>
    ipcRenderer.invoke('pi:save-provider-api-key', providerId, apiKey),

  removeProviderAuth: (providerId: string) =>
    ipcRenderer.invoke('pi:remove-provider-auth', providerId),

  loginProviderOAuth: (providerId: string) =>
    ipcRenderer.invoke('pi:login-provider-oauth', providerId),

  saveLocalProviderEndpoint: (config: { providerId: string; baseUrl: string; modelId: string }) =>
    ipcRenderer.invoke('pi:save-local-provider-endpoint', config),

  getProviderCatalogPreviews: () => ipcRenderer.invoke('pi:get-provider-catalog-previews'),

  refreshPiModelCatalog: () => ipcRenderer.invoke('pi:refresh-pi-model-catalog'),

  fetchProviderLiveModels: (
    providerId: string,
    options?: { baseUrlOverride?: string; autoSync?: boolean }
  ) => ipcRenderer.invoke('pi:fetch-provider-live-models', providerId, options),

  updateProviderCustomModels: (
    providerId: string,
    action: 'add' | 'remove',
    model: {
      id: string;
      name?: string;
      contextWindow?: number;
      maxTokens?: number;
      reasoning?: boolean;
      baseUrl?: string;
      manualContextWindow?: boolean;
    }
  ) => ipcRenderer.invoke('pi:update-provider-custom-models', providerId, action, model),

  // --- 新增：Pi 内核版本检查、一键无感更新与资源管理器快捷打开 ---
  checkPiUpdate: () => ipcRenderer.invoke('pi:check-pi-update'),

  runPiUpdate: () => ipcRenderer.invoke('pi:run-pi-update'),

  openPathInExplorer: (targetPath: string) =>
    ipcRenderer.invoke('pi:open-path-in-explorer', targetPath),

  // --- 新增：Pi Shell 外壳自身 GitHub 更新、客户端热重启与桌面快捷方式创建 ---
  checkShellUpdate: () => ipcRenderer.invoke('pi:check-shell-update'),

  saveShellRepoConfig: (repoSlug: string) =>
    ipcRenderer.invoke('pi:save-shell-repo-config', repoSlug),

  runShellUpdate: () => ipcRenderer.invoke('pi:run-shell-update'),

  relaunchApp: () => ipcRenderer.invoke('pi:relaunch-app'),

  createDesktopShortcut: () => ipcRenderer.invoke('pi:create-desktop-shortcut'),

  // --- 新增：对话框附件/图片选择、拖拽文件解析与 `@` 工作区文件检索 ---
  pickAttachments: () => ipcRenderer.invoke('pi:pick-attachments'),

  readDroppedFilePaths: (filePaths: string[]) =>
    ipcRenderer.invoke('pi:read-dropped-file-paths', filePaths),

  readClipboardAttachments: () =>
    ipcRenderer.invoke('pi:read-clipboard-attachments'),

  listWorkspaceFiles: (query?: string) =>
    ipcRenderer.invoke('pi:list-workspace-files', query),

  // --- Electron 32+ 标准拖拽文件真实路径提取辅助（同时兼容两种命名习惯） ---
  getPathForFile: (file: File) => resolveDroppedFilePath(file),

  getFilePath: (file: File) => resolveDroppedFilePath(file),

  // --- 新增：多工作区管理与会话归档 / 删除 ---
  getWorkspaces: () => ipcRenderer.invoke('pi:get-workspaces'),

  addWorkspace: (dirPath: string) => ipcRenderer.invoke('pi:add-workspace', dirPath),

  removeWorkspace: (dirPath: string) => ipcRenderer.invoke('pi:remove-workspace', dirPath),

  setSessionArchived: (sessionId: string, archived: boolean) =>
    ipcRenderer.invoke('pi:set-session-archived', sessionId, archived),

  deleteNativeSession: (filePath: string, sessionId: string) =>
    ipcRenderer.invoke('pi:delete-native-session', filePath, sessionId),

  // --- 新增：原生环境快照（规则/Skills/MCP）、MCP 启停与全局 AGENTS.md 管理 ---
  getEnvironmentSnapshot: (cwd?: string) =>
    ipcRenderer.invoke('pi:get-environment-snapshot', cwd),

  updateMcpServer: (
    name: string,
    patch: { enabled?: boolean; exposure?: string; description?: string }
  ) => ipcRenderer.invoke('pi:update-mcp-server', name, patch),

  getGlobalAgentsMd: () => ipcRenderer.invoke('pi:get-global-agents-md'),

  saveGlobalAgentsMd: (content: string) =>
    ipcRenderer.invoke('pi:save-global-agents-md', content),

  // --- 新增：外部浏览器打开、右侧文件预览读取与资源管理器定位 ---
  openExternalUrl: (url: string) => ipcRenderer.invoke('pi:open-external-url', url),

  readFileForPreview: (targetPath: string, cwd?: string) =>
    ipcRenderer.invoke('pi:read-file-preview', targetPath, cwd),

  revealFileInExplorer: (filePath: string) =>
    ipcRenderer.invoke('pi:reveal-file-in-explorer', filePath),

  openFileExternal: (filePath: string) =>
    ipcRenderer.invoke('pi:open-file-external', filePath),

  // --- 新增：Pi 扩展直连控制客户端右侧内置浏览器 ---
  reportBrowserWebContentsId: (wcId: number) => {
    ipcRenderer.send('pi:browser-wc-id', wcId);
  },

  reportBrowserLoadDone: (payload: {
    reqId: string;
    ok: boolean;
    url: string;
    title: string;
    wcId?: number;
    error?: string;
  }) => {
    ipcRenderer.send('pi:browser-nav-done', payload);
  },

  onBrowserNavigateRequest: (
    listener: (payload: { reqId: string; url: string }) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { reqId: string; url: string }
    ) => {
      listener(payload);
    };
    ipcRenderer.on('pi:browser-navigate', handler);
    return () => {
      ipcRenderer.removeListener('pi:browser-navigate', handler);
    };
  },

  onBrowserCloseRequest: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on('pi:browser-close', handler);
    return () => {
      ipcRenderer.removeListener('pi:browser-close', handler);
    };
  },

  focusMainWindow: () => {
    ipcRenderer.send('pi:focus-main-window');
  },

  // --- 新增：命令行环境探测与原生 shellPath / PowerShell 模式切换 ---
  getShellEnvironmentStatus: () => ipcRenderer.invoke('pi:get-shell-env'),
  pickBashExecutable: () => ipcRenderer.invoke('pi:pick-bash-exe'),
  setShellToolMode: (mode: 'bash' | 'powershell') =>
    ipcRenderer.invoke('pi:set-shell-mode', mode),

  // --- 新增：多会话并发 Worker 池与桌面通知 ---
  activateSession: (opts: {
    cwd: string;
    sessionPath?: string;
    sessionId?: string;
    title?: string;
    isNew?: boolean;
    loadout?: unknown;
  }) => ipcRenderer.invoke('pi:activate-session', opts),

  getPoolStatus: () => ipcRenderer.invoke('pi:get-pool-status'),

  onPoolStatusChange: (
    listener: (payload: { activeSessionId: string | null; workers: unknown[] }) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { activeSessionId: string | null; workers: unknown[] }
    ) => listener(payload);
    ipcRenderer.on('pi:pool-status', handler);
    return () => ipcRenderer.removeListener('pi:pool-status', handler);
  },

  onFocusSessionRequest: (
    listener: (payload: { sessionId?: string; sessionFile?: string; cwd?: string }) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      payload: { sessionId?: string; sessionFile?: string; cwd?: string }
    ) => listener(payload);
    ipcRenderer.on('pi:focus-session', handler);
    return () => ipcRenderer.removeListener('pi:focus-session', handler);
  },

  getDesktopNotifyEnabled: () => ipcRenderer.invoke('pi:get-desktop-notify'),
  setDesktopNotifyEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('pi:set-desktop-notify', enabled),

  // --- 新增：工作区 Git 改动总览、Diff、安全撤销与本地提交 ---
  getGitStatus: (cwd?: string) => ipcRenderer.invoke('pi:git-status', cwd),
  getGitFileDiff: (relPath: string, status: string, cwd?: string, oldPath?: string) =>
    ipcRenderer.invoke('pi:git-diff', relPath, status, cwd, oldPath),
  discardGitFile: (relPath: string, status: string, cwd?: string, oldPath?: string) =>
    ipcRenderer.invoke('pi:git-discard', relPath, status, cwd, oldPath),
  commitGitChanges: (message: string, cwd?: string) =>
    ipcRenderer.invoke('pi:git-commit', message, cwd),

  // --- 新增：Ctrl+K 全文会话检索、Git 检查点回滚、Worktree 隔离、Prompt 模板与外部接力 ---
  searchNativeSessions: (query: string) => ipcRenderer.invoke('pi:search-sessions', query),

  createGitCheckpoint: (opts: {
    cwd?: string;
    sessionId: string;
    promptPreview: string;
    turnIndex: number;
  }) => ipcRenderer.invoke('pi:create-checkpoint', opts),
  listGitCheckpoints: (sessionId: string) => ipcRenderer.invoke('pi:list-checkpoints', sessionId),
  restoreGitCheckpoint: (opts: { cwd?: string; treeHash: string; sessionId?: string }) =>
    ipcRenderer.invoke('pi:restore-checkpoint', opts),

  inspectGitWorktree: (cwd?: string) => ipcRenderer.invoke('pi:git-worktree-inspect', cwd),
  createGitWorktree: (cwd?: string) => ipcRenderer.invoke('pi:git-worktree-create', cwd),
  mergeGitWorktreeToMain: (worktreePath?: string) =>
    ipcRenderer.invoke('pi:git-worktree-merge', worktreePath),
  removeGitWorktree: (worktreePath?: string) =>
    ipcRenderer.invoke('pi:git-worktree-remove', worktreePath),

  listPromptTemplates: () => ipcRenderer.invoke('pi:list-prompt-templates'),
  savePromptTemplate: (name: string, content: string, previousFileName?: string) =>
    ipcRenderer.invoke('pi:save-prompt-template', name, content, previousFileName),
  deletePromptTemplate: (fileName: string) =>
    ipcRenderer.invoke('pi:delete-prompt-template', fileName),

  openInExternalTool: (targetPath: string, tool: 'vscode' | 'terminal' | 'explorer') =>
    ipcRenderer.invoke('pi:open-external-tool', targetPath, tool),

  // --- 新增：联网搜索服务商配置（免费开放源 / 博查 / Tavily / Brave） ---
  getWebSearchConfig: () => ipcRenderer.invoke('pi:get-web-search-config'),
  saveWebSearchConfig: (opts: {
    provider: 'free' | 'bocha' | 'tavily' | 'brave';
    apiKey?: string;
    clearKey?: boolean;
  }) => ipcRenderer.invoke('pi:save-web-search-config', opts),

  // --- 新增：Pi 原生增强能力（Codemode 开关 / 自适应自动压缩 / 敏感路径防误写） ---
  getCodemodeStatus: () => ipcRenderer.invoke('pi:get-codemode-status'),
  setCodemodeEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('pi:set-codemode-enabled', enabled),
  getAutocompactConfig: () => ipcRenderer.invoke('pi:get-autocompact-config'),
  saveAutocompactConfig: (cfg: {
    mode: 'auto' | 'percent' | 'tokens' | 'off';
    value?: number;
  }) => ipcRenderer.invoke('pi:save-autocompact-config', cfg),
  getProtectedPathsConfig: () => ipcRenderer.invoke('pi:get-protected-paths'),
  saveProtectedPathsConfig: (patch: { enabled?: boolean; paths?: string[] }) =>
    ipcRenderer.invoke('pi:save-protected-paths', patch),

  // --- 新增：会话偏好、按会话隔离「能力」延迟生效装载与左侧「技能」管理库 ---
  getSessionPreferences: () => ipcRenderer.invoke('pi:get-session-preferences'),
  saveSessionPreferences: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke('pi:save-session-preferences', patch),

  getActiveLoadout: () => ipcRenderer.invoke('pi:get-active-loadout'),
  applySessionLoadout: (
    loadout: Record<string, unknown>,
    opts?: { cwd?: string; sessionPath?: string; sessionId?: string; title?: string }
  ) => ipcRenderer.invoke('pi:apply-session-loadout', loadout, opts),

  listSkillsLibrary: (cwd?: string) => ipcRenderer.invoke('pi:list-skills-library', cwd),
  readSkillDetail: (filePath: string, cwd?: string) =>
    ipcRenderer.invoke('pi:read-skill-detail', filePath, cwd),
  saveSkillDetail: (filePath: string, content: string, cwd?: string) =>
    ipcRenderer.invoke('pi:save-skill-detail', filePath, content, cwd),
  createBlankSkill: (name: string, description: string, targetRootDir?: string, cwd?: string) =>
    ipcRenderer.invoke('pi:create-blank-skill', name, description, targetRootDir, cwd),
  importSkillFromGit: (repoUrl: string, targetRootDir?: string) =>
    ipcRenderer.invoke('pi:import-skill-from-git', repoUrl, targetRootDir),
  pickSkillSourceFolder: () => ipcRenderer.invoke('pi:pick-skill-source-folder'),
  removeSkillSourceFolder: (dirPath: string) =>
    ipcRenderer.invoke('pi:remove-skill-source-folder', dirPath),
  toggleStarSkill: (skillDirPath: string) =>
    ipcRenderer.invoke('pi:toggle-star-skill', skillDirPath),
  deleteSkillFolder: (dirPath: string, cwd?: string) =>
    ipcRenderer.invoke('pi:delete-skill-folder', dirPath, cwd),

  // --- 新增：Antigravity 可插拔可视化管理（状态 / 配置 / 号池 / 配额 / 模型 / OAuth 登录） ---
  detectAntigravityPlugin: () => ipcRenderer.invoke('pi:antigravity-detect'),

  getAntigravityState: () => ipcRenderer.invoke('pi:antigravity-get-state'),

  setAntigravityEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('pi:antigravity-set-enabled', enabled),

  updateAntigravityConfig: (patch: {
    transport?: 'acp' | 'cli';
    permissionMode?: 'follow' | 'skip' | 'auto' | 'accept-edits' | 'plan';
    proxyUrl?: string;
  }) => ipcRenderer.invoke('pi:antigravity-update-config', patch),

  addAntigravityAccount: (opts: { alias: string; proxyUrl?: string }) =>
    ipcRenderer.invoke('pi:antigravity-add-account', opts),

  updateAntigravityAccount: (opts: {
    id: string;
    alias?: string;
    enabled?: boolean;
    proxyUrl?: string;
    clearProxy?: boolean;
  }) => ipcRenderer.invoke('pi:antigravity-update-account', opts),

  removeAntigravityAccount: (id: string) =>
    ipcRenderer.invoke('pi:antigravity-remove-account', id),

  setAntigravityPreferred: (family: 'gemini' | 'claude', accountId: string | null) =>
    ipcRenderer.invoke('pi:antigravity-set-preferred', family, accountId),

  clearAntigravityCooldown: (accountId?: string) =>
    ipcRenderer.invoke('pi:antigravity-clear-cooldown', accountId),

  refreshAntigravityQuota: (accountId?: string) =>
    ipcRenderer.invoke('pi:antigravity-refresh-quota', accountId),

  refreshAntigravityModels: () => ipcRenderer.invoke('pi:antigravity-refresh-models'),

  startAntigravityLogin: (accountId: string) =>
    ipcRenderer.invoke('pi:antigravity-start-login', accountId),

  submitAntigravityLoginCode: (accountId: string, rawCode: string) =>
    ipcRenderer.invoke('pi:antigravity-submit-login-code', accountId, rawCode),

  cancelAntigravityLogin: (accountId: string) =>
    ipcRenderer.invoke('pi:antigravity-cancel-login', accountId),

  onAntigravityLoginEvent: (
    listener: (ev: {
      accountId: string;
      status: 'starting' | 'awaiting_code' | 'completing' | 'success' | 'error' | 'cancelled';
      authUrl?: string | null;
      message?: string;
      email?: string | null;
    }) => void
  ) => {
    const handler = (
      _e: Electron.IpcRendererEvent,
      ev: {
        accountId: string;
        status: 'starting' | 'awaiting_code' | 'completing' | 'success' | 'error' | 'cancelled';
        authUrl?: string | null;
        message?: string;
        email?: string | null;
      }
    ) => {
      listener(ev);
    };
    ipcRenderer.on('pi:antigravity-login-event', handler);
    return () => {
      ipcRenderer.removeListener('pi:antigravity-login-event', handler);
    };
  },
});
