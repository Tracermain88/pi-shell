/**
 * ============================================================
 * 【模块说明】渐进式 HTML / SVG 沙箱预览卡片（src/components/ArtifactPreviewBlock.tsx）
 * 【核心特性】
 *   1. 纯前端渐进增强：零系统提示词修改、零 Token 消耗、不强制模型输出特定格式；
 *   2. SVG（```svg 或含完整 <svg> 的 ```xml）：流式输出完成后自动默认展示矢量「预览」，
 *      采用零脚本 `<iframe sandbox="">` + 严格 CSP 彻底杜绝内嵌脚本/外联风险，支持全屏缩放灯箱与导出 `.svg`；
 *   3. HTML（```html / ```htm）：默认保持柔和语法高亮「源码」（零打扰），顶栏增加「预览 | 源码」切换、
 *      一键全屏预览、刷新重演与导出 `.html`；预览运行在严格隔离的 `<iframe sandbox="allow-scripts">`
 *      （严禁 `allow-same-origin` / `allow-top-navigation` / `allow-popups`），无法触碰主进程与宿主 DOM。
 * ============================================================
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Globe,
  Image as ImageIcon,
  Maximize2,
  RotateCcw,
  WrapText,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export interface ArtifactPreviewBlockProps {
  kind: 'svg' | 'html';
  code: string;
  langLabel: string;
  /** 该代码块是否正处于流式输出中（流式未闭合时停留在源码态，避免半截标签闪烁） */
  isStreaming?: boolean;
  /** 复用 MarkdownRenderer 的语法高亮节点 */
  highlightedCode: React.ReactNode;
}

/** 检测 SVG 源码是否已包含完整的 <svg ...>...</svg> 闭合结构 */
function isCompleteSvg(raw: string): boolean {
  return /<svg[\s>]/i.test(raw) && /<\/svg\s*>/i.test(raw);
}

/** 提取规范 SVG 片段并做静态去脚本消毒与 xmlns 补齐，配合零脚本 sandbox="" 构成双层防护 */
function extractSvgMarkup(raw: string): string {
  const start = raw.search(/<svg[\s>]/i);
  const endMatch = /<\/svg\s*>/gi;
  let lastEnd = -1;
  let m: RegExpExecArray | null;
  while ((m = endMatch.exec(raw)) !== null) {
    lastEnd = m.index + m[0].length;
  }
  let core = start >= 0 && lastEnd > start ? raw.slice(start, lastEnd) : raw.trim();
  // 静态剥离内嵌 <script> 标签与内联 on* 事件属性，避免产生无意义的控制台拦截噪声并叠加纵深防护
  core = core
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  if (!/xmlns\s*=/i.test(core)) {
    return core.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return core;
}

/** 根据 SVG 的 viewBox 或 height 属性估算自然卡片高度，收敛在 [180, 380] 区间 */
function estimateSvgFrameHeight(svg: string): number {
  const vbMatch = /viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(svg);
  if (vbMatch) {
    const w = parseFloat(vbMatch[1]);
    const h = parseFloat(vbMatch[2]);
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
      const scaled = h > 640 ? (h / w) * 560 : h;
      return Math.max(180, Math.min(380, Math.round(scaled + 44)));
    }
  }
  const hMatch = /<svg[^>]*\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(svg);
  if (hMatch) {
    const h = parseFloat(hMatch[1]);
    if (Number.isFinite(h) && h > 0) {
      return Math.max(180, Math.min(380, Math.round(h + 44)));
    }
  }
  return 260;
}

/** 构造零脚本、零外联的 SVG 沙箱预览文档 */
function buildSvgSandboxDoc(svgMarkup: string, zoom = 1): string {
  const safeZoom = Math.max(0.4, Math.min(2.6, zoom));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #FFFFFF;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: auto;
      font-family: "Inter", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
    }
    .stage {
      padding: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      transform: scale(${safeZoom});
      transform-origin: center center;
      transition: transform 100ms ease;
    }
    .stage > svg {
      max-width: 100%;
      height: auto;
      display: block;
    }
  </style>
</head>
<body>
  <div class="stage">${svgMarkup}</div>
</body>
</html>`;
}

/** 构造 HTML 沙箱预览文档（完整文档直出，HTML 片段自动包裹现代默认浅色排版容器） */
function buildHtmlSandboxDoc(rawHtml: string): string {
  const trimmed = rawHtml.trim();
  if (/^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) {
    if (!/<meta[^>]+charset/i.test(trimmed)) {
      if (/<head[\s>]/i.test(trimmed)) {
        return trimmed.replace(/<head([\s>])/i, '<head$1\n  <meta charset="utf-8" />');
      }
      return `<meta charset="utf-8" />\n${trimmed}`;
    }
    return trimmed;
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 16px;
      background: #FFFFFF;
      color: #18181B;
      font-family: "Inter", "Microsoft YaHei UI", "PingFang SC", system-ui, -apple-system, sans-serif;
      font-size: 14px;
      line-height: 1.65;
    }
  </style>
</head>
<body>
${trimmed}
</body>
</html>`;
}

export const ArtifactPreviewBlock: React.FC<ArtifactPreviewBlockProps> = ({
  kind,
  code,
  langLabel,
  isStreaming = false,
  highlightedCode,
}) => {
  // null 表示跟随默认策略：完整非流式 SVG 默认「预览」，HTML 默认「源码」
  const [userChoice, setUserChoice] = useState<'preview' | 'source' | null>(null);
  const [isWrapped, setIsWrapped] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [lightboxOpen, setLightboxOpen] = useState<boolean>(false);
  const [zoom, setZoom] = useState<number>(1);
  const [reloadTick, setReloadTick] = useState<number>(0);

  const svgReady = kind === 'svg' && !isStreaming && isCompleteSvg(code);
  const htmlReady = kind === 'html' && !isStreaming && /<[a-zA-Z][\s\S]*>/.test(code);
  const canPreview = kind === 'svg' ? svgReady : htmlReady;

  const activeView: 'preview' | 'source' = useMemo(() => {
    if (!canPreview) return 'source';
    if (userChoice !== null) return userChoice;
    return kind === 'svg' ? 'preview' : 'source';
  }, [canPreview, userChoice, kind]);

  const svgMarkup = useMemo(
    () => (kind === 'svg' && svgReady ? extractSvgMarkup(code) : ''),
    [kind, svgReady, code]
  );

  const svgInlineHeight = useMemo(
    () => (svgMarkup ? estimateSvgFrameHeight(svgMarkup) : 260),
    [svgMarkup]
  );

  const inlineSrcDoc = useMemo(() => {
    if (activeView !== 'preview' && !lightboxOpen) return '';
    if (kind === 'svg') return buildSvgSandboxDoc(svgMarkup, 1);
    return buildHtmlSandboxDoc(code);
  }, [activeView, lightboxOpen, kind, svgMarkup, code]);

  const lightboxSrcDoc = useMemo(() => {
    if (!lightboxOpen) return '';
    if (kind === 'svg') return buildSvgSandboxDoc(svgMarkup, zoom);
    return buildHtmlSandboxDoc(code);
  }, [lightboxOpen, kind, svgMarkup, zoom, code]);

  // 全屏灯箱捕获阶段拦截 Escape，防止误触发外层全景视图或聊天快捷键
  useEffect(() => {
    if (!lightboxOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setLightboxOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [lightboxOpen]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略剪贴板权限限制
    }
  };

  const handleExport = () => {
    const isSvg = kind === 'svg';
    const content = isSvg ? svgMarkup || code : buildHtmlSandboxDoc(code);
    const mime = isSvg ? 'image/svg+xml;charset=utf-8' : 'text/html;charset=utf-8';
    const ext = isSvg ? 'svg' : 'html';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `artifact-${Date.now()}.${ext}`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const HeaderIcon = kind === 'svg' ? ImageIcon : Globe;

  return (
    <>
      <div
        data-artifact-kind={kind}
        data-artifact-view={activeView}
        className="my-3 rounded-xl border border-zinc-200/85 bg-[#F8F9FA] overflow-hidden"
      >
        {/* 顶栏工具条 */}
        <div className="px-3.5 py-1.5 border-b border-zinc-200/60 bg-[#F3F4F6]/65 flex items-center justify-between gap-2 text-[11px] text-zinc-500 select-none">
          <div className="flex items-center gap-1.5 min-w-0">
            <HeaderIcon className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <span className="font-mono font-medium text-zinc-600">{langLabel}</span>
            {kind === 'svg' && isStreaming && (
              <span className="text-[10.5px] text-zinc-400 truncate">· 等待闭合</span>
            )}
            {kind === 'html' && activeView === 'preview' && (
              <span className="text-[10.5px] text-zinc-400 truncate">· 沙箱预览</span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {canPreview && (
              <div className="inline-flex items-center rounded-md bg-zinc-200/65 p-[1.5px]">
                <button
                  type="button"
                  data-artifact-toggle="preview"
                  onClick={() => setUserChoice('preview')}
                  className={`px-2 py-0.5 rounded-[5px] text-[10.5px] transition-colors cursor-pointer ${
                    activeView === 'preview'
                      ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  预览
                </button>
                <button
                  type="button"
                  data-artifact-toggle="source"
                  onClick={() => setUserChoice('source')}
                  className={`px-2 py-0.5 rounded-[5px] text-[10.5px] transition-colors cursor-pointer ${
                    activeView === 'source'
                      ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  源码
                </button>
              </div>
            )}

            {activeView === 'source' && (
              <button
                type="button"
                onClick={() => setIsWrapped((v) => !v)}
                className={`inline-flex items-center gap-1 px-1 py-0.5 rounded transition-colors cursor-pointer ${
                  isWrapped ? 'text-zinc-900 font-medium' : 'hover:text-zinc-900'
                }`}
                title={isWrapped ? '取消自动折行' : '开启自动折行'}
              >
                <WrapText className="w-3 h-3" />
                <span>折行</span>
              </button>
            )}

            {activeView === 'preview' && kind === 'html' && (
              <button
                type="button"
                onClick={() => setReloadTick((v) => v + 1)}
                className="p-1 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
                title="重新加载沙箱预览"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}

            {activeView === 'preview' && canPreview && (
              <button
                type="button"
                data-artifact-fullscreen="true"
                onClick={() => {
                  setZoom(1);
                  setLightboxOpen(true);
                }}
                className="p-1 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
                title="全屏放大预览"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            )}

            {code.trim().length > 0 && (
              <button
                type="button"
                onClick={handleExport}
                className="p-1 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
                title={kind === 'svg' ? '导出 SVG 矢量文件' : '导出独立 HTML 文件'}
              >
                <Download className="w-3 h-3" />
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
              title="复制源码"
            >
              {copied ? (
                <>
                  <Check className="w-3 h-3 text-emerald-600" />
                  <span className="text-emerald-700">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>复制</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* 主体区：隔离沙箱预览 或 语法高亮源码 */}
        {activeView === 'preview' ? (
          <div className="bg-white">
            {kind === 'svg' ? (
              <div
                style={{ height: `${svgInlineHeight}px` }}
                className="w-full min-h-[160px] max-h-[560px] resize-y overflow-hidden"
              >
                <iframe
                  data-artifact-iframe="svg"
                  title="SVG 矢量预览"
                  sandbox=""
                  referrerPolicy="no-referrer"
                  srcDoc={inlineSrcDoc}
                  className="w-full h-full border-0 block bg-white"
                />
              </div>
            ) : (
              <>
                <div className="w-full h-[360px] min-h-[200px] max-h-[680px] resize-y overflow-hidden">
                  <iframe
                    key={reloadTick}
                    data-artifact-iframe="html"
                    title="HTML 沙箱预览"
                    sandbox="allow-scripts"
                    referrerPolicy="no-referrer"
                    srcDoc={inlineSrcDoc}
                    className="w-full h-full border-0 block bg-white"
                  />
                </div>
                <div className="px-3.5 py-1 border-t border-zinc-100 bg-[#FAFAFB] text-[10.5px] text-zinc-400 flex items-center justify-between select-none">
                  <span>HTML 沙箱隔离运行（仅允许页内脚本，禁止访问本地与宿主权限）</span>
                  <span>可拖动右下角调高</span>
                </div>
              </>
            )}
          </div>
        ) : (
          <pre
            className={`p-3.5 text-[12.5px] leading-[1.6] font-mono text-zinc-900 ${
              isWrapped ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto'
            }`}
          >
            <code>{highlightedCode}</code>
          </pre>
        )}
      </div>

      {/* 全屏灯箱预览 */}
      {lightboxOpen && canPreview && (
        <div
          data-trace-lightbox="true"
          className="fixed inset-0 z-[95] bg-black/35 backdrop-blur-[2px] flex items-center justify-center p-6"
          onClick={() => setLightboxOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[90vw] h-[85vh] rounded-2xl bg-white border border-zinc-200 shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-11 px-4 border-b border-[#ECECEE] flex items-center justify-between select-none shrink-0">
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-zinc-800">
                <HeaderIcon className="w-4 h-4 text-zinc-500" />
                <span>{kind === 'svg' ? 'SVG 矢量图全屏预览' : 'HTML 沙箱全屏预览'}</span>
                {kind === 'svg' && (
                  <span className="text-[11px] font-mono text-zinc-400">
                    {Math.round(zoom * 100)}%
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                {kind === 'svg' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.2).toFixed(2))))}
                      className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                      title="缩小"
                    >
                      <ZoomOut className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoom(1)}
                      className="px-2 py-1 rounded-md text-[11px] text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                    >
                      100%
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.2).toFixed(2))))}
                      className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                      title="放大"
                    >
                      <ZoomIn className="w-4 h-4" />
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setReloadTick((v) => v + 1)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                    title="重新运行沙箱页面"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>刷新</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleExport}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 hover:bg-zinc-200 text-[11.5px] text-zinc-800 ml-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{kind === 'svg' ? '导出 SVG' : '导出 HTML'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 ml-1 cursor-pointer"
                  title="关闭 (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-[#FAFAFB] overflow-hidden">
              {kind === 'svg' ? (
                <iframe
                  title="SVG 全屏矢量预览"
                  sandbox=""
                  referrerPolicy="no-referrer"
                  srcDoc={lightboxSrcDoc}
                  className="w-full h-full border-0 block bg-white"
                />
              ) : (
                <iframe
                  key={`lb-${reloadTick}`}
                  title="HTML 全屏沙箱预览"
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  srcDoc={lightboxSrcDoc}
                  className="w-full h-full border-0 block bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
