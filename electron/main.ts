/**
 * ============================================================
 * 【模块说明】Electron 桌面应用主进程入口（electron/main.ts）
 * 【职责】
 *   1. 创建极简现代的原生桌面窗口（默认 1280×820）。
 *   2. 管理唯一原生 PiRpcBridge 实例，把 Pi 的实时事件转发给窗口前端。
 *   3. 处理系统原生交互：弹出文件夹选择器、扫描磁盘原生 .jsonl 会话、
 *      以及一键打开系统终端运行原生 `pi auth login` 登录模型账号。
 *   4. 应用退出前有序关闭 Pi 后台进程，确保不残留后台进程。
 * ============================================================
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { PiRpcBridge, resolvePiAgentDir } from './piRpcBridge';
import { scanNativeSessions } from './sessionScanner';

let mainWindow: BrowserWindow | null = null;
const bridge = new PiRpcBridge();

/** 决定启动时的默认工作目录（优先打开用户的 D:\aiwork 目录） */
function getDefaultWorkspaceDir(): string {
  const preferred = 'D:\\aiwork';
  if (fs.existsSync(preferred)) return preferred;
  return process.cwd();
}

/** 创建主桌面窗口 */
function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'Pi Shell · 纯原生桌面壳子',
    backgroundColor: '#FFFFFF',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // 界面渲染就绪后再显示，防止白屏闪烁
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // 开发模式优先加载 Vite 热更新服务，生产模式加载打包后的本地 dist/index.html
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5174';
  const distIndex = path.join(__dirname, '..', 'dist', 'index.html');

  if (!app.isPackaged && process.env.PI_SHELL_USE_DIST !== '1') {
    mainWindow.loadURL(devUrl).catch(() => {
      if (fs.existsSync(distIndex)) {
        mainWindow?.loadFile(distIndex);
      }
    });
  } else {
    mainWindow.loadFile(distIndex);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ============================================================================
// 将后台 PiRpcBridge 事件实时透传给渲染进程窗口
// ============================================================================
bridge.on('event', (record: Record<string, unknown>) => {
  // 如果扩展发起了原生 setTitle，同步更新桌面窗口标题
  if (
    record.type === 'extension_ui_request' &&
    record.method === 'setTitle' &&
    typeof record.title === 'string' &&
    mainWindow
  ) {
    mainWindow.setTitle(record.title);
  }
  mainWindow?.webContents.send('pi:event', record);
});

bridge.on('runtime', (info) => {
  mainWindow?.webContents.send('pi:runtime', info);
});

// ============================================================================
// 注册 IPC 接口供前端界面调用
// ============================================================================
function registerIpcHandlers(): void {
  ipcMain.handle('pi:start-bridge', async (_e, cwd?: string, sessionPath?: string) => {
    const dir = cwd || getDefaultWorkspaceDir();
    return bridge.start(dir, sessionPath);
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
    return scanNativeSessions(resolvePiAgentDir(), filterCwd);
  });

  ipcMain.handle('pi:pick-folder', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Pi 工作区文件夹',
      defaultPath: bridge.getRuntimeInfo().cwd || getDefaultWorkspaceDir(),
      properties: ['openDirectory'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // 一键在独立系统终端里执行 Pi 原生登录向导 `pi auth login`（完全走原生鉴权，不私存密钥）
  ipcMain.handle('pi:open-auth-terminal', async () => {
    const agentDir = resolvePiAgentDir();
    if (process.platform === 'win32') {
      spawn(
        'cmd.exe',
        [
          '/c',
          'start',
          'Pi 原生账号登录 (pi auth login)',
          'powershell.exe',
          '-NoExit',
          '-Command',
          `$env:PI_CODING_AGENT_DIR='${agentDir}'; Write-Host '正在启动 Pi 原生登录向导，登录完成后回到 Pi Shell 点击「刷新模型」即可使用...' -ForegroundColor Cyan; pi.cmd auth login`,
        ],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        }
      ).unref();
    }
  });
}

// ============================================================================
// Electron 应用生命周期管理
// ============================================================================
app.whenReady().then(() => {
  registerIpcHandlers();
  createMainWindow();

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
  await bridge.stop();
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
