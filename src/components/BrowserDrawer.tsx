/**
 * ============================================================
 * 【模块说明】右侧可折叠内置浏览器面板（src/components/BrowserDrawer.tsx）
 * 【核心特性】
 *   1. 随时从顶部栏一键展开或折叠，收起后保持页面驻留不丢浏览进度；
 *   2. 桌面端采用 Electron 原生 <webview>（缓存与 Cookie 已由主进程锁在 D 盘），
 *      完整支持前进、后退、刷新/停止、地址栏回车跳转、一键交由外部浏览器打开；
 *   3. 拖拽左边界调宽期间自动覆盖透明事件防穿透层，杜绝 <webview> 抢夺鼠标事件导致拖动手感卡顿；
 *   4. 右键点击 AI 回复中的任意链接选择「在客户端浏览器打开」时，自动弹出并直达该页面。
 * ============================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Home,
  Loader2,
  RotateCw,
  X,
} from 'lucide-react';

/** Electron <webview> 运行时常用 DOM 方法与事件最小契约 */
interface ElectronWebViewElement extends HTMLElement {
  src: string;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stop: () => void;
  getURL: () => string;
  getTitle: () => string;
  getWebContentsId: () => number;
  loadURL: (url: string) => Promise<void> | void;
}

export interface BrowserDrawerProps {
  /** 面板当前是否可见 */
  isOpen: boolean;
  /** 右侧面板宽度（像素，支持左右拖拽调宽） */
  width?: number;
  /** 外部（或 Pi 内置浏览器扩展）请求打开的网址，每次 nonce 递增时立即导航 */
  requestedNavigation: { url: string; reqId?: string; nonce: number } | null;
  /** 当前是否正处于拖拽边界调宽过程中（为 true 时盖上透明防穿透层确保丝滑拖动） */
  isResizing?: boolean;
  /** 收起浏览器面板 */
  onClose: () => void;
  /** 使用系统外部浏览器打开当前网址 */
  onOpenExternal: (url: string) => void;
}

const QUICK_BOOKMARKS: Array<{ label: string; url: string; hint: string }> = [
  { label: '本地 Vite (5173)', url: 'http://127.0.0.1:5173', hint: '本地前端调试' },
  { label: '本地开发 (3000)', url: 'http://127.0.0.1:3000', hint: 'Next / React' },
  { label: 'GitHub', url: 'https://github.com', hint: '代码与开源仓库' },
  { label: 'Google', url: 'https://www.google.com', hint: '搜索与文档' },
  { label: 'Bing', url: 'https://www.bing.com', hint: '快速检索' },
];

/** 将用户地址栏输入规整为合法 URL（支持 localhost、裸域名、完整 URL 与 file://） */
export function normalizeBrowserInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (/^(https?|file):\/\//i.test(trimmed)) {
    return trimmed;
  }
  // 本地端口或 IP 地址默认走 http://
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  // 形如 example.com/path 的域名默认补全 https://
  if (/^[^\s]+\.[a-zA-Z]{2,}(\/.*)?$/.test(trimmed) && !trimmed.includes(' ')) {
    return `https://${trimmed}`;
  }
  // 普通关键词走搜索引擎检索
  return `https://www.bing.com/search?q=${encodeURIComponent(trimmed)}`;
}

export const BrowserDrawer: React.FC<BrowserDrawerProps> = ({
  isOpen,
  width = 540,
  requestedNavigation,
  isResizing = false,
  onClose,
  onOpenExternal,
}) => {
  const isElectron = typeof window !== 'undefined' && Boolean(window.piShell);
  const [currentUrl, setCurrentUrl] = useState<string>('');
  const [urlInput, setUrlInput] = useState<string>('');
  const [pageTitle, setPageTitle] = useState<string>('内置浏览器');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [canGoBack, setCanGoBack] = useState<boolean>(false);
  const [canGoForward, setCanGoForward] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const webviewRef = useRef<ElectronWebViewElement | null>(null);
  const initialWebviewSrcRef = useRef<string>('');
  const currentUrlRef = useRef<string>('');
  const pendingUrlRef = useRef<string | null>(null);
  const pendingReqIdRef = useRef<string | null>(null);
  const webviewReadyRef = useRef<boolean>(false);

  currentUrlRef.current = currentUrl;
  // 仅在面板打开且存在网址时真正挂载 <webview>；关闭后立刻卸载释放内存并归还主窗口输入焦点
  const hasWebview = isOpen && Boolean(currentUrl);
  if (hasWebview && !initialWebviewSrcRef.current) {
    initialWebviewSrcRef.current = currentUrl;
  } else if (!hasWebview) {
    initialWebviewSrcRef.current = '';
  }

  // 当内置浏览器关闭或卸载时，清理主进程记录的 webContentsId 并将焦点显式归还给主渲染进程（杜绝隐藏 webview 抢占输入框焦点）
  const prevOpenRef = useRef<boolean>(isOpen);
  useEffect(() => {
    if (prevOpenRef.current && !isOpen) {
      webviewReadyRef.current = false;
      webviewRef.current = null;
      setIsLoading(false);
      window.piShell?.reportBrowserWebContentsId?.(0);
      window.piShell?.focusMainWindow?.();
    }
    prevOpenRef.current = isOpen;
  }, [isOpen]);

  /** 导航到指定网址（若已在该地址则强制刷新以呈现最新修改的本地 HTML） */
  const navigateTo = useCallback(
    (rawUrl: string, reqId?: string) => {
      const normalized = normalizeBrowserInput(rawUrl);
      if (!normalized) return;
      setLoadError(null);
      setUrlInput(normalized);
      if (reqId) {
        pendingReqIdRef.current = reqId;
      }

      if (isElectron && webviewRef.current && webviewReadyRef.current) {
        try {
          const cur = webviewRef.current.getURL?.() || '';
          if (cur === normalized) {
            webviewRef.current.reload();
          } else {
            setCurrentUrl(normalized);
            void webviewRef.current.loadURL(normalized);
          }
        } catch {
          setCurrentUrl(normalized);
          pendingUrlRef.current = normalized;
        }
      } else {
        setCurrentUrl(normalized);
        pendingUrlRef.current = normalized;
      }
    },
    [isElectron]
  );

  // 响应外部点击链接或 Pi 扩展触发的导航请求
  useEffect(() => {
    if (!requestedNavigation?.url) return;
    navigateTo(requestedNavigation.url, requestedNavigation.reqId);
  }, [requestedNavigation, navigateTo]);

  // 绑定 Electron 原生 <webview> 生命周期事件并向主进程回报 webContentsId 与加载完成态
  useEffect(() => {
    if (!isElectron || !hasWebview) return;
    const wv = webviewRef.current;
    if (!wv) return;
    webviewReadyRef.current = false;

    const reportWcId = (): number | undefined => {
      try {
        const wcId = wv.getWebContentsId?.();
        if (typeof wcId === 'number' && wcId > 0) {
          window.piShell?.reportBrowserWebContentsId?.(wcId);
          return wcId;
        }
      } catch {
        // 忽略尚未初始化的调用
      }
      return undefined;
    };

    const resolvePendingReq = (ok: boolean, error?: string) => {
      const reqId = pendingReqIdRef.current;
      if (!reqId) return;
      pendingReqIdRef.current = null;
      const wcId = reportWcId();
      let finalUrl = currentUrlRef.current;
      let finalTitle = '';
      try {
        finalUrl = wv.getURL?.() || currentUrlRef.current;
        finalTitle = wv.getTitle?.() || '';
      } catch {
        // 忽略
      }
      window.piShell?.reportBrowserLoadDone?.({
        reqId,
        ok,
        url: finalUrl,
        title: finalTitle,
        wcId,
        error,
      });
    };

    const syncNavFlags = () => {
      try {
        setCanGoBack(wv.canGoBack());
        setCanGoForward(wv.canGoForward());
      } catch {
        // webview 尚未就绪时静默忽略
      }
    };

    const handleStartLoading = () => {
      setIsLoading(true);
      setLoadError(null);
    };
    const handleStopLoading = () => {
      setIsLoading(false);
      reportWcId();
      syncNavFlags();
      resolvePendingReq(true);
    };
    const handleNavigate = (e: Event) => {
      const navUrl = (e as Event & { url?: string }).url;
      if (navUrl) {
        setUrlInput(navUrl);
        setCurrentUrl(navUrl);
      }
      syncNavFlags();
    };
    const handleTitleUpdate = (e: Event) => {
      const title = (e as Event & { title?: string }).title;
      if (title) setPageTitle(title);
    };
    const handleFailLoad = (e: Event) => {
      const errEvt = e as Event & {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      // -3 (ERR_ABORTED) 属于用户主动中断或重定向，无需报错
      if (errEvt.isMainFrame && errEvt.errorCode !== -3) {
        setIsLoading(false);
        const msg = errEvt.errorDescription || '页面加载失败，可尝试使用外部浏览器打开';
        setLoadError(msg);
        resolvePendingReq(false, msg);
      }
    };
    const handleDomReady = () => {
      webviewReadyRef.current = true;
      reportWcId();
      syncNavFlags();
      if (pendingUrlRef.current) {
        const next = pendingUrlRef.current;
        pendingUrlRef.current = null;
        try {
          if (wv.getURL() !== next) {
            void wv.loadURL(next);
          }
        } catch {
          // 忽略
        }
      }
    };

    const handleAttach = () => {
      reportWcId();
    };
    const handleFinishLoad = () => {
      reportWcId();
      syncNavFlags();
    };

    wv.addEventListener('did-attach', handleAttach);
    wv.addEventListener('did-start-loading', handleStartLoading);
    wv.addEventListener('did-finish-load', handleFinishLoad);
    wv.addEventListener('did-stop-loading', handleStopLoading);
    wv.addEventListener('did-navigate', handleNavigate);
    wv.addEventListener('did-navigate-in-page', handleNavigate);
    wv.addEventListener('page-title-updated', handleTitleUpdate);
    wv.addEventListener('did-fail-load', handleFailLoad);
    wv.addEventListener('dom-ready', handleDomReady);

    return () => {
      wv.removeEventListener('did-attach', handleAttach);
      wv.removeEventListener('did-start-loading', handleStartLoading);
      wv.removeEventListener('did-finish-load', handleFinishLoad);
      wv.removeEventListener('did-stop-loading', handleStopLoading);
      wv.removeEventListener('did-navigate', handleNavigate);
      wv.removeEventListener('did-navigate-in-page', handleNavigate);
      wv.removeEventListener('page-title-updated', handleTitleUpdate);
      wv.removeEventListener('did-fail-load', handleFailLoad);
      wv.removeEventListener('dom-ready', handleDomReady);
    };
  }, [isElectron, hasWebview]);

  // 收起时真正卸载面板与 <webview>，不占用内存也不再劫持对话框键盘焦点（地址记忆仍保留，再次打开可无缝恢复）
  if (!isOpen) return null;

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    navigateTo(urlInput);
  };

  const clampedWidth =
    typeof window !== 'undefined' && window.innerWidth > 900
      ? Math.min(width, Math.max(360, window.innerWidth - 520))
      : width;

  return (
    <aside
      style={{ width: `${clampedWidth}px` }}
      className="flex shrink-0 h-full border-l border-[#ECECEE] bg-white flex-col overflow-hidden"
    >
      {/* 1. 极简浏览器导航栏 */}
      <div className="px-2.5 py-2 border-b border-[#ECECEE] bg-[#FBFBFB] flex items-center gap-1.5 shrink-0 select-none">
        <button
          type="button"
          disabled={!canGoBack}
          onClick={() => webviewRef.current?.goBack()}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-30 cursor-pointer disabled:cursor-default"
          title="后退"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={!canGoForward}
          onClick={() => webviewRef.current?.goForward()}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-30 cursor-pointer disabled:cursor-default"
          title="前进"
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={!currentUrl}
          onClick={() => {
            if (!webviewRef.current) return;
            if (isLoading) {
              webviewRef.current.stop();
            } else {
              setLoadError(null);
              webviewRef.current.reload();
            }
          }}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-30 cursor-pointer disabled:cursor-default"
          title={isLoading ? '停止加载' : '刷新页面'}
        >
          {isLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
          ) : (
            <RotateCw className="w-3.5 h-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            pendingUrlRef.current = null;
            setCurrentUrl('');
            setUrlInput('');
            setPageTitle('内置浏览器');
            setCanGoBack(false);
            setCanGoForward(false);
            setIsLoading(false);
            setLoadError(null);
          }}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer"
          title="回到起始页"
        >
          <Home className="w-3.5 h-3.5" />
        </button>

        {/* 地址栏 */}
        <form onSubmit={handleSubmitUrl} className="flex-1 min-w-0">
          <div className="relative flex items-center">
            <Globe className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              placeholder="输入网址或 localhost:5173 回车打开…"
              aria-label="内置浏览器地址栏"
              className="w-full h-7 pl-8 pr-2.5 rounded-lg bg-white border border-zinc-200/90 focus:border-zinc-400 outline-none text-[12px] text-zinc-800 placeholder:text-zinc-400 font-mono"
            />
          </div>
        </form>

        {/* 交由外部浏览器打开 */}
        {currentUrl && /^https?:\/\//i.test(currentUrl) && (
          <button
            type="button"
            onClick={() => onOpenExternal(currentUrl)}
            className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer shrink-0"
            title="在系统外部浏览器中打开当前页面"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        )}

        {/* 收起按钮 */}
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer shrink-0"
          title="收起内置浏览器（保留已打开页面）"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 加载进度细条 */}
      {isLoading && (
        <div className="h-[2px] w-full bg-zinc-100 overflow-hidden shrink-0">
          <div className="h-full w-1/2 bg-blue-500 animate-pulse" />
        </div>
      )}

      {/* 2. 主内容视口 */}
      <div className="relative flex-1 min-h-0 bg-white flex flex-col">
        {/* 拖拽调宽保护盾：拖动左边界时防止 webview/iframe 劫持 mousemove */}
        {isResizing && <div className="absolute inset-0 z-30 bg-transparent cursor-col-resize" />}

        {!currentUrl ? (
          /* 极简起始页：快捷访问常用地址 */
          <div className="flex-1 flex flex-col items-center justify-center px-6 py-8 text-center">
            <div className="w-10 h-10 rounded-xl bg-zinc-100 flex items-center justify-center text-zinc-700 mb-3">
              <Globe className="w-5 h-5" />
            </div>
            <div className="text-[14px] font-medium text-zinc-900 mb-1">内置浏览器</div>
            <div className="text-[12px] text-zinc-400 mb-5">
              在上方地址栏输入网址，或右键点击对话中的链接直接在此打开
            </div>

            <div className="w-full max-w-[340px] grid grid-cols-2 gap-2 text-left">
              {QUICK_BOOKMARKS.map((bm) => (
                <button
                  key={bm.url}
                  type="button"
                  onClick={() => navigateTo(bm.url)}
                  className="px-3 py-2 rounded-xl border border-[#ECECEE] bg-[#FAFAFA] hover:bg-white hover:border-zinc-300 transition-all cursor-pointer"
                >
                  <div className="text-[12px] font-medium text-zinc-800 truncate">{bm.label}</div>
                  <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">{bm.hint}</div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {/* 异常提示条（支持一键切外部浏览器） */}
            {loadError && (
              <div className="px-3 py-2 bg-amber-50/90 border-b border-amber-200/80 flex items-center justify-between gap-2 text-[11.5px] text-amber-900 shrink-0">
                <span className="truncate">{loadError}</span>
                {/^https?:\/\//i.test(currentUrl) && (
                  <button
                    type="button"
                    onClick={() => onOpenExternal(currentUrl)}
                    className="px-2 py-0.5 rounded-md bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 shrink-0 cursor-pointer"
                  >
                    外部打开
                  </button>
                )}
              </div>
            )}

            {isElectron ? (
              /* Electron 原生 Chromium <webview>：无跨域限制，完整支持现代网页与本地 file:// HTML */
              React.createElement('webview', {
                ref: (el: ElectronWebViewElement | null) => {
                  webviewRef.current = el;
                },
                src: initialWebviewSrcRef.current || currentUrl,
                partition: 'persist:pishell-browser',
                allowpopups: 'true',
                className: 'w-full h-full flex-1 border-0 bg-white',
              })
            ) : (
              /* 纯浏览器预览态兜底 */
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-3 py-1.5 bg-zinc-50 border-b border-zinc-200/70 text-[11px] text-zinc-500 flex items-center justify-between gap-2">
                  <span className="truncate font-mono">{pageTitle || currentUrl}</span>
                  <button
                    type="button"
                    onClick={() => onOpenExternal(currentUrl)}
                    className="text-blue-600 hover:underline shrink-0 cursor-pointer"
                  >
                    外部打开
                  </button>
                </div>
                <iframe
                  src={currentUrl}
                  title="内置浏览器预览"
                  className="w-full flex-1 border-0 bg-white"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                />
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
