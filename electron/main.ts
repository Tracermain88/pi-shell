/**
 * ============================================================
 * 【模块说明】Electron 桌面应用主进程入口（electron/main.ts）
 * 【核心职责】
 *   1. 创建极简现代的 Windows 原生桌面窗口（默认 1280×820，纯白底色防白屏闪烁，自动隐藏传统菜单栏）。
 *   2. 管理唯一原生 PiRpcBridge 实例，将 Pi 的流式事件与运行态实时透传给渲染层。
 *   3. 注册全量纯原生桌面 IPC 服务：
 *      - 原生会话树 `.jsonl` 磁盘扫描与工作区切换；
 *      - 原生 `<agent-dir>/auth.json` 与 `models.json` 凭证读写、脱敏状态探测与 OAuth 终端登录；
 *      - Pi 内核在线版本检测与一键热更新（自动暂停/释放锁并在更新后恢复原会话连接）；
 *      - 对话框多选文件/图片附件、拖拽路径解析与工作区 `@` 文件极速模糊检索。
 *   4. 应用退出前有序关闭 Pi 后台进程，绝不残留僵尸进程。
 * ============================================================
 */
import './winHidePreload';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { resolvePiAgentDir } from './piRpcBridge';
import { getPoolIconPath, PiWorkerPool, type ActivateSessionOptions } from './piWorkerPool';
import { BuiltinBrowserBridge } from './builtinBrowserBridge';
import {
  commitGitChanges,
  discardGitFileChanges,
  getGitFileDiff,
  getGitWorkspaceStatus,
  type GitFileChangeKind,
} from './gitChanges';
import {
  fetchProviderLiveModels,
  getProviderCatalogPreviews,
  refreshPiModelCatalog,
  updateProviderCustomModels,
} from './modelCatalogSync';
import { scanNativeSessions, searchNativeSessions } from './sessionScanner';
import {
  createGitCheckpoint,
  listGitCheckpoints,
  restoreGitCheckpoint,
} from './gitCheckpoints';
import {
  createGitWorktree,
  inspectGitWorktree,
  mergeGitWorktreeToMain,
  removeGitWorktree,
} from './gitWorktrees';
import {
  deletePromptTemplate,
  getWebSearchConfigStatus,
  listPromptTemplates,
  openInExternalTool,
  savePromptTemplate,
  saveWebSearchConfig,
} from './promptTemplatesAndApps';
import {
  addCustomSkillSource,
  addWorkspace,
  buildDefaultSessionLoadout,
  checkPiUpdate,
  checkShellUpdate,
  createDesktopShortcut,
  deleteNativeSession,
  ensureDefaultCodemodeConfigured,
  getArchivedSessionIdSet,
  getAutocompactConfig,
  getBundledFileHashes,
  getCodemodeStatus,
  getCustomSkillSources,
  getDesktopNotifyEnabled,
  getEnvironmentSnapshot,
  getGlobalAgentsMd,
  getProtectedPathsConfig,
  getProviderStatuses,
  getSessionPreferences,
  getShellEnvironmentStatus,
  getStarredSkills,
  getWorkspaces,
  listWorkspaceFiles,
  loginProviderOAuth,
  openExternalUrl,
  openFileExternal,
  openPathInExplorer,
  pickAttachments,
  readClipboardAttachments,
  readDroppedFilePaths,
  readFileForPreview,
  removeCustomSkillSource,
  removeProviderAuth,
  removeWorkspace,
  resolveStartupWorkspaceDir,
  revealFileInExplorer,
  runPiUpdate,
  runShellUpdate,
  saveAutocompactConfig,
  saveBundledFileHashes,
  saveGlobalAgentsMd,
  saveLocalProviderEndpoint,
  saveProtectedPathsConfig,
  saveProviderApiKey,
  saveSessionPreferences,
  saveShellPathConfig,
  saveShellRepoConfig,
  setCodemodeEnabled,
  setDesktopNotifyEnabled,
  setLastWorkspace,
  setSessionArchived,
  setShellToolModeConfig,
  toggleStarredSkill,
  updateMcpServer,
  type SessionPreferences,
} from './updaterAndAuth';
import {
  createBlankSkill,
  deleteSkillFolder,
  importSkillFromGit,
  listSkillsLibrary,
  readSkillDetail,
  saveSkillDetail,
  type SessionLoadout,
} from './skillsLibrary';
import {
  addAntigravityAccount,
  cancelAntigravityLogin,
  clearAntigravityCooldown,
  detectAntigravityPlugin,
  disposeAntigravityBridge,
  getAntigravityState,
  refreshAntigravityModels,
  refreshAntigravityQuota,
  removeAntigravityAccount,
  setAntigravityEnabled,
  setAntigravityPreferred,
  startAntigravityLogin,
  submitAntigravityLoginCode,
  updateAntigravityAccount,
  updateAntigravityConfig,
  type AntigravityAccountPatch,
  type AntigravityConfigPatch,
  type AntigravityLoginEvent,
  type AgyModelFamily,
} from './antigravityBridge';

// 设置 Windows 原生 AppUserModelID，确保任务栏与桌面快捷方式正确绑定专属 π 图标
app.setAppUserModelId('com.pishell.native');

// 桌面快捷方式直接拉起 electron.exe 时兜底绑定 D 盘原生数据目录，绝不污染 C 盘
if (
  (!process.env.PI_CODING_AGENT_DIR || !process.env.PI_CODING_AGENT_DIR.trim()) &&
  fs.existsSync('D:\\aiwork\\piwork')
) {
  process.env.PI_CODING_AGENT_DIR = 'D:\\aiwork\\piwork\\pi-agent';
}

// 将 Electron 应用用户数据（userData）与浏览器会话缓存（sessionData）统一重定向至 D 盘，彻底杜绝 C 盘 AppData\Roaming 落盘
if (fs.existsSync('D:\\aiwork\\dev-env')) {
  const dSessionDir = 'D:\\aiwork\\dev-env\\pishell-browser-data';
  try {
    fs.mkdirSync(dSessionDir, { recursive: true });
    app.setPath('userData', dSessionDir);
    app.setPath('sessionData', dSessionDir);
  } catch {
    // 忽略目录设置失败，回退默认路径
  }
}

// 单实例互斥锁：防止重复点击桌面图标启动多个进程争抢浏览器缓存锁导致无响应
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

let mainWindow: BrowserWindow | null = null;
const bridge = new PiWorkerPool(() => mainWindow, getPoolIconPath());
bridge.setNotificationsEnabled(getDesktopNotifyEnabled());
const builtinBrowserBridge = new BuiltinBrowserBridge(
  () => mainWindow,
  () => bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir()
);

/** 计算缓冲区 SHA-256 十六进制摘要 */
function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 识别文件是否属于旧版 Pi Shell 官方释放的内置扩展或 Skill（防止老用户未记录初始哈希时卡在旧版，同时保护真正手写的自定义文件） */
function isLegacyOfficialBundledContent(relKey: string, text: string): boolean {
  if (relKey.startsWith('extensions/')) {
    return (
      text.includes('【模块说明】Pi Shell') ||
      text.includes('【模块说明】Pi 原生') ||
      text.includes('【模块说明】Pi ')
    );
  }
  if (relKey === 'skills/ui-browser-verify/SKILL.md') {
    return text.includes('name: ui-browser-verify');
  }
  return false;
}

/**
 * 启动时自动补齐并无感热升级 Pi 原生扩展与技能模板：
 * - 新安装文件：直接拷贝并记录官方模板 SHA-256 至 pi-shell-meta.json；
 * - 老版本升级：若磁盘文件哈希等于上次记录的旧官方哈希（说明用户未自行魔改），或含有旧版官方头标识且内容落后于新模板，自动覆盖升级；
 * - 用户自定义魔改文件：哈希既不等于新模板也不等于旧官方基线时安全跳过，100% 尊重用户定制。
 */
function ensureBundledExtensions(): void {
  const extNames = [
    'task-steps.ts',
    'builtin-browser.ts',
    'ask-question.ts',
    'web-tools.ts',
    'subagent.ts',
    'safety-and-plan.ts',
    'trigger-compact.ts',
    'handoff.ts',
    'bookmark.ts',
    'protected-paths.ts',
  ];
  const skillNames = ['ui-browser-verify'];
  try {
    const agentDir = resolvePiAgentDir();
    const prevHashes = getBundledFileHashes();
    const nextHashes: Record<string, string> = { ...prevHashes };
    let hashesChanged = false;

    const syncBundledItem = (relKey: string, templatePath: string, targetPath: string) => {
      if (!fs.existsSync(templatePath)) return;
      const tplBuf = fs.readFileSync(templatePath);
      const tplHash = sha256Hex(tplBuf);

      if (!fs.existsSync(targetPath)) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, tplBuf);
        nextHashes[relKey] = tplHash;
        hashesChanged = true;
        return;
      }

      const curBuf = fs.readFileSync(targetPath);
      const curHash = sha256Hex(curBuf);
      if (curHash === tplHash) {
        if (nextHashes[relKey] !== tplHash) {
          nextHashes[relKey] = tplHash;
          hashesChanged = true;
        }
        return;
      }

      const recordedOfficialHash = prevHashes[relKey];
      const shouldUpgradeOfficial = recordedOfficialHash
        ? curHash === recordedOfficialHash
        : isLegacyOfficialBundledContent(relKey, curBuf.toString('utf8'));

      if (shouldUpgradeOfficial) {
        const tmpTarget = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
        try {
          fs.writeFileSync(tmpTarget, tplBuf);
          fs.renameSync(tmpTarget, targetPath);
        } catch {
          try {
            if (fs.existsSync(tmpTarget)) fs.unlinkSync(tmpTarget);
          } catch {
            // 忽略清理异常
          }
          fs.writeFileSync(targetPath, tplBuf);
        }
        nextHashes[relKey] = tplHash;
        hashesChanged = true;
      }
    };

    const extDir = path.join(agentDir, 'extensions');
    for (const fileName of extNames) {
      syncBundledItem(
        `extensions/${fileName}`,
        path.join(__dirname, '..', 'templates', 'extensions', fileName),
        path.join(extDir, fileName)
      );
    }
    for (const skillName of skillNames) {
      syncBundledItem(
        `skills/${skillName}/SKILL.md`,
        path.join(__dirname, '..', 'templates', 'skills', skillName, 'SKILL.md'),
        path.join(agentDir, 'skills', skillName, 'SKILL.md')
      );
    }

    if (hashesChanged) {
      saveBundledFileHashes(nextHashes);
    }
  } catch {
    // 静默容错，不影响主进程启动
  }
}

/**
 * 当用户在设置中心修改了原生 auth.json 或 models.json 后：
 * 若当前后台 Pi RPC 进程处于空闲态（未在流式输出中），自动无感热重启并保持当前会话文件，
 * 让前端模型选择器立刻同步到最新解锁的模型列表！
 */
async function hotReloadBridgeIfIdle(): Promise<boolean> {
  const runtime = bridge.getRuntimeInfo();
  if (!runtime.connected || bridge.hasAnyRunningWorker()) return false;

  try {
    const state = await bridge
      .sendCommand<{ isStreaming?: boolean; sessionFile?: string }>({ type: 'get_state' }, 2000)
      .catch(() => null);
    if (state?.isStreaming || bridge.hasAnyRunningWorker()) {
      // 前台或后台有任务在流式执行时不打断
      return false;
    }
    const activeSessionFile = state?.sessionFile || bridge.getLastSessionPath();
    const curLoadout = bridge.getActiveLoadout();
    await bridge.stop();
    await bridge.activateSession({
      cwd: runtime.cwd,
      sessionPath: activeSessionFile,
      isNew: !activeSessionFile,
      loadout: curLoadout,
    });
    return true;
  } catch {
    // 忽略热重载非致命异常
    return false;
  }
}

/** 创建现代极简主桌面窗口（Antigravity 同款一体化沉浸标题栏） */
function createMainWindow(): void {
  const rawIcon = path.join(__dirname, '..', 'build', 'icon.ico');
  const unpackedIcon = rawIcon.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Pi Shell',
    icon: fs.existsSync(unpackedIcon) ? unpackedIcon : rawIcon,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#FFFFFF',
      symbolColor: '#3F3F46',
      height: 40,
    },
    backgroundColor: '#FFFFFF',
    // 直接显示纯白原生窗口（已设纯白底色杜绝闪烁，彻底规避 Electron 35 + Windows 下 show:false 时 ready-to-show 偶发不触发导致窗口隐身卡死的缺陷）
    show: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 开启原生 <webview> 标签以支持右侧内置浏览器面板（缓存与 Cookie 已锁在 D 盘 sessionData）
      webviewTag: true,
    },
  });

  // 隐藏默认顶部传统菜单栏，保持纯净现代桌面观感
  mainWindow.setMenuBarVisibility(false);

  // 安全加固：强制剥离任何 <webview> 挂载时的非法 preload 并锁死 nodeIntegration=false / contextIsolation=true
  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
  });

  // 安全防护：阻止外部链接意外导航劫持主窗口，未拦截的新窗口默认交由外部浏览器处理
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void openExternalUrl(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const isLocalDev = targetUrl.startsWith('http://127.0.0.1:') || targetUrl.startsWith('http://localhost:');
    const isLocalFile = targetUrl.startsWith('file://');
    if (!isLocalDev && !isLocalFile) {
      event.preventDefault();
      void openExternalUrl(targetUrl);
    }
  });

  // 兜底确保窗口可见并置前聚焦
  const ensureVisibleAndFocus = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  };
  mainWindow.once('ready-to-show', ensureVisibleAndFocus);
  mainWindow.webContents.once('did-finish-load', ensureVisibleAndFocus);

  // 默认直接加载生产 dist/index.html（让桌面快捷方式双击原生秒开无延迟）；仅显式传 --dev 或 PI_SHELL_DEV=1 时连接 Vite 热更新
  const isExplicitDev =
    !app.isPackaged &&
    (process.env.PI_SHELL_DEV === '1' || process.argv.includes('--dev'));
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5174';
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html');

  if (!isExplicitDev && fs.existsSync(distIndex)) {
    mainWindow.loadFile(distIndex);
  } else {
    mainWindow.loadURL(devUrl).catch(() => {
      if (fs.existsSync(distIndex)) {
        mainWindow?.loadFile(distIndex);
      }
    });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ============================================================================
// 将后台 PiRpcBridge 事件实时透传给渲染进程窗口
// ============================================================================
bridge.on('event', (record: Record<string, unknown>) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // 若扩展发起了原生 setTitle，同步更新桌面窗口标题
  if (
    record.type === 'extension_ui_request' &&
    record.method === 'setTitle' &&
    typeof record.title === 'string'
  ) {
    mainWindow.setTitle(record.title);
  }
  mainWindow.webContents.send('pi:event', record);
});

bridge.on('runtime', (info) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('pi:runtime', info);
});

bridge.on('pool-status', (payload) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('pi:pool-status', payload);
});

bridge.on('focus-session', (payload) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('pi:focus-session', payload);
});

// ============================================================================
// 注册全量 IPC 接口供前端界面（window.piShell）调用
// ============================================================================
function registerIpcHandlers(): void {
  // --- 1. 核心 Pi RPC 进程桥与会话控制 ---
  ipcMain.handle('pi:start-bridge', async (_e, cwd?: string, sessionPath?: string) => {
    const dir = cwd || resolveStartupWorkspaceDir();
    const savedList = getWorkspaces(dir);
    const isSaved = savedList.some(
      (w) => path.resolve(w).toLowerCase() === path.resolve(dir).toLowerCase()
    );
    if (!sessionPath || isSaved) {
      addWorkspace(dir, dir);
      setLastWorkspace(dir);
    }
    return bridge.start(dir, sessionPath);
  });

  ipcMain.handle('pi:activate-session', async (_e, opts: ActivateSessionOptions) => {
    const dir = opts?.cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    const savedList = getWorkspaces();
    const isSaved = savedList.some(
      (w) => path.resolve(w).toLowerCase() === path.resolve(dir).toLowerCase()
    );
    // 仅当用户主动新建/切换工作区或目标目录已在收藏列表中时持久化，避免在「全部」视图误点旧会话复活已删目录
    if (opts?.isNew || isSaved) {
      addWorkspace(dir, dir);
      setLastWorkspace(dir);
    }
    return bridge.activateSession({ ...opts, cwd: dir });
  });

  ipcMain.handle('pi:get-pool-status', async () => {
    return {
      activeSessionId: bridge.getActiveSessionId(),
      workers: bridge.getPoolBadges(),
    };
  });

  ipcMain.handle('pi:get-desktop-notify', () => {
    return getDesktopNotifyEnabled();
  });

  ipcMain.handle('pi:set-desktop-notify', (_e, enabled: boolean) => {
    const next = setDesktopNotifyEnabled(Boolean(enabled));
    bridge.setNotificationsEnabled(next);
    return next;
  });

  ipcMain.handle('pi:get-runtime-info', async () => {
    return bridge.getRuntimeInfo();
  });

  ipcMain.handle('pi:send-command', async (_e, command: Record<string, unknown>) => {
    return bridge.sendCommand(command);
  });

  ipcMain.handle(
    'pi:extension-ui-response',
    async (
      _e,
      payload: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean }
    ) => {
      bridge.sendExtensionUiResponse(payload);
    }
  );

  ipcMain.handle('pi:list-sessions', async (_e, filterCwd?: string) => {
    return scanNativeSessions(resolvePiAgentDir(), filterCwd, getArchivedSessionIdSet());
  });

  ipcMain.handle('pi:pick-folder', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Pi 工作区文件夹',
      defaultPath: bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir(),
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // 兼容旧版通用原生终端登录入口
  ipcMain.handle('pi:open-auth-terminal', async () => {
    await loginProviderOAuth();
  });

  // --- 2. 原生 Provider 凭证读写、脱敏状态探测与 OAuth 订阅登录 ---
  ipcMain.handle('pi:get-provider-statuses', async () => {
    return getProviderStatuses();
  });

  ipcMain.handle('pi:save-provider-api-key', async (_e, providerId: string, apiKey: string) => {
    const res = await saveProviderApiKey(providerId, apiKey);
    if (!res.success) return res;
    // 保存密钥后自动触发 Pi 云端目录刷新 + 厂商官方 live `/models` 实时探测，确保第一时间拉取最新模型
    let syncedCount = 0;
    let message = '已保存密钥并同步最新模型目录';
    try {
      const fetchRes = await fetchProviderLiveModels(providerId, { autoSync: true });
      syncedCount = fetchRes.autoSyncedIds.length;
      if (fetchRes.message) {
        message = `已保存密钥 · ${fetchRes.message}`;
      }
    } catch {
      // 网络离线时静默降级，不影响本地密钥保存与热重载
    }
    await hotReloadBridgeIfIdle();
    return { ...res, syncedCount, message };
  });

  ipcMain.handle('pi:remove-provider-auth', async (_e, providerId: string) => {
    const res = await removeProviderAuth(providerId);
    if (res.success) {
      await hotReloadBridgeIfIdle();
    }
    return res;
  });

  ipcMain.handle('pi:login-provider-oauth', async (_e, providerId: string) => {
    await loginProviderOAuth(providerId);
  });

  ipcMain.handle(
    'pi:save-local-provider-endpoint',
    async (_e, config: { providerId: string; baseUrl: string; modelId: string }) => {
      const res = await saveLocalProviderEndpoint(config);
      if (res.success) {
        await hotReloadBridgeIfIdle();
      }
      return res;
    }
  );

  ipcMain.handle('pi:get-provider-catalog-previews', async () => {
    return getProviderCatalogPreviews();
  });

  ipcMain.handle('pi:refresh-pi-model-catalog', async () => {
    const res = await refreshPiModelCatalog();
    await hotReloadBridgeIfIdle();
    return res;
  });

  ipcMain.handle(
    'pi:fetch-provider-live-models',
    async (_e, providerId: string, options?: { baseUrlOverride?: string; autoSync?: boolean }) => {
      const res = await fetchProviderLiveModels(providerId, options || {});
      if (res.success) {
        await hotReloadBridgeIfIdle();
      }
      return res;
    }
  );

  ipcMain.handle(
    'pi:update-provider-custom-models',
    async (
      _e,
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
    ) => {
      const res = await updateProviderCustomModels(providerId, action, model);
      if (res.success) {
        await hotReloadBridgeIfIdle();
      }
      return res;
    }
  );

  // --- 3. Pi 内核版本检查、一键热更新与资源管理器快捷打开 ---
  ipcMain.handle('pi:check-pi-update', async () => {
    return checkPiUpdate();
  });

  ipcMain.handle('pi:run-pi-update', async () => {
    const prevRuntime = bridge.getRuntimeInfo();
    const targetCwd = prevRuntime.cwd || resolveStartupWorkspaceDir();
    let activeSessionFile = bridge.getLastSessionPath();

    // 更新前若前台在线先读取当前会话文件，随后无条件停止全部前/后台 Worker 以彻底释放 Windows 文件锁
    if (prevRuntime.connected) {
      try {
        const state = await bridge
          .sendCommand<{ sessionFile?: string }>({ type: 'get_state' }, 2000)
          .catch(() => null);
        if (state?.sessionFile) {
          activeSessionFile = state.sessionFile;
        }
      } catch {
        // 忽略
      }
    }
    await bridge.stop();

    const updateResult = await runPiUpdate();

    // 更新完成后自动重启 bridge 并无感续接原会话
    try {
      await bridge.start(targetCwd, activeSessionFile);
    } catch {
      // 若本机仍无可用 Pi，保持断开态并在 runtime 中暴露原因
    }

    return updateResult;
  });

  ipcMain.handle('pi:open-path-in-explorer', async (_e, targetPath: string) => {
    await openPathInExplorer(targetPath);
  });

  // --- 3b. Pi Shell 外壳自身 GitHub 更新、热重启与 Windows 桌面快捷图标 ---
  ipcMain.handle('pi:check-shell-update', async () => {
    return checkShellUpdate();
  });

  ipcMain.handle('pi:save-shell-repo-config', async (_e, repoSlug: string) => {
    return saveShellRepoConfig(repoSlug);
  });

  ipcMain.handle('pi:run-shell-update', async () => {
    return runShellUpdate();
  });

  ipcMain.handle('pi:relaunch-app', async () => {
    isQuitting = true;
    await bridge.stop();
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('pi:create-desktop-shortcut', async () => {
    return createDesktopShortcut();
  });

  // --- 4. 对话框原生附件/图片选择、拖拽文件解析与 `@` 工作区文件检索 ---
  ipcMain.handle('pi:pick-attachments', async () => {
    const cwd = bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return pickAttachments(mainWindow, cwd);
  });

  ipcMain.handle('pi:read-dropped-file-paths', async (_e, filePaths: string[]) => {
    const cwd = bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return readDroppedFilePaths(filePaths, cwd);
  });

  ipcMain.handle('pi:read-clipboard-attachments', async () => {
    const cwd = bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return readClipboardAttachments(cwd);
  });

  ipcMain.handle('pi:list-workspace-files', async (_e, query?: string) => {
    const cwd = bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return listWorkspaceFiles(query, cwd);
  });

  // --- 5. 多工作区管理与原生会话删除 / 归档 ---
  ipcMain.handle('pi:get-workspaces', async () => {
    return getWorkspaces();
  });

  ipcMain.handle('pi:add-workspace', async (_e, dirPath: string) => {
    return addWorkspace(dirPath);
  });

  ipcMain.handle('pi:remove-workspace', async (_e, dirPath: string) => {
    return removeWorkspace(dirPath);
  });

  ipcMain.handle('pi:set-session-archived', async (_e, sessionId: string, archived: boolean) => {
    return setSessionArchived(sessionId, archived);
  });

  ipcMain.handle('pi:delete-native-session', async (_e, filePath: string, sessionId: string) => {
    // 删除前先优雅停止关联该会话的前/后台 Worker，避免 Windows 文件锁或继续向已删文件写入
    await bridge.disposeSession(sessionId, filePath);
    return deleteNativeSession(filePath, sessionId);
  });

  // --- 6. 原生环境快照（第 0 步规则/Skills/MCP）、MCP 启停与全局 AGENTS.md 编辑 ---
  ipcMain.handle('pi:get-environment-snapshot', async (_e, cwdOverride?: string) => {
    const cwd = cwdOverride || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return getEnvironmentSnapshot(cwd);
  });

  ipcMain.handle(
    'pi:update-mcp-server',
    async (
      _e,
      name: string,
      patch: { enabled?: boolean; exposure?: 'deferred' | 'direct' | 'codemode' | 'hidden'; description?: string }
    ) => {
      const res = updateMcpServer(name, patch);
      if (res.success) {
        await hotReloadBridgeIfIdle();
      }
      return res;
    }
  );

  ipcMain.handle('pi:get-global-agents-md', async () => {
    return getGlobalAgentsMd();
  });

  ipcMain.handle('pi:save-global-agents-md', async (_e, content: string) => {
    const res = saveGlobalAgentsMd(content);
    if (res.success) {
      await hotReloadBridgeIfIdle();
    }
    return res;
  });

  // --- 7. 外部浏览器打开、右侧文件预览读取与资源管理器定位 ---
  ipcMain.handle('pi:open-external-url', async (_e, url: string) => {
    return openExternalUrl(url);
  });

  ipcMain.handle('pi:read-file-preview', async (_e, targetPath: string, cwdOverride?: string) => {
    const cwd = cwdOverride || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return readFileForPreview(targetPath, cwd);
  });

  ipcMain.handle('pi:reveal-file-in-explorer', async (_e, filePath: string) => {
    const cwd = bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return revealFileInExplorer(filePath, cwd);
  });

  ipcMain.handle('pi:open-file-external', async (_e, filePath: string) => {
    const cwd = bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return openFileExternal(filePath, cwd);
  });

  // --- 8. 右侧内置浏览器 <webview> 控制桥握手回调与主窗口焦点恢复 ---
  ipcMain.on('pi:browser-wc-id', (_e, wcId: number) => {
    if (wcId > 0) {
      builtinBrowserBridge.registerWebContentsId(wcId);
    } else {
      builtinBrowserBridge.clearWebContentsId(true);
    }
  });

  ipcMain.on('pi:focus-main-window', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.focus();
    }
  });

  ipcMain.on(
    'pi:browser-nav-done',
    (
      _e,
      payload: { reqId: string; ok: boolean; url: string; title: string; wcId?: number; error?: string }
    ) => {
      builtinBrowserBridge.notifyNavigationDone(payload);
    }
  );

  // --- 9. 命令行环境探测与原生 settings.json（shellPath / defaultTools）切换 ---
  ipcMain.handle('pi:get-shell-env', () => {
    return getShellEnvironmentStatus();
  });

  ipcMain.handle('pi:pick-bash-exe', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { success: false, status: getShellEnvironmentStatus(), error: '主窗口不可用' };
    }
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择本机 Git Bash 可执行文件 (bash.exe)',
      properties: ['openFile'],
      filters: [{ name: 'Bash 可执行文件', extensions: ['exe'] }],
    });
    if (picked.canceled || picked.filePaths.length === 0) {
      return { success: false, cancelled: true, status: getShellEnvironmentStatus() };
    }
    const res = saveShellPathConfig(picked.filePaths[0]);
    if (res.success) {
      await hotReloadBridgeIfIdle();
    }
    return res;
  });

  ipcMain.handle('pi:set-shell-mode', async (_e, mode: 'bash' | 'powershell') => {
    const res = setShellToolModeConfig(mode === 'powershell' ? 'powershell' : 'bash');
    if (res.success) {
      await hotReloadBridgeIfIdle();
    }
    return res;
  });

  // --- 10. 工作区 Git 改动总览、单文件 Diff、安全撤销与本地提交 ---
  ipcMain.handle('pi:git-status', async (_e, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return getGitWorkspaceStatus(targetCwd);
  });

  ipcMain.handle(
    'pi:git-diff',
    async (_e, relPath: string, status: GitFileChangeKind, cwd?: string, oldPath?: string) => {
      const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return getGitFileDiff(targetCwd, relPath, status, oldPath);
    }
  );

  ipcMain.handle(
    'pi:git-discard',
    async (_e, relPath: string, status: GitFileChangeKind, cwd?: string, oldPath?: string) => {
      const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return discardGitFileChanges(targetCwd, relPath, status, oldPath);
    }
  );

  ipcMain.handle('pi:git-commit', async (_e, message: string, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return commitGitChanges(targetCwd, message);
  });

  // --- 11. 原生 .jsonl 全局会话全文检索（供 Ctrl+K 命令面板） ---
  ipcMain.handle('pi:search-sessions', async (_e, query: string) => {
    return searchNativeSessions(resolvePiAgentDir(), query || '', getArchivedSessionIdSet(), 24);
  });

  // --- 12. 零污染纯 Git 轮次代码检查点（Checkpoint / Rewind） ---
  ipcMain.handle(
    'pi:create-checkpoint',
    async (
      _e,
      opts: { cwd?: string; sessionId: string; promptPreview: string; turnIndex: number }
    ) => {
      const targetCwd = opts?.cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return createGitCheckpoint({
        cwd: targetCwd,
        sessionId: opts.sessionId,
        promptPreview: opts.promptPreview,
        turnIndex: opts.turnIndex,
      });
    }
  );

  ipcMain.handle('pi:list-checkpoints', async (_e, sessionId: string) => {
    return listGitCheckpoints(sessionId || '');
  });

  ipcMain.handle(
    'pi:restore-checkpoint',
    async (_e, opts: { cwd?: string; treeHash: string; sessionId?: string }) => {
      const targetCwd = opts?.cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return restoreGitCheckpoint({
        cwd: targetCwd,
        treeHash: opts.treeHash,
        sessionId: opts.sessionId,
      });
    }
  );

  // --- 13. D 盘 Git Worktree 并发隔离工作区 ---
  ipcMain.handle('pi:git-worktree-inspect', async (_e, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return inspectGitWorktree(targetCwd);
  });

  ipcMain.handle('pi:git-worktree-create', async (_e, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return createGitWorktree(targetCwd);
  });

  ipcMain.handle('pi:git-worktree-merge', async (_e, worktreePath?: string) => {
    const targetCwd = worktreePath || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return mergeGitWorktreeToMain(targetCwd);
  });

  ipcMain.handle('pi:git-worktree-remove', async (_e, worktreePath?: string) => {
    const targetCwd = worktreePath || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    // 先解析真实 Worktree 根目录，停掉该根目录及其子目录下全部 Worker，彻底消除 Windows 目录锁 Permission denied
    const wtInfo = await inspectGitWorktree(targetCwd);
    const stopRoot = wtInfo.isManagedWorktree && wtInfo.repoRoot ? wtInfo.repoRoot : targetCwd;
    await bridge.stopWorkersInDir(stopRoot);
    return removeGitWorktree(targetCwd);
  });

  // --- 14. Pi 原生 Prompt 模板库（prompts/*.md）与外部工具一键接力 ---
  ipcMain.handle('pi:list-prompt-templates', async () => {
    return listPromptTemplates();
  });

  ipcMain.handle(
    'pi:save-prompt-template',
    async (_e, name: string, content: string, previousFileName?: string) => {
      const res = savePromptTemplate(name, content, previousFileName);
      if (res.success) {
        await hotReloadBridgeIfIdle();
      }
      return res;
    }
  );

  ipcMain.handle('pi:delete-prompt-template', async (_e, fileName: string) => {
    const res = await deletePromptTemplate(fileName);
    if (res.success) {
      await hotReloadBridgeIfIdle();
    }
    return res;
  });

  ipcMain.handle(
    'pi:open-external-tool',
    async (_e, targetPath: string, tool: 'vscode' | 'terminal' | 'explorer') => {
      const resolved = targetPath || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return openInExternalTool(resolved, tool);
    }
  );

  // --- 15. 联网搜索服务商与可选 API Key 配置（供原生 web-tools.ts 扩展即时读取） ---
  ipcMain.handle('pi:get-web-search-config', async () => {
    return getWebSearchConfigStatus();
  });

  ipcMain.handle(
    'pi:save-web-search-config',
    async (
      _e,
      opts: { provider: 'free' | 'bocha' | 'tavily' | 'brave'; apiKey?: string; clearKey?: boolean }
    ) => {
      return saveWebSearchConfig(opts);
    }
  );

  // --- 16. Pi 原生增强能力（Codemode 沙箱编排 / 自适应自动压缩 / 敏感路径防误写） ---
  ipcMain.handle('pi:get-codemode-status', async () => {
    return getCodemodeStatus();
  });

  ipcMain.handle('pi:set-codemode-enabled', async (_e, enabled: boolean) => {
    const res = setCodemodeEnabled(Boolean(enabled));
    if (res.success) {
      await hotReloadBridgeIfIdle();
    }
    return res;
  });

  ipcMain.handle('pi:get-autocompact-config', async () => {
    return getAutocompactConfig();
  });

  ipcMain.handle(
    'pi:save-autocompact-config',
    async (_e, cfg: { mode: 'auto' | 'percent' | 'tokens' | 'off'; value?: number }) => {
      return saveAutocompactConfig(cfg);
    }
  );

  ipcMain.handle('pi:get-protected-paths', async () => {
    return getProtectedPathsConfig();
  });

  ipcMain.handle(
    'pi:save-protected-paths',
    async (_e, patch: { enabled?: boolean; paths?: string[] }) => {
      return saveProtectedPathsConfig(patch);
    }
  );

  // --- 17. 会话偏好（新会话默认模型/思考强度/安全权限/步骤展示/默认工具与能力栏状态） ---
  ipcMain.handle('pi:get-session-preferences', async () => {
    return getSessionPreferences();
  });

  ipcMain.handle(
    'pi:save-session-preferences',
    async (_e, patch: Partial<SessionPreferences>) => {
      const res = saveSessionPreferences(patch || {});
      if (res.success && (res.nativeSettingsChanged || patch?.defaultSafetyMode !== undefined)) {
        // 仅当当前处于空闲且尚未发出首条消息的全新空白会话时自动无感热重载，绝不打断或破坏已有历史会话的 Prompt 缓存
        const state = await bridge
          .sendCommand<{ isStreaming?: boolean; messageCount?: number }>({ type: 'get_state' }, 1500)
          .catch(() => null);
        if (state && !state.isStreaming && (state.messageCount ?? 0) === 0 && !bridge.hasAnyRunningWorker()) {
          await hotReloadBridgeIfIdle();
        }
      }
      return res;
    }
  );

  // --- 18. 按会话隔离的「能力」装载与延迟生效提交 ---
  ipcMain.handle('pi:get-active-loadout', async () => {
    return {
      activeLoadout: bridge.getActiveLoadout(),
      defaultLoadout: buildDefaultSessionLoadout(),
    };
  });

  ipcMain.handle(
    'pi:apply-session-loadout',
    async (
      _e,
      loadout: SessionLoadout,
      opts?: { cwd?: string; sessionPath?: string; sessionId?: string; title?: string }
    ) => {
      return bridge.applyActiveLoadout(loadout, opts);
    }
  );

  // --- 19. 全量 Skill 技能库管理（跨 Agent 共享库 + Pi 内置 + pi-plugins + 工作区 + 自定义目录） ---
  ipcMain.handle('pi:list-skills-library', async (_e, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return listSkillsLibrary(targetCwd, getCustomSkillSources(), getStarredSkills());
  });

  ipcMain.handle('pi:read-skill-detail', async (_e, filePath: string, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return readSkillDetail(filePath, targetCwd, getCustomSkillSources());
  });

  ipcMain.handle(
    'pi:save-skill-detail',
    async (_e, filePath: string, content: string, cwd?: string) => {
      const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return saveSkillDetail(filePath, content, targetCwd, getCustomSkillSources());
    }
  );

  ipcMain.handle(
    'pi:create-blank-skill',
    async (_e, name: string, description: string, targetRootDir?: string, cwd?: string) => {
      const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
      return createBlankSkill(name, description, targetRootDir, targetCwd, getCustomSkillSources());
    }
  );

  ipcMain.handle('pi:import-skill-from-git', async (_e, repoUrl: string, targetRootDir?: string) => {
    return importSkillFromGit(repoUrl, targetRootDir);
  });

  ipcMain.handle('pi:pick-skill-source-folder', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择外部技能目录（将纳管其中所有 SKILL.md，不拷贝文件）',
      defaultPath: fs.existsSync('D:\\aiwork') ? 'D:\\aiwork' : undefined,
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const picked = result.filePaths[0];
    const sources = addCustomSkillSource(picked);
    return { picked, customSources: sources };
  });

  ipcMain.handle('pi:remove-skill-source-folder', async (_e, dirPath: string) => {
    return removeCustomSkillSource(dirPath);
  });

  ipcMain.handle('pi:toggle-star-skill', async (_e, skillDirPath: string) => {
    return toggleStarredSkill(skillDirPath);
  });

  ipcMain.handle('pi:delete-skill-folder', async (_e, dirPath: string, cwd?: string) => {
    const targetCwd = cwd || bridge.getRuntimeInfo().cwd || resolveStartupWorkspaceDir();
    return deleteSkillFolder(dirPath, targetCwd, getCustomSkillSources());
  });

  // --- 20. Antigravity 可插拔可视化管理桥接（未安装插件时零残留、零报错） ---
  ipcMain.handle('pi:antigravity-detect', () => {
    return detectAntigravityPlugin();
  });

  ipcMain.handle('pi:antigravity-get-state', async () => {
    return getAntigravityState();
  });

  ipcMain.handle('pi:antigravity-set-enabled', async (_e, enabled: boolean) => {
    const res = await setAntigravityEnabled(Boolean(enabled));
    if (res.ok) {
      const reloaded = await hotReloadBridgeIfIdle();
      return { ...res, reloaded, deferredUntilIdle: !reloaded };
    }
    return res;
  });

  ipcMain.handle('pi:antigravity-update-config', async (_e, patch: AntigravityConfigPatch) => {
    return updateAntigravityConfig(patch || {});
  });

  ipcMain.handle(
    'pi:antigravity-add-account',
    async (_e, opts: { alias: string; proxyUrl?: string }) => {
      return addAntigravityAccount(opts);
    }
  );

  ipcMain.handle(
    'pi:antigravity-update-account',
    async (_e, opts: AntigravityAccountPatch) => {
      return updateAntigravityAccount(opts);
    }
  );

  ipcMain.handle('pi:antigravity-remove-account', async (_e, id: string) => {
    return removeAntigravityAccount(id);
  });

  ipcMain.handle(
    'pi:antigravity-set-preferred',
    async (_e, family: AgyModelFamily, accountId: string | null) => {
      return setAntigravityPreferred(family, accountId);
    }
  );

  ipcMain.handle('pi:antigravity-clear-cooldown', async (_e, accountId?: string) => {
    return clearAntigravityCooldown(accountId);
  });

  ipcMain.handle('pi:antigravity-refresh-quota', async (_e, accountId?: string) => {
    return refreshAntigravityQuota(accountId);
  });

  ipcMain.handle('pi:antigravity-refresh-models', async () => {
    return refreshAntigravityModels();
  });

  ipcMain.handle('pi:antigravity-start-login', async (_e, accountId: string) => {
    return startAntigravityLogin(accountId, (ev: AntigravityLoginEvent) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('pi:antigravity-login-event', ev);
    });
  });

  ipcMain.handle(
    'pi:antigravity-submit-login-code',
    async (_e, accountId: string, rawCode: string) => {
      return submitAntigravityLoginCode(accountId, rawCode);
    }
  );

  ipcMain.handle('pi:antigravity-cancel-login', async (_e, accountId: string) => {
    return cancelAntigravityLogin(accountId);
  });
}

// ============================================================================
// Electron 应用生命周期管理
// ============================================================================
app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  ensureBundledExtensions();
  ensureDefaultCodemodeConfigured();
  // 先启动仅监听 127.0.0.1 的内置浏览器控制桥，并将端口与随机密钥写入当前进程环境供 Pi 扩展直连
  try {
    const { apiUrl, token } = await builtinBrowserBridge.start();
    process.env.PI_SHELL_BROWSER_API = apiUrl;
    process.env.PI_SHELL_BROWSER_TOKEN = token;
  } catch {
    // 忽略启动失败，不阻塞主窗口
  }
  registerIpcHandlers();
  // 在主进程底层直接监听 webview guest 创建，实现零 IPC 时序竞态的句柄自动绑定，并接管新弹窗避免逃逸
  app.on('web-contents-created', (_event, wc) => {
    if (wc.getType() === 'webview') {
      builtinBrowserBridge.registerWebContentsId(wc.id);
      wc.setWindowOpenHandler(({ url }) => {
        if (url && /^https?:\/\//i.test(url)) {
          void wc.loadURL(url);
        }
        return { action: 'deny' };
      });
    }
  });
  createMainWindow();

  // 弥补 RPC 模式不会自动联网拉取云端目录的短板：启动 2.5 秒后若 models-store.json 超过 4 小时未刷新，
  // 静默在后台运行一次 `pi update --models`（绝不阻塞冷启动或打断流式对话）
  setTimeout(() => {
    void (async () => {
      try {
        const storePath = path.join(resolvePiAgentDir(), 'models-store.json');
        const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
        const prevMtime = fs.existsSync(storePath) ? fs.statSync(storePath).mtimeMs : 0;
        if (prevMtime > 0 && Date.now() - prevMtime < FOUR_HOURS_MS) return;
        const res = await refreshPiModelCatalog();
        if (!res.success) return;
        const nextMtime = fs.existsSync(storePath) ? fs.statSync(storePath).mtimeMs : 0;
        if (nextMtime > prevMtime) {
          await hotReloadBridgeIfIdle();
        }
      } catch {
        // 离线或异常静默忽略
      }
    })();
  }, 2500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

let isQuitting = false;
app.on('before-quit', async (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  disposeAntigravityBridge();
  await bridge.stop();
  await builtinBrowserBridge.stop();
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
