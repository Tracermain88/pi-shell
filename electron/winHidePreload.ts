/**
 * ============================================================
 * 【模块说明】Windows 子进程防弹黑窗全局护栏（electron/winHidePreload.ts）
 * 【核心职责】
 *   1. 在 Windows 无控制台 GUI 宿主（Electron 主进程）及其拉起的 `node.exe`
 *      （`pi --mode rpc` / `pi update --models`）中，为所有未显式声明
 *      `windowsHide: false` 的 `child_process` 调用统一注入 `windowsHide: true`。
 *   2. 调用 `module.syncBuiltinESMExports()` 同步到 ESM 命名导入，
 *      一次性兜底 `@earendil-works/pi-coding-agent` 内部（git / rg / fd / bash /
 *      tools-manager / exec.js）以及任意第三方插件漏配 `windowsHide: true` 的调用，
 *      彻底杜绝桌面偶发闪黑框。
 * ============================================================
 */
import childProcess from 'child_process';
import Module from 'module';
import util from 'util';

const GUARD_KEY = '__PI_SHELL_WINHIDE_PATCHED__';

function isPlainOptions(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function withWinHide(options: unknown): Record<string, unknown> {
  if (!isPlainOptions(options)) {
    return { windowsHide: true };
  }
  if (options.windowsHide === false) {
    return options;
  }
  if (options.windowsHide === true) {
    return options;
  }
  return { ...options, windowsHide: true };
}

function patchSpawnLike<T extends (...args: any[]) => any>(original: T): T {
  return function patchedSpawn(this: unknown, command: unknown, ...rest: unknown[]) {
    if (rest.length === 0) {
      return original.call(this, command, { windowsHide: true });
    }
    if (Array.isArray(rest[0])) {
      const args = rest[0];
      const opts = withWinHide(rest[1]);
      return original.call(this, command, args, opts, ...rest.slice(2));
    }
    const opts = withWinHide(rest[0]);
    return original.call(this, command, opts, ...rest.slice(1));
  } as T;
}

function patchExecFileLike<T extends (...args: any[]) => any>(original: T): T {
  return function patchedExecFile(this: unknown, file: unknown, ...rest: unknown[]) {
    let args: unknown[] | undefined;
    let options: unknown;
    let callback: unknown;
    let idx = 0;

    if (Array.isArray(rest[idx])) {
      args = rest[idx] as unknown[];
      idx += 1;
    }
    if (typeof rest[idx] === 'function') {
      callback = rest[idx];
    } else if (rest[idx] !== undefined) {
      options = rest[idx];
      if (typeof rest[idx + 1] === 'function') {
        callback = rest[idx + 1];
      }
    }

    const patchedOpts = withWinHide(options);
    if (args !== undefined) {
      return callback !== undefined
        ? original.call(this, file, args, patchedOpts, callback)
        : original.call(this, file, args, patchedOpts);
    }
    return callback !== undefined
      ? original.call(this, file, patchedOpts, callback)
      : original.call(this, file, patchedOpts);
  } as T;
}

function patchExecLike<T extends (...args: any[]) => any>(original: T): T {
  return function patchedExec(this: unknown, command: unknown, ...rest: unknown[]) {
    if (rest.length === 0) {
      return original.call(this, command, { windowsHide: true });
    }
    if (typeof rest[0] === 'function') {
      return original.call(this, command, { windowsHide: true }, rest[0]);
    }
    const patchedOpts = withWinHide(rest[0]);
    return rest[1] !== undefined
      ? original.call(this, command, patchedOpts, rest[1])
      : original.call(this, command, patchedOpts);
  } as T;
}

function preservePromisifyCustom<T extends (...args: any[]) => any>(
  original: T,
  wrapped: T,
  wrapCustom: (fn: (...args: any[]) => any) => (...args: any[]) => any,
): T {
  const customSymbol = util.promisify.custom;
  const origCustom = (original as unknown as Record<symbol, unknown>)[customSymbol];
  if (typeof origCustom === 'function') {
    Object.defineProperty(wrapped, customSymbol, {
      value: wrapCustom(origCustom as (...args: any[]) => any),
      configurable: true,
      writable: true,
    });
  }
  return wrapped;
}

export function installWindowsHideGuard(): void {
  if (process.platform !== 'win32') return;
  const g = globalThis as Record<string, unknown>;
  if (g[GUARD_KEY]) return;
  g[GUARD_KEY] = true;

  const cp = childProcess as unknown as Record<string, (...args: any[]) => any>;
  if (typeof cp.spawn === 'function') cp.spawn = patchSpawnLike(cp.spawn);
  if (typeof cp.spawnSync === 'function') cp.spawnSync = patchSpawnLike(cp.spawnSync);
  if (typeof cp.execFile === 'function') {
    cp.execFile = preservePromisifyCustom(
      cp.execFile,
      patchExecFileLike(cp.execFile),
      patchExecFileLike,
    );
  }
  if (typeof cp.execFileSync === 'function') cp.execFileSync = patchSpawnLike(cp.execFileSync);
  if (typeof cp.exec === 'function') {
    cp.exec = preservePromisifyCustom(cp.exec, patchExecLike(cp.exec), patchExecLike);
  }
  if (typeof cp.execSync === 'function') cp.execSync = patchExecLike(cp.execSync);

  try {
    const syncFn = (Module as unknown as { syncBuiltinESMExports?: () => void })
      .syncBuiltinESMExports;
    syncFn?.();
  } catch {
    // 忽略旧运行环境不支持同步 ESM 导出的情况
  }
}

installWindowsHideGuard();
