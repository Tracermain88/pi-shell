# Pi Shell（纯原生 Pi 桌面壳子）· 项目协作规则

> 本文件放在 `.agents/rules/` 下，每次开新对话自动生效。

## 1. 绝对不侵入的 3 条原生铁律
- **零私有聊天数据库**：绝不自建聊天数据库，100% 直接读取和驱动 Pi 原生目录 `PI_CODING_AGENT_DIR`（`D:\aiwork\piwork\pi-agent`）下的 `sessions/` JSONL 树与原生配置。
- **零私有提示词魔改**：绝不向 Pi 的 System Prompt 注入任何私货，不自造多智能体编排或私有插件体系，全部能力原样透传 `pi --mode rpc`。
- **只做视觉增强与协议承接**：做好流式排版、4 工具折叠卡片与红绿 Diff、树状分支浏览与 Fork、Steer/FollowUp 运行中插话排队、原生 Extension UI 弹窗透传和极简状态底栏。

## 2. 面向新手的代码中文批注铁律
- 每个源码文件顶部必须用中文注释写明本文件是什么模块、负责什么、与谁配合；
- 每个协议类型、Electron IPC 桥接方法、RPC 管道分行逻辑、React 状态与关键 UI 模块，必须配清晰易懂的中文批注；
- 改动前用大白话对齐思路，完成后更新 `PROGRESS.md` 并做小步 `git commit`。

## 3. 磁盘空间保护规范
- 本项目与所有缓存统一归档在 `D:\aiwork\` 下（代码在 `D:\aiwork\piwork\pi-shell`，Pi 数据在 `D:\aiwork\piwork\pi-agent`，缓存与全局工具在 `D:\aiwork\dev-env\`），不往 C 盘乱塞垃圾。
