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
import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'child_process';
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

/** 挂起等待中的 RPC 请求承诺 */
interface PendingRequest {
  commandType: string;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * 解析本机生效的 Pi 数据目录（严格遵循官方环境变量 PI_CODING_AGENT_DIR）
 */
export function resolvePiAgentDir(): string {
  if (process.env.PI_CODING_AGENT_DIR && process.env.PI_CODING_AGENT_DIR.trim()) {
    return process.env.PI_CODING_AGENT_DIR.trim();
  }
  return path.join(os.homedir(), '.pi', 'agent');
}

/**
 * 查找本机最新版 @earendil-works/pi-coding-agent 的实际可执行入口
 * 优先直接用 node 运行 cli.js（Windows 下不经过 cmd.exe 中转，隐藏黑框、优雅退出更稳），
 * 若找不到则回退直接调用 PATH 中的 pi.cmd / pi。
 */
function resolvePiLaunchSpec(): { command: string; prefixArgs: string[] } {
  const candidates: string[] = [];

  // 1. 优先检查我们为保护 C 盘配置的 D:\aiwork\dev-env\npm-global
  candidates.push(
    path.join(
      'D:\\aiwork\\dev-env\\npm-global\\node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'dist',
      'bundle',
      'cli.js'
    )
  );

  // 2. 通过 npm root -g 动态探查全局 node_modules 目录
  try {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const globalRoot = execFileSync(npmBin, ['root', '-g'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
    if (globalRoot) {
      candidates.push(
        path.join(globalRoot, '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
      );
    }
  } catch {
    // 忽略探查失败，继续走回退
  }

  for (const cliJs of candidates) {
    if (fs.existsSync(cliJs)) {
      return { command: 'node', prefixArgs: [cliJs] };
    }
  }

  // 3. 兜底回退：直接调用 PATH 里的 pi 命令
  return {
    command: process.platform === 'win32' ? 'pi.cmd' : 'pi',
    prefixArgs: [],
  };
}

/** 读取本机安装的 Pi 版本号（用于底栏展示） */
function detectPiVersion(spec: { command: string; prefixArgs: string[] }): string {
  try {
    const out = execFileSync(spec.command, [...spec.prefixArgs, '--version'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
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

  private runtime: BridgeRuntimeInfo = {
    connected: false,
    cwd: process.cwd(),
    agentDir: resolvePiAgentDir(),
    piVersion: '检测中...',
  };

  /** 获取当前运行信息快照 */
  public getRuntimeInfo(): BridgeRuntimeInfo {
    return { ...this.runtime };
  }

  /**
   * 启动（或切换目录后重启）原生 `pi --mode rpc` 子进程
   * @param cwd         工作目录（Pi 读写文件和执行 bash 的根目录）
   * @param sessionPath 可选：启动时直接打开某个已有的原生 .jsonl 会话文件
   */
  public async start(cwd?: string, sessionPath?: string): Promise<BridgeRuntimeInfo> {
    await this.stop();

    const targetCwd = cwd && fs.existsSync(cwd) ? cwd : this.runtime.cwd;
    const agentDir = resolvePiAgentDir();
    const spec = resolvePiLaunchSpec();
    const piVersion = detectPiVersion(spec);

    // 确保数据目录存在
    fs.mkdirSync(agentDir, { recursive: true });

    const args = [...spec.prefixArgs, '--mode', 'rpc'];
    if (sessionPath && fs.existsSync(sessionPath)) {
      args.push('--session', sessionPath);
    }

    this.stdoutBuffer = '';
    this.stdoutDecoder = new StringDecoder('utf8');

    const child = spawn(spec.command, args, {
      cwd: targetCwd,
      env: {
        ...process.env,
        PI_CODING_AGENT_DIR: agentDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: spec.command.endsWith('.cmd'),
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
      const text = chunk.toString('utf8').trim();
      if (!text) return;
      this.runtime.lastError = text;
      this.emit('runtime', this.getRuntimeInfo());
    });

    child.on('error', (err) => {
      this.runtime.connected = false;
      this.runtime.lastError = `启动 Pi 进程失败：${err.message}`;
      this.rejectAllPending(new Error(this.runtime.lastError));
      this.emit('runtime', this.getRuntimeInfo());
    });

    child.on('exit', (code, signal) => {
      if (this.child === child) {
        this.child = null;
      }
      this.runtime.connected = false;
      if (code !== 0 && code !== null) {
        this.runtime.lastError = `Pi 进程已退出（code=${code}, signal=${signal ?? 'none'}）`;
      }
      this.rejectAllPending(new Error('Pi 后台进程已断开'));
      this.emit('runtime', this.getRuntimeInfo());
    });

    // 主动探测一次 get_state，确认管道真正连通
    try {
      await this.sendCommand({ type: 'get_state' });
    } catch (err) {
      this.runtime.lastError = err instanceof Error ? err.message : String(err);
      this.emit('runtime', this.getRuntimeInfo());
    }

    return this.getRuntimeInfo();
  }

  /**
   * 优雅停止当前 Pi 子进程：先关 stdin 触发有序退出，超时再强杀
   */
  public async stop(): Promise<void> {
    const existing = this.child;
    if (!existing) return;

    this.child = null;
    this.rejectAllPending(new Error('正在切换会话或重启 Pi 进程'));

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      existing.once('exit', done);
      try {
        // 按官方协议：关闭 stdin 通知 Pi 优雅清理退出
        existing.stdin.end();
      } catch {
        // 忽略已关闭的管道错误
      }

      setTimeout(() => {
        if (!settled) {
          try {
            existing.kill();
          } catch {
            // 忽略
          }
          done();
        }
      }, 2500);
    });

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

    // 针对 compact / bash 这类耗时操作自动放宽超时时间到 120 秒
    const effectiveTimeout =
      timeoutMs ?? (command.type === 'compact' || command.type === 'bash' ? 120000 : 45000);

    const id = `req-${++this.reqSeq}`;
    const payload = { ...command, id };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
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
