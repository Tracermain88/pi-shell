/**
 * ============================================================
 * 【模块说明】Electron 安全预加载桥（electron/preload.ts）
 * 【职责】
 *   通过 contextBridge 安全地把主进程的能力暴露给网页前端（window.piShell），
 *   避免把完整 Node.js 权限直接暴露给页面，兼顾桌面原生能力与安全性。
 * ============================================================
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('piShell', {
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
});
