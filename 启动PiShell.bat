@echo off
chcp 65001 >nul
REM ============================================================
REM 【文件说明】Pi Shell 纯原生桌面壳子 · 一键双击启动脚本
REM 【使用方式】直接双击本文件，即可启动 Electron 桌面窗口并连接本机 Pi
REM ============================================================

cd /d "%~dp0"
set "PI_CODING_AGENT_DIR=D:\aiwork\piwork\pi-agent"
set "electron_config_cache=D:\aiwork\dev-env\electron-cache"
set "PI_SHELL_USE_DIST=1"

echo 正在启动 Pi Shell 纯原生桌面客户端...
if not exist "dist\index.html" (
  echo 首次启动正在编译打包，请稍候几秒...
  call npm.cmd run build
)

start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
