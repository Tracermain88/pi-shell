/**
 * ============================================================
 * 【模块说明】Vite 渲染进程构建配置（Pi Shell 桌面端界面层）
 * 【职责】
 *   1. 使用 5174 端口（避开 SuAgent 的 5173 端口，两个项目可以同时开着不冲突！）。
 *   2. 打包使用相对路径 base: './'，确保 Electron 正式启动加载本地 dist/index.html 零路径问题。
 * ============================================================
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
});
