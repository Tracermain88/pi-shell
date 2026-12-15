/**
 * ============================================================
 * 【模块说明】Pi 原生 RPC 进程桥（electron/piRpcBridge.ts）
 * 【核心职责】
 *   1. 在后台拉起本机安装的最新版 Pi（`pi --mode rpc`），并透传工作目录（cwd）
 *      与原生数据目录（PI_CODING_AGENT_DIR）。
 *   2. 严格遵守 Pi 官方 docs/rpc.md 规范：
 *      - 使用纯 UTF-8 流 + 按 LF (`\n`) 严格切分 JSONL（绝不用 Node readline，
 *        避免 JSON 字符串里的 U+2028/U+2029 换行符导致解析炸裂）。
 *      - 每条请求附带唯一 id，异步精准关联 stdout 返回的 response。
 *      - 流式事件（message_update / tool_execution_* / extension_ui_request 等）
 *        原样转发给前端渲染层，绝不魔改或截胡。
 *   3. 优雅退出：关闭 stdin 通知 Pi 自行清理并退出，防止留下僵尸进程。
 * 【配合模块】
 *   由 electron/main.ts 实例化并通过 IPC 暴露给 React 前端界面。
 * ============================================================
 */
import {
  spawn,
  spawnSync,
  execFileSync,
  type ChildProcessWithoutNullStreams,
} from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { StringDecoder } from 'string_decoder';

/** 桥接运行态信息（与 src/types/pi.ts 的 BridgeRuntimeInfo 保持一致） */
export interface BridgeRuntimeInfo {
  connected: boolean;
  cwd: string;
  agentDir: string;
  piVersion: string;
  lastError?: string;
}

/** 启动单个 Pi RPC Worker 时可透传的纯原生 CLI 参数与环境变量（用于会话级隔离能力装载） */
export interface PiRpcStartOptions {
  extraCliArgs?: string[];
  extraEnv?: Record<string, string>;
}

/** 挂起等待中的 RPC 请求承诺 */
interface PendingRequest {
  commandType: string;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * 解析供外部 `node.exe` 通过 `--require` 加载的 Windows 防弹黑窗预加载脚本路径：
 * - 非 asar 环境直接使用编译产物 `dist-electron/winHidePreload.js`；
 * - 打包进 `app.asar` 时将其物化到 `<agentDir>/.pi-shell-winhide.cjs`，确保原生 `node.exe` 可无障碍加载。
 */
export function resolveWinHidePreloadPath(agentDir: string = resolvePiAgentDir()): string | null {
  if (process.platform !== 'win32') return null;
  const compiledPath = path.join(__dirname, 'winHidePreload.js');
  if (!fs.existsSync(compiledPath)) return null;
  if (!compiledPath.toLowerCase().includes('.asar')) {
    return compiledPath;
  }
  try {
    fs.mkdirSync(agentDir, { recursive: true });
    const targetPath = path.join(agentDir, '.pi-shell-winhide.cjs');
    const source = fs.readFileSync(compiledPath, 'utf8');
    let existing = '';
    try {
      existing = fs.readFileSync(targetPath, 'utf8');
    } catch {
      existing = '';
    }
    if (existing !== source) {
      fs.writeFileSync(targetPath, source, 'utf8');
    }
    return targetPath;
  } catch {
    return null;
  }
}

/** 若运行目标为 node.exe，则在脚本参数前注入 `--require <winHidePreload>` 护栏 */
export function prependNodeWinHideArgs(
  command: string,
  args: string[],
  agentDir: string = resolvePiAgentDir(),
): string[] {
  if (process.platform !== 'win32') return args;
  const base = path.basename(command || '').toLowerCase();
  if (base !== 'node.exe' && base !== 'node') return args;
  const preloadPath = resolveWinHidePreloadPath(agentDir);
  if (!preloadPath) return args;
  return ['--require', preloadPath, ...args];
}

/**
 * 解析本机生效的 Pi 数据目录（严格遵循官方环境变量 PI_CODING_AGENT_DIR）
 * 若父进程尚未刷新用户环境变量，优先回退到已存在的 D:\aiwork\piwork\pi-agent 以保护 C 盘
 */
export function resolvePiAgentDir(): string {
  if (process.env.PI_CODING_AGENT_DIR && process.env.PI_CODING_AGENT_DIR.trim()) {
    return process.env.PI_CODING_AGENT_DIR.trim();
  }
  const preferredD = 'D:\\aiwork\\piwork\\pi-agent';
  if (fs.existsSync(preferredD)) {
    return preferredD;
  }
  return path.join(os.homedir(), '.pi', 'agent');
}

/**
 * 解析本机可用的 Node.js 可执行文件路径
 * 兼容 Electron 主进程（process.execPath 为 electron.exe）及未刷新 PATH 的终端环境
 */
export function resolveNodeExecutable(): string {
  if (process.platform !== 'win32') {
    return 'node';
  }
  const rawPath = process.env.Path || process.env.PATH || '';
  const searchDirs = [
    ...rawPath.split(';').map((d) => d.trim()).filter(Boolean),
    'C:\\Program Files\\nodejs',
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs'),
  ];
  for (const dir of searchDirs) {
    const candidate = path.join(dir, 'node.exe');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'node';
}

/**
 * 构造安全的 Windows cmd.exe /d /s /c 原生命令行（配合 shell:false + windowsVerbatimArguments:true），
 * 彻底消除 Node DEP0190 告警、空格路径断裂与 &/|/() 命令注入隐患。
 */
export function buildWinCmdVerbatimArgs(command: string, args: string[]): string[] {
  const quoteToken = (token: string) =>
    `"${String(token).replace(/"/g, '""').replace(/%/g, '%%')}"`;
  const inner = [command, ...args].map(quoteToken).join(' ');
  return ['/d', '/s', '/c', `"${inner}"`];
}

/**
 * 在 Windows 下终止指定 PID 及其整棵子孙进程树，并等待 taskkill 进程真正退出（上限 maxWaitMs），
 * 防止紧随其后的文件删除、Worktree 移除或 npm 全局覆盖遭遇 EBUSY / Permission denied。
 */
function killProcessTreeAsync(pid: number | undefined, maxWaitMs = 1500): Promise<void> {
  if (process.platform !== 'win32' || !pid || pid <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, maxWaitMs);
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        shell: false,
      });
      killer.once('close', finish);
      killer.once('error', finish);
    } catch {
      finish();
    }
  });
}

/**
 * 解析本机 npm 的直接调用规格（Windows 下优先通过 node 执行 npm-cli.js，避免 .cmd 的 EINVAL 与空格转义问题）
 */
export function resolveNpmLaunchSpec(): { command: string; prefixArgs: string[]; useShell: boolean } {
  const nodeBin = resolveNodeExecutable();
  if (process.platform === 'win32') {
    const candidateDirs: string[] = [];
    if (path.isAbsolute(nodeBin)) {
      candidateDirs.push(path.dirname(nodeBin));
    }
    const rawPath = process.env.Path || process.env.PATH || '';
    for (const d of rawPath.split(';').map((s) => s.trim()).filter(Boolean)) {
      if (fs.existsSync(path.join(d, 'npm.cmd')) || fs.existsSync(path.join(d, 'npm'))) {
        candidateDirs.push(d);
      }
    }
    for (const dir of candidateDirs) {
      const npmCliJs = path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (fs.existsSync(npmCliJs)) {
        return { command: nodeBin, prefixArgs: [npmCliJs], useShell: false };
      }
    }
  }
  return {
    command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
    prefixArgs: [],
    useShell: process.platform === 'win32',
  };
}

/**
 * 构造注入给子进程的纯净环境变量（确保 Node 与全局 Pi 目录在 PATH 中，且不向 C 盘写入缓存）
 */
export function buildPiChildEnv(agentDir?: string): NodeJS.ProcessEnv {
  const targetAgentDir = agentDir || resolvePiAgentDir();
  const env: NodeJS.ProcessEnv = { ...process.env, PI_CODING_AGENT_DIR: targetAgentDir };

  if (process.platform === 'win32') {
    const extraPaths = [
      'D:\\aiwork\\dev-env\\npm-global',
      'D:\\aiwork\\dev-env\\PortableGit\\bin',
      'C:\\Program Files\\nodejs',
    ].filter((p) => fs.existsSync(p));
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path';
    const currentEntries = (env[pathKey] || '').split(';').filter(Boolean);
    const lowerSet = new Set(currentEntries.map((p) => p.toLowerCase()));
    for (const extra of extraPaths) {
      if (!lowerSet.has(extra.toLowerCase())) {
        currentEntries.unshift(extra);
        lowerSet.add(extra.toLowerCase());
      }
    }
    // 清理可能大小写重复的 PATH 键，统一写回原键
    for (const k of Object.keys(env)) {
      if (k.toLowerCase() === 'path' && k !== pathKey) {
        delete env[k];
      }
    }
    env[pathKey] = currentEntries.join(';');

    if (!env.npm_config_cache && fs.existsSync('D:\\aiwork\\dev-env\\npm-cache')) {
      env.npm_config_cache = 'D:\\aiwork\\dev-env\\npm-cache';
    }
  }

  return env;
}

/**
 * 查找本机最新版 @earendil-works/pi-coding-agent 的实际可执行入口
 * 优先直接用 node 运行 cli.js（Windows 下不经过 cmd.exe 中转，隐藏黑框、优雅退出更稳），
 * 若找不到则回退直接调用 PATH 中的 pi.cmd / pi。
 */
let cachedLaunchSpec: {
  command: string;
  prefixArgs: string[];
  binaryPath: string;
  foundLocalBundle: boolean;
} | null = null;

/** 主动清空启动路径缓存（用于 Pi 内核一键更新后重新探查最新入口） */
export function invalidatePiLaunchSpecCache(): void {
  cachedLaunchSpec = null;
}

export function resolvePiLaunchSpec(): {
  command: string;
  prefixArgs: string[];
  binaryPath: string;
  foundLocalBundle: boolean;
} {
  if (cachedLaunchSpec && fs.existsSync(cachedLaunchSpec.prefixArgs[0] || cachedLaunchSpec.command)) {
    return cachedLaunchSpec;
  }
  const nodeBin = resolveNodeExecutable();
  const candidateRoots: string[] = ['D:\\aiwork\\dev-env\\npm-global\\node_modules'];
  const addCandidateRoot = (rootDir?: string) => {
    if (!rootDir) return;
    const trimmed = rootDir.trim();
    if (trimmed && !candidateRoots.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      candidateRoots.push(trimmed);
    }
  };

  if (process.platform === 'win32') {
    if (process.env.APPDATA) {
      addCandidateRoot(path.join(process.env.APPDATA, 'npm', 'node_modules'));
    }
    const rawPath = process.env.Path || process.env.PATH || '';
    for (const d of rawPath.split(';').map((s) => s.trim()).filter(Boolean)) {
      if (fs.existsSync(path.join(d, 'pi.cmd')) || fs.existsSync(path.join(d, 'pi'))) {
        addCandidateRoot(path.join(d, 'node_modules'));
        addCandidateRoot(path.resolve(d, '..', 'node_modules'));
      }
    }
  }

  // 通过 npm root -g 动态探查全局 node_modules 目录
  try {
    const npmSpec = resolveNpmLaunchSpec();
    let globalRoot = '';
    if (npmSpec.useShell) {
      const sr = spawnSync(
        process.env.ComSpec || 'cmd.exe',
        buildWinCmdVerbatimArgs(npmSpec.command, [...npmSpec.prefixArgs, 'root', '-g']),
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000,
          shell: false,
          windowsVerbatimArguments: true,
          env: buildPiChildEnv(),
        }
      );
      if (sr.status === 0 && typeof sr.stdout === 'string') {
        globalRoot = sr.stdout.trim();
      }
    } else {
      globalRoot = execFileSync(npmSpec.command, [...npmSpec.prefixArgs, 'root', '-g'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        shell: false,
        env: buildPiChildEnv(),
      }).trim();
    }
    addCandidateRoot(globalRoot);
  } catch {
    // 忽略探查失败，继续走回退
  }

  for (const rootDir of candidateRoots) {
    const cliJs = path.join(rootDir, '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js');
    if (fs.existsSync(cliJs)) {
      // 优先展示同级 prefix 下的 pi.cmd / bin/pi 路径供界面友好查看
      const prefixDir = path.dirname(rootDir);
      const winWrapper = path.join(prefixDir, 'pi.cmd');
      const posixWrapper = path.join(prefixDir, 'bin', 'pi');
      const displayBin =
        process.platform === 'win32' && fs.existsSync(winWrapper)
          ? winWrapper
          : fs.existsSync(posixWrapper)
            ? posixWrapper
            : cliJs;
      cachedLaunchSpec = {
        command: nodeBin,
        prefixArgs: [cliJs],
        binaryPath: displayBin,
        foundLocalBundle: true,
      };
      return cachedLaunchSpec;
    }
  }

  // Windows 下继续尝试从 PATH 中的 pi.exe 或 pi.cmd 内容反解真实 cli.js，彻底避免 shell:true
  if (process.platform === 'win32') {
    const rawPath = process.env.Path || process.env.PATH || '';
    for (const d of rawPath.split(';').map((s) => s.trim()).filter(Boolean)) {
      const piExe = path.join(d, 'pi.exe');
      if (fs.existsSync(piExe)) {
        cachedLaunchSpec = {
          command: piExe,
          prefixArgs: [],
          binaryPath: piExe,
          foundLocalBundle: true,
        };
        return cachedLaunchSpec;
      }
      const piCmd = path.join(d, 'pi.cmd');
      if (fs.existsSync(piCmd)) {
        try {
          const cmdText = fs.readFileSync(piCmd, 'utf8');
          const m = /"%~?dp0\\?([^"\r\n]+?\.js)"/i.exec(cmdText);
          if (m?.[1]) {
            const resolvedJs = path.resolve(d, m[1]);
            if (fs.existsSync(resolvedJs)) {
              cachedLaunchSpec = {
                command: nodeBin,
                prefixArgs: [resolvedJs],
                binaryPath: piCmd,
                foundLocalBundle: true,
              };
              return cachedLaunchSpec;
            }
          }
        } catch {
          // 忽略单个包装脚本解析异常
        }
      }
    }
  }

  // 兜底回退：调用 PATH 里的 pi 命令（Windows 下将走 ComSpec 安全引号包裹，绝不用 shell:true 裸拼）
  const fallbackCmd = process.platform === 'win32' ? 'pi.cmd' : 'pi';
  return {
    command: fallbackCmd,
    prefixArgs: [],
    binaryPath: fallbackCmd,
    foundLocalBundle: false,
  };
}

/** 读取本机安装的 Pi 版本号（用于底栏与更新检测展示） */
export function detectPiVersion(spec?: { command: string; prefixArgs: string[] }): string {
  const target = spec || resolvePiLaunchSpec();
  try {
    const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(target.command);
    let out = '';
    if (isWinCmd) {
      const sr = spawnSync(
        process.env.ComSpec || 'cmd.exe',
        buildWinCmdVerbatimArgs(target.command, [...target.prefixArgs, '--version']),
        {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000,
          shell: false,
          windowsVerbatimArguments: true,
          env: buildPiChildEnv(),
        }
      );
      if (sr.status !== 0 || typeof sr.stdout !== 'string') {
        return '未检测到 Pi';
      }
      out = sr.stdout.trim();
    } else {
      out = execFileSync(target.command, [...target.prefixArgs, '--version'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        shell: false,
        env: buildPiChildEnv(),
      }).trim();
    }
    return out.split(/\r?\n/).pop()?.trim() || 'unknown';
  } catch {
    return '未检测到 Pi';
  }
}

export class PiRpcBridge extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, PendingRequest>();
  private reqSeq = 0;
  private stdoutBuffer = '';
  private stdoutDecoder = new StringDecoder('utf8');
  private lastSessionPath?: string;

  private runtime: BridgeRuntimeInfo = {
    connected: false,
    cwd: process.cwd(),
    agentDir: resolvePiAgentDir(),
    piVersion: '检测中...',
  };

  /** 获取最近一次关联的会话文件路径（供一键更新 Pi 后无感热重启恢复） */
  public getLastSessionPath(): string | undefined {
    return this.lastSessionPath;
  }

  /** 获取当前运行信息快照 */
  public getRuntimeInfo(): BridgeRuntimeInfo {
    return { ...this.runtime };
  }

  /**
   * 启动（或切换目录后重启）原生 `pi --mode rpc` 子进程
   * @param cwd         工作目录（Pi 读写文件和执行 bash 的根目录）
   * @param sessionPath 可选：启动时直接打开某个已有的原生 .jsonl 会话文件
   */
  public async start(
    cwd?: string,
    sessionPath?: string,
    startOptions?: PiRpcStartOptions
  ): Promise<BridgeRuntimeInfo> {
    await this.stop();

    const targetCwd = cwd && fs.existsSync(cwd) ? cwd : this.runtime.cwd;
    const agentDir = resolvePiAgentDir();
    const spec = resolvePiLaunchSpec();
    const piVersion = detectPiVersion(spec);

    // 确保数据目录存在
    fs.mkdirSync(agentDir, { recursive: true });

    const args = [...spec.prefixArgs, '--mode', 'rpc'];
    if (sessionPath && fs.existsSync(sessionPath)) {
      this.lastSessionPath = sessionPath;
      args.push('--session', sessionPath);
    } else if (cwd) {
      this.lastSessionPath = undefined;
    }
    if (Array.isArray(startOptions?.extraCliArgs) && startOptions.extraCliArgs.length > 0) {
      args.push(...startOptions.extraCliArgs);
    }

    this.stdoutBuffer = '';
    this.stdoutDecoder = new StringDecoder('utf8');

    const childEnv: NodeJS.ProcessEnv = {
      ...buildPiChildEnv(agentDir),
      ...(startOptions?.extraEnv || {}),
    };

    const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(spec.command);
    const launchArgs = isWinCmd ? args : prependNodeWinHideArgs(spec.command, args, agentDir);
    const child = isWinCmd
      ? spawn(process.env.ComSpec || 'cmd.exe', buildWinCmdVerbatimArgs(spec.command, args), {
          cwd: targetCwd,
          env: childEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false,
          windowsVerbatimArguments: true,
        })
      : spawn(spec.command, launchArgs, {
          cwd: targetCwd,
          env: childEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell: false,
        });

    this.child = child;
    this.runtime = {
      connected: true,
      cwd: targetCwd,
      agentDir,
      piVersion,
      lastError: undefined,
    };
    this.emit('runtime', this.getRuntimeInfo());

    // 【核心】严格按 LF (`\n`) 切分 JSONL，完全遵守官方 docs/rpc.md 要求
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child !== child) return;
      this.stdoutBuffer += this.stdoutDecoder.write(chunk);
      let nlIdx = this.stdoutBuffer.indexOf('\n');
      while (nlIdx !== -1) {
        let rawLine = this.stdoutBuffer.slice(0, nlIdx);
        this.stdoutBuffer = this.stdoutBuffer.slice(nlIdx + 1);
        // 去掉可能存在的 Windows CRLF 末尾 \r
        if (rawLine.endsWith('\r')) {
          rawLine = rawLine.slice(0, -1);
        }
        if (rawLine.length > 0) {
          this.handleProtocolLine(rawLine);
        }
        nlIdx = this.stdoutBuffer.indexOf('\n');
      }
    });

    // stderr 仅作诊断提示，绝不按协议 JSON 解析
    child.stderr.on('data', (chunk: Buffer) => {
      if (this.child !== child) return;
      const text = chunk.toString('utf8').trim();
      if (!text) return;
      this.runtime.lastError = text;
      this.emit('runtime', this.getRuntimeInfo());
    });

    child.on('error', (err) => {
      if (this.child !== child) return;
      this.runtime.connected = false;
      this.runtime.lastError = `启动 Pi 进程失败：${err.message}`;
      this.rejectAllPending(new Error(this.runtime.lastError));
      this.emit('runtime', this.getRuntimeInfo());
    });

    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.runtime.connected = false;
      if (code !== 0 && code !== null) {
        this.runtime.lastError = `Pi 进程已退出（code=${code}, signal=${signal ?? 'none'}）`;
      }
      this.rejectAllPending(new Error('Pi 后台进程已断开'));
      this.emit('runtime', this.getRuntimeInfo());
    });

    // 主动探测一次 get_state，确认管道真正连通；若失败必须校验当前句柄并销毁失效子进程防僵尸泄漏
    try {
      await this.sendCommand({ type: 'get_state' });
    } catch (err) {
      if (this.child === child) {
        this.child = null;
        this.runtime.connected = false;
        this.runtime.lastError = err instanceof Error ? err.message : String(err);
        this.rejectAllPending(new Error(this.runtime.lastError));
        this.emit('runtime', this.getRuntimeInfo());
      }
      try {
        child.stdin.end();
      } catch {
        // 忽略
      }
      if (process.platform === 'win32' && child.pid) {
        await killProcessTreeAsync(child.pid, 1500);
      } else {
        try {
          child.kill();
        } catch {
          // 忽略
        }
      }
    }

    return this.getRuntimeInfo();
  }

  /**
   * 优雅停止当前 Pi 子进程：先关 stdin 触发有序退出，超时或残留孙进程再经 taskkill /T 同步等待清理完毕
   */
  public async stop(): Promise<void> {
    const existing = this.child;
    if (!existing) return;

    const pid = existing.pid;
    this.child = null;
    this.rejectAllPending(new Error('正在切换会话或重启 Pi 进程'));

    let exitedGracefully = false;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (graceful: boolean) => {
        if (settled) return;
        settled = true;
        exitedGracefully = graceful;
        clearTimeout(timer);
        resolve();
      };

      existing.once('exit', () => done(true));
      try {
        // 按官方协议：关闭 stdin 通知 Pi 优雅清理退出
        existing.stdin.end();
      } catch {
        // 忽略已关闭的管道错误
      }

      const timer = setTimeout(() => {
        done(false);
      }, 2500);
    });

    if (process.platform === 'win32' && pid) {
      // 无论优雅退出还是超时，均对原 PID 进程树执行一次带 close 等待（上限 1.5s）的 taskkill /T，彻底清扫可能残留占锁的孙进程
      await killProcessTreeAsync(pid, 1500);
    } else if (!exitedGracefully) {
      try {
        existing.kill();
      } catch {
        // 忽略
      }
    }

    this.runtime.connected = false;
    this.emit('runtime', this.getRuntimeInfo());
  }

  /**
   * 发送任意一条 Pi 原生 RPC 命令，并通过唯一 id 等待对应响应
   */
  public sendCommand<T = unknown>(command: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (!this.child || !this.child.stdin.writable) {
      return Promise.reject(new Error('Pi 进程未连接，请点击重连或检查本机 pi 安装状态'));
    }

    const isSlashPrompt =
      command.type === 'prompt' &&
      typeof command.message === 'string' &&
      command.message.trim().startsWith('/');
    // 针对交互式扩展斜杠命令（如 /handoff 需收集目标、生成摘要并打开编辑器审阅）放宽至 600 秒；compact / bash 放宽至 120 秒
    const effectiveTimeout =
      timeoutMs ??
      (isSlashPrompt
        ? 600_000
        : command.type === 'compact' || command.type === 'bash'
          ? 120_000
          : 45_000);

    const id = `req-${++this.reqSeq}`;
    const payload = { ...command, id };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (command.type === 'bash' && this.child && this.child.stdin.writable) {
          try {
            this.child.stdin.write(
              JSON.stringify({ type: 'abort_bash', id: `abort-${id}` }) + '\n',
              'utf8'
            );
          } catch {
            // 忽略中止写入失败
          }
        }
        reject(new Error(`RPC 指令 ${String(command.type)} 响应超时`));
      }, effectiveTimeout);

      this.pending.set(id, {
        commandType: String(command.type || ''),
        resolve: resolve as (data: unknown) => void,
        reject,
        timer,
      });

      try {
        this.child!.stdin.write(JSON.stringify(payload) + '\n', 'utf8');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * 回复 Pi 发来的阻塞型扩展交互弹窗（select / confirm / input / editor）
   * 注意：按官方规范，extension_ui_response 不会触发普通 command response
   */
  public sendExtensionUiResponse(payload: {
    id: string;
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
  }): void {
    if (!this.child || !this.child.stdin.writable) return;
    const record = {
      type: 'extension_ui_response',
      ...payload,
    };
    this.child.stdin.write(JSON.stringify(record) + '\n', 'utf8');
  }

  /** 解析单行 stdout JSON 记录并分发 */
  private handleProtocolLine(line: string): void {
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    // 1. 若是对应某次命令的 response，按 id 唤醒挂起的 Promise
    if (record.type === 'response') {
      const id = typeof record.id === 'string' ? record.id : '';
      const entry = id ? this.pending.get(id) : undefined;
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
        if (record.success) {
          entry.resolve(record.data);
        } else {
          entry.reject(new Error(String(record.error || 'Pi 命令执行失败')));
        }
      }
      return;
    }

    // 2. 其余所有会话流式事件（message_update/tool_execution_*/extension_ui_request 等）原样广播
    this.emit('event', record);
  }

  private rejectAllPending(err: Error): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pending.clear();
  }
}
