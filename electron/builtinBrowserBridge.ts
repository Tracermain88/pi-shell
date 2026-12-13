/**
 * ============================================================
 * 【模块说明】Pi Shell 右侧内置浏览器本地控制桥（electron/builtinBrowserBridge.ts）
 * 【核心作用】
 *   打通 Pi 后台原生扩展（builtin-browser.ts）与 Pi Shell 客户端右侧 `<webview>` 内置浏览器：
 *   - 仅监听本机回环地址 `127.0.0.1:0`（系统随机端口，外网不可达）并使用单进程随机 32 字节 Bearer Token 鉴权；
 *   - 当模型调用 `builtin_browser_open / eval / screenshot / console` 时，直接自动展开并操控
 *     客户端右侧的内置浏览器面板（完全支持本地 HTML `file://` 与 `http(s)://`，绝不误弹外部 Chrome）；
 *   - 截图与 JS 执行均在 Electron 主进程通过 `webContents.fromId(wcId)` 原生直连，零跨上下文序列化损耗。
 * ============================================================
 */
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { pathToFileURL } from 'url';
import { BrowserWindow, webContents } from 'electron';

export interface BuiltinConsoleEntry {
  level: string;
  message: string;
  line: number;
  sourceId: string;
  timestamp: number;
}

interface PendingNavWaiter {
  resolve: (res: { ok: boolean; url: string; title: string; error?: string }) => void;
  timer: NodeJS.Timeout;
}

function toStandardFileUrl(absPath: string): string {
  return pathToFileURL(path.resolve(absPath)).href;
}

function normalizeTargetUrl(rawUrl?: string, rawFilePath?: string, cwd?: string): string {
  if (rawFilePath && rawFilePath.trim()) {
    let cleaned = rawFilePath.trim();
    if (/^file:\/\//i.test(cleaned)) {
      return cleaned;
    }
    const base = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    const abs = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(base, cleaned);
    return toStandardFileUrl(abs);
  }
  const u = (rawUrl || '').trim();
  if (!u) return '';
  if (/^(https?|file):\/\//i.test(u)) return u;
  // 若误将本地盘符路径传进 url 字段，也智能转为 file:///
  if (/^[a-zA-Z]:[\\/]/.test(u)) {
    return toStandardFileUrl(path.resolve(u));
  }
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(u)) {
    return `http://${u}`;
  }
  return `https://${u}`;
}

const CONSOLE_LEVEL_NAMES = ['verbose', 'info', 'warning', 'error'];

export class BuiltinBrowserBridge {
  private server: http.Server | null = null;
  private readonly token: string = crypto.randomBytes(32).toString('hex');
  private apiUrl = '';
  private browserWebContentsId: number | null = null;
  private hookedWebContentsId: number | null = null;
  private closedByUser = false;
  private consoleLogs: BuiltinConsoleEntry[] = [];
  private pendingNavs = new Map<string, PendingNavWaiter>();
  private getWindow: () => BrowserWindow | null;
  private getCwd: () => string;

  constructor(getWindow: () => BrowserWindow | null, getCwd: () => string) {
    this.getWindow = getWindow;
    this.getCwd = getCwd;
  }

  /** 启动回环控制桥并返回地址与一次性密钥 */
  async start(): Promise<{ apiUrl: string; token: string }> {
    if (this.server && this.apiUrl) {
      return { apiUrl: this.apiUrl, token: this.token };
    }

    await new Promise<void>((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handleHttpRequest(req, res);
      });
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.apiUrl = `http://127.0.0.1:${addr.port}`;
          this.server = srv;
          resolve();
        } else {
          reject(new Error('无法获取回环控制桥端口'));
        }
      });
    });

    return { apiUrl: this.apiUrl, token: this.token };
  }

  /** 关闭回环控制桥并释放全部等待定时器 */
  async stop(): Promise<void> {
    for (const waiter of this.pendingNavs.values()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ok: false, url: '', title: '', error: '客户端正在关闭' });
    }
    this.pendingNavs.clear();

    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server?.close(() => resolve());
      this.server = null;
    });
  }

  /** 渲染进程或主进程 web-contents-created 捕获到 <webview> 时注册其真实 webContentsId */
  registerWebContentsId(wcId: number): void {
    if (typeof wcId !== 'number' || wcId <= 0) return;
    this.browserWebContentsId = wcId;
    this.closedByUser = false;

    if (this.hookedWebContentsId === wcId) return;
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) return;

    this.hookedWebContentsId = wcId;
    wc.on('console-message', (_e, level, message, line, sourceId) => {
      this.consoleLogs.push({
        level: CONSOLE_LEVEL_NAMES[level] || String(level),
        message: String(message || '').slice(0, 600),
        line: Number(line) || 0,
        sourceId: String(sourceId || ''),
        timestamp: Date.now(),
      });
      if (this.consoleLogs.length > 120) {
        this.consoleLogs.splice(0, this.consoleLogs.length - 120);
      }
    });
    wc.on('destroyed', () => {
      if (this.browserWebContentsId === wcId) {
        this.browserWebContentsId = null;
        this.hookedWebContentsId = null;
      }
    });
  }

  /** 渲染进程在 <webview> 卸载关闭时清空句柄，防止悬空引用 */
  clearWebContentsId(byUser = false): void {
    this.browserWebContentsId = null;
    this.hookedWebContentsId = null;
    if (byUser) {
      this.closedByUser = true;
    }
    for (const [id, waiter] of this.pendingNavs.entries()) {
      clearTimeout(waiter.timer);
      waiter.resolve({ ok: false, url: '', title: '', error: '内置浏览器已被关闭' });
      this.pendingNavs.delete(id);
    }
  }

  /** 渲染进程通知某次导航请求已加载完成（或失败），若携带 wcId 则原子注册确保零竞态 */
  notifyNavigationDone(payload: {
    reqId: string;
    ok: boolean;
    url: string;
    title: string;
    wcId?: number;
    error?: string;
  }): void {
    if (typeof payload.wcId === 'number' && payload.wcId > 0) {
      this.registerWebContentsId(payload.wcId);
    }
    const waiter = this.pendingNavs.get(payload.reqId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.pendingNavs.delete(payload.reqId);
    waiter.resolve({
      ok: payload.ok,
      url: payload.url,
      title: payload.title,
      error: payload.error,
    });
  }

  /** 获取当前存活的内置浏览器 webContents（含主进程 webview 扫描自愈，杜绝 IPC 时序竞态丢句柄） */
  private getActiveWebContents(): Electron.WebContents | null {
    if (this.browserWebContentsId !== null) {
      const wc = webContents.fromId(this.browserWebContentsId);
      if (wc && !wc.isDestroyed()) {
        return wc;
      }
      this.browserWebContentsId = null;
      this.hookedWebContentsId = null;
    }

    if (this.closedByUser) return null;

    // 自愈兜底：扫描当前存活的 webview guest webContents（取最新创建的实例）
    const liveWebviews = webContents
      .getAllWebContents()
      .filter((w) => !w.isDestroyed() && w.getType() === 'webview')
      .sort((a, b) => b.id - a.id);
    if (liveWebviews.length > 0) {
      this.registerWebContentsId(liveWebviews[0].id);
      return liveWebviews[0];
    }
    return null;
  }

  /** 统一构造内置浏览器未打开时的精准错误提示，防止模型误触发外部 Chrome 或死循环重试 */
  private getNoActiveBrowserError(): string {
    if (this.closedByUser) {
      return '用户已手动关闭右侧内置浏览器面板。请尊重用户操作，不要启动外部浏览器；如需获取纯文本/接口数据请优先改用命令行，确需向用户展示网页时再调用 builtin_browser_open。';
    }
    return '右侧内置浏览器尚未打开任何页面，请先调用 builtin_browser_open 打开目标页面';
  }

  /** 处理来自 Pi 扩展的回环 JSON 请求 */
  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const sendJson = (status: number, body: Record<string, unknown>) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };

    // 严格校验一次性 Bearer Token，拒绝一切未授权访问
    const authHeader = req.headers.authorization || '';
    if (authHeader !== `Bearer ${this.token}`) {
      sendJson(401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (req.method !== 'POST') {
      sendJson(405, { ok: false, error: 'Method Not Allowed' });
      return;
    }

    let body: Record<string, unknown> = {};
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw) body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      sendJson(400, { ok: false, error: '无效的 JSON 请求体' });
      return;
    }

    const endpoint = (req.url || '').split('?')[0];

    try {
      // 1. 打开网页或本地 HTML 文件到客户端右侧内置浏览器
      if (endpoint === '/navigate') {
        const targetUrl = normalizeTargetUrl(
          typeof body.url === 'string' ? body.url : undefined,
          typeof body.filePath === 'string' ? body.filePath : undefined,
          this.getCwd()
        );
        if (!targetUrl) {
          sendJson(400, { ok: false, error: '请提供有效的 url 或 filePath 参数' });
          return;
        }
        const win = this.getWindow();
        if (!win || win.isDestroyed()) {
          sendJson(503, { ok: false, error: 'Pi Shell 主窗口不可用' });
          return;
        }

        // 清空上一页控制台残留并复位用户关闭标记，准备打开新页面
        this.consoleLogs = [];
        this.closedByUser = false;
        const reqId = `nav-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        const result = await new Promise<{
          ok: boolean;
          url: string;
          title: string;
          error?: string;
        }>((resolve) => {
          const timer = setTimeout(() => {
            this.pendingNavs.delete(reqId);
            const wc = this.getActiveWebContents();
            resolve({
              ok: Boolean(wc),
              url: wc?.getURL() || targetUrl,
              title: wc?.getTitle() || '',
              error: wc ? undefined : '内置浏览器面板未能完成页面挂载，请检查窗口状态后重试',
            });
          }, 12000);

          this.pendingNavs.set(reqId, { resolve, timer });
          win.webContents.send('pi:browser-navigate', { reqId, url: targetUrl });
        });

        // 兜底确保返回 ok:true 前 webContents 句柄已稳定就绪（杜绝紧跟 /eval 命中空句柄竞态）
        if (result.ok && !this.getActiveWebContents()) {
          for (let attempt = 0; attempt < 20; attempt++) {
            await new Promise((r) => setTimeout(r, 60));
            if (this.getActiveWebContents()) break;
          }
        }

        sendJson(200, result);
        return;
      }

      // 2. 在内置浏览器当前页面执行 JavaScript
      if (endpoint === '/eval') {
        const script = typeof body.script === 'string' ? body.script : '';
        if (!script.trim()) {
          sendJson(400, { ok: false, error: 'script 参数不能为空' });
          return;
        }
        const wc = this.getActiveWebContents();
        if (!wc) {
          sendJson(400, {
            ok: false,
            error: this.getNoActiveBrowserError(),
          });
          return;
        }
        let evalTimer: NodeJS.Timeout | null = null;
        const evalResult = await Promise.race([
          wc.executeJavaScript(script, true),
          new Promise<never>((_resolve, reject) => {
            evalTimer = setTimeout(() => {
              reject(new Error('页面脚本执行超时（15 秒），请检查是否存在未结束的异步等待'));
            }, 15000);
          }),
        ]).finally(() => {
          if (evalTimer) clearTimeout(evalTimer);
        });
        let serialized: unknown = evalResult;
        try {
          JSON.stringify(evalResult);
        } catch {
          serialized = String(evalResult);
        }
        sendJson(200, {
          ok: true,
          url: wc.getURL(),
          title: wc.getTitle(),
          result: serialized,
        });
        return;
      }

      // 3. 对右侧内置浏览器实时画面截图（返回 PNG Base64）
      if (endpoint === '/screenshot') {
        const wc = this.getActiveWebContents();
        if (!wc) {
          sendJson(400, {
            ok: false,
            error: this.getNoActiveBrowserError(),
          });
          return;
        }
        // 给浏览器 120ms 缓冲确保最新一帧已绘制完成，之后复检销毁态防竞态报错
        await new Promise((r) => setTimeout(r, 120));
        if (wc.isDestroyed()) {
          sendJson(400, { ok: false, error: '内置浏览器在截图期间已关闭' });
          return;
        }
        const image = await wc.capturePage();
        const pngBuf = image.toPNG();
        sendJson(200, {
          ok: true,
          url: wc.getURL(),
          title: wc.getTitle(),
          mimeType: 'image/png',
          base64: pngBuf.toString('base64'),
          width: image.getSize().width,
          height: image.getSize().height,
        });
        return;
      }

      // 4. 读取内置浏览器控制台日志与报错
      if (endpoint === '/console') {
        const wc = this.getActiveWebContents();
        sendJson(200, {
          ok: true,
          url: wc?.getURL() || '',
          title: wc?.getTitle() || '',
          messages: this.consoleLogs.slice(-50),
        });
        return;
      }

      // 5. 关闭客户端右侧内置浏览器面板（释放资源并将焦点还给对话框）
      if (endpoint === '/close') {
        const win = this.getWindow();
        this.clearWebContentsId();
        if (win && !win.isDestroyed()) {
          win.webContents.send('pi:browser-close');
          win.webContents.focus();
        }
        sendJson(200, { ok: true });
        return;
      }

      sendJson(404, { ok: false, error: `未知接口：${endpoint}` });
    } catch (err) {
      sendJson(500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
