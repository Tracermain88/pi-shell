/**
 * ============================================================
 * 【模块说明】按需加载 Mermaid 矢量图表渲染卡片（src/components/MermaidBlock.tsx）
 * 【核心特性】
 *   1. 动态 `import('mermaid')` 独立分包：首屏零体积损耗，仅当消息出现 ```mermaid 代码块时按需加载；
 *   2. 支持 flowchart / sequenceDiagram / mindmap / stateDiagram / classDiagram / erDiagram / pie；
 *   3. 严格 securityLevel='strict' 防 XSS，内置「图表 | 源码」切换、全屏缩放灯箱、复制源码与导出 SVG；
 *   4. 流式输出半截语法时优雅展示源码，不闪现刺眼红框报错。
 * ============================================================
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Code2, Copy, Download, Maximize2, Network, X, ZoomIn, ZoomOut } from 'lucide-react';

let mermaidInitPromise: Promise<typeof import('mermaid').default> | null = null;
// 模块级串行渲染互斥队列：防止同屏多张 Mermaid 图并发调用 mermaid.render() 时互相踩踏全局 directive / config 作用域
let mermaidRenderQueue: Promise<void> = Promise.resolve();

function enqueueMermaidRender<T>(task: () => Promise<T>): Promise<T> {
  const next = mermaidRenderQueue.then(task, task);
  mermaidRenderQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function cleanupMermaidTempNodes(renderId: string): void {
  if (typeof document === 'undefined') return;
  document.getElementById(`d${renderId}`)?.remove();
  document.getElementById(renderId)?.remove();
}

/** 提取跳过空行与 %% 注释/指令后的首行图种关键字（用于检测块切换并清空跨图残留 SVG） */
function extractDiagramTypeHeader(source: string): string {
  const withoutDirectives = source.replace(/%%\{[\s\S]*?\}%%/g, '');
  for (const rawLine of withoutDirectives.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    return (line.split(/[\s{:]/)[0] || '').toLowerCase();
  }
  return '';
}

async function getMermaid() {
  if (!mermaidInitPromise) {
    mermaidInitPromise = import('mermaid').then((mod) => {
      const m = mod.default;
      m.initialize({
        startOnLoad: false,
        suppressErrorRendering: true,
        theme: 'neutral',
        securityLevel: 'strict',
        fontFamily: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
        flowchart: { htmlLabels: false, curve: 'basis' },
      });
      return m;
    });
  }
  return mermaidInitPromise;
}

export interface MermaidBlockProps {
  code: string;
}

export const MermaidBlock: React.FC<MermaidBlockProps> = ({ code }) => {
  const reactId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svgMarkup, setSvgMarkup] = useState<string>('');
  const [renderError, setRenderError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diagram' | 'source'>('diagram');
  const [copied, setCopied] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const lastDiagramTypeRef = useRef<string>('');
  const renderSeqRef = useRef<number>(0);

  useEffect(() => {
    let cancelled = false;
    const trimmed = code.trim();
    if (!trimmed) {
      lastDiagramTypeRef.current = '';
      setSvgMarkup('');
      setRenderError(null);
      return;
    }

    // 若图表首行类型已发生切换（如组件实例跨图复用或用户替换为另一图种），立即清空旧 SVG 防串图
    const nextDiagramType = extractDiagramTypeHeader(trimmed);
    if (
      lastDiagramTypeRef.current &&
      nextDiagramType &&
      lastDiagramTypeRef.current !== nextDiagramType
    ) {
      lastDiagramTypeRef.current = nextDiagramType;
      setSvgMarkup('');
    }

    // 轻微防抖避免流式逐字生成时高频重复渲染
    const timer = window.setTimeout(() => {
      void (async () => {
        const seq = ++renderSeqRef.current;
        const renderId = `mmd_${reactId}_${Date.now().toString(36)}_${seq}`;
        try {
          const svg = await enqueueMermaidRender(async () => {
            if (cancelled) return '';
            const mermaid = await getMermaid();
            try {
              const res = await mermaid.render(renderId, trimmed);
              return res.svg;
            } finally {
              cleanupMermaidTempNodes(renderId);
            }
          });
          if (!cancelled && svg) {
            lastDiagramTypeRef.current = nextDiagramType;
            setSvgMarkup(svg);
            setRenderError(null);
          }
        } catch (err) {
          cleanupMermaidTempNodes(renderId);
          if (!cancelled) {
            // 同一图表流式未闭合时保留上一帧成功 SVG，若首次失败或已切换图种则静默展示源码
            setRenderError(err instanceof Error ? err.message : 'Mermaid 语法尚未完整');
          }
        }
      })();
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, reactId]);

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
      // 忽略
    }
  };

  const handleDownloadSvg = () => {
    if (!svgMarkup) return;
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diagram-${Date.now()}.svg`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const showDiagram = viewMode === 'diagram' && Boolean(svgMarkup);

  return (
    <>
      <div className="rounded-xl border border-zinc-200/85 bg-white overflow-hidden">
        {/* 顶栏工具条 */}
        <div className="px-3.5 py-1.5 border-b border-zinc-200/60 bg-[#F8F9FA] flex items-center justify-between gap-2 text-[11px] text-zinc-500 select-none">
          <div className="flex items-center gap-1.5">
            <Network className="w-3.5 h-3.5 text-zinc-400" />
            <span className="font-mono font-medium text-zinc-600">mermaid</span>
            {renderError && !svgMarkup && (
              <span className="text-[10.5px] text-zinc-400">· 等待语法完整</span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {svgMarkup && (
              <div className="inline-flex items-center rounded-md bg-zinc-200/60 p-[1.5px]">
                <button
                  type="button"
                  onClick={() => setViewMode('diagram')}
                  className={`px-2 py-0.5 rounded-[5px] text-[10.5px] transition-colors cursor-pointer ${
                    viewMode === 'diagram'
                      ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  图表
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('source')}
                  className={`px-2 py-0.5 rounded-[5px] text-[10.5px] transition-colors cursor-pointer ${
                    viewMode === 'source'
                      ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  源码
                </button>
              </div>
            )}

            {svgMarkup && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setLightboxOpen(true);
                  }}
                  className="p-1 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
                  title="全屏放大预览"
                >
                  <Maximize2 className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="p-1 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
                  title="导出 SVG 矢量图"
                >
                  <Download className="w-3 h-3" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer"
              title="复制 Mermaid 源码"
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

        {/* 主体区：矢量 SVG 或源码回退 */}
        {showDiagram ? (
          <div
            data-mermaid-rendered="true"
            className="p-4 overflow-x-auto bg-white flex justify-center [&_svg]:max-w-full [&_svg]:h-auto"
            dangerouslySetInnerHTML={{ __html: svgMarkup }}
          />
        ) : (
          <pre className="p-3.5 overflow-x-auto text-[12px] leading-[1.6] font-mono text-zinc-700 bg-[#FAFAFB]">
            <div className="mb-1.5 inline-flex items-center gap-1 text-[10.5px] font-sans text-zinc-400">
              <Code2 className="w-3 h-3" />
              <span>Mermaid 源码</span>
            </div>
            <code className="block">{code}</code>
          </pre>
        )}
      </div>

      {/* 全屏可缩放灯箱预览 */}
      {lightboxOpen && svgMarkup && (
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
                <Network className="w-4 h-4 text-zinc-500" />
                <span>Mermaid 矢量图表预览</span>
                <span className="text-[11px] font-mono text-zinc-400">
                  {Math.round(zoom * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-1">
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
                  onClick={() => setZoom((z) => Math.min(2.6, Number((z + 0.2).toFixed(2))))}
                  className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                  title="放大"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 hover:bg-zinc-200 text-[11.5px] text-zinc-800 ml-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出 SVG</span>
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
            <div className="flex-1 overflow-auto p-8 bg-[#FAFAFB] flex items-center justify-center">
              <div
                style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
                className="transition-transform duration-100 bg-white rounded-xl p-6 border border-[#ECECEE] shadow-xs"
                dangerouslySetInnerHTML={{ __html: svgMarkup }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
};
