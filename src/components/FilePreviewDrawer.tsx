/**
 * ============================================================
 * 【模块说明】右侧可折叠「文件预览」抽屉（src/components/FilePreviewDrawer.tsx）
 * 【核心能力】
 *   点击聊天中的文件卡片、file:/// 链接、工具卡片文件路径或执行轨迹文件清单时，
 *   立即在主界面右侧平滑展开预览，无需切出桌面端：
 *   - 代码 / 配置 / 日志：带行号的清爽等宽代码视图，自动滚动并高亮 #L10-L20 锚点行；
 *   - Markdown 文档：支持「排版预览 / 源码」一键切换；
 *   - 图片（PNG/JPG/WebP/GIF/SVG）：支持「适应窗口 / 原始比例」切换预览；
 *   - HTML / PDF：支持源码查看或一键移交「右侧内置浏览器」直接渲染；
 *   - 顶栏集成：一键复制正文、在资源管理器中定位、用系统默认应用打开、刷新与收起。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Globe,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { FilePreviewResult } from '../types/pi';
import { extractFileDisplay, getFileVisualMeta } from './FileCard';

export interface FilePreviewDrawerProps {
  /** 面板当前是否可见 */
  isOpen: boolean;
  /** 右侧面板宽度（像素，支持左右拖拽调宽） */
  width?: number;
  /** 当前请求预览的文件路径（变化时自动重新读取磁盘最新内容） */
  fileRequest: { filePath: string; nonce: number } | null;
  /** 当前工作区目录（用于解析相对路径） */
  cwd: string;
  /** 收起抽屉 */
  onClose: () => void;
  /** 在内置浏览器中打开本地 HTML / PDF 的 file:// 地址 */
  onOpenInBuiltInBrowser: (url: string) => void;
}

/** 格式化文件字节大小 */
function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 轻量极简 Markdown 预览器（用于 .md 文件排版阅读模式） */
const PreviewMarkdownView: React.FC<{ content: string }> = ({ content }) => {
  const blocks = useMemo(() => {
    const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    const list: Array<{ type: 'text' | 'code'; lang?: string; value: string }> = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      if (m.index > last) list.push({ type: 'text', value: content.slice(last, m.index) });
      list.push({ type: 'code', lang: m[1] || 'code', value: m[2] });
      last = regex.lastIndex;
    }
    if (last < content.length) list.push({ type: 'text', value: content.slice(last) });
    return list;
  }, [content]);

  return (
    <div className="p-4 space-y-3 text-[13px] leading-6 text-zinc-800 select-text">
      {blocks.map((blk, i) => {
        if (blk.type === 'code') {
          return (
            <pre
              key={i}
              className="p-3 rounded-lg bg-[#F8F9FA] border border-zinc-200/80 overflow-x-auto text-[12px] font-mono leading-5 text-zinc-900"
            >
              <code>{blk.value}</code>
            </pre>
          );
        }
        return (
          <div key={i} className="space-y-1.5">
            {blk.value.split(/\r?\n/).map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={lIdx} className="h-1.5" />;
              if (trimmed.startsWith('### ')) {
                return (
                  <h4 key={lIdx} className="text-[13.5px] font-semibold text-zinc-900 pt-1">
                    {trimmed.slice(4)}
                  </h4>
                );
              }
              if (trimmed.startsWith('## ')) {
                return (
                  <h3
                    key={lIdx}
                    className="text-[14.5px] font-semibold text-zinc-900 pt-2 pb-0.5 border-b border-zinc-100"
                  >
                    {trimmed.slice(3)}
                  </h3>
                );
              }
              if (trimmed.startsWith('# ')) {
                return (
                  <h2 key={lIdx} className="text-[16px] font-semibold text-zinc-900 pt-1">
                    {trimmed.slice(2)}
                  </h2>
                );
              }
              if (/^[-*+]\s+/.test(trimmed)) {
                return (
                  <div key={lIdx} className="pl-3 flex items-start gap-2">
                    <span className="text-zinc-400 select-none">•</span>
                    <span className="break-words">{trimmed.replace(/^[-*+]\s+/, '')}</span>
                  </div>
                );
              }
              if (/^>\s*/.test(trimmed)) {
                return (
                  <blockquote
                    key={lIdx}
                    className="pl-3 border-l-2 border-zinc-300 text-zinc-600 italic"
                  >
                    {trimmed.replace(/^>\s*/, '')}
                  </blockquote>
                );
              }
              return (
                <p key={lIdx} className="whitespace-pre-wrap break-words">
                  {line}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

export const FilePreviewDrawer: React.FC<FilePreviewDrawerProps> = ({
  isOpen,
  width = 540,
  fileRequest,
  cwd,
  onClose,
  onOpenInBuiltInBrowser,
}) => {
  const [data, setData] = useState<FilePreviewResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'rendered' | 'source'>('rendered');
  const [imageActualSize, setImageActualSize] = useState<boolean>(false);
  const [officeLightboxOpen, setOfficeLightboxOpen] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const codeContainerRef = useRef<HTMLDivElement | null>(null);
  const previewReqSeqRef = useRef(0);

  const loadPreview = useCallback(
    async (targetPath: string) => {
      const reqSeq = ++previewReqSeqRef.current;
      setLoading(true);
      setImageActualSize(false);
      try {
        const api = window.piShell;
        if (api?.readFileForPreview) {
          const res = await api.readFileForPreview(targetPath, cwd);
          if (reqSeq !== previewReqSeqRef.current) return;
          setData(res);
          setViewMode(res.kind === 'markdown' ? 'rendered' : 'source');
        } else {
          // 浏览器预览 QA 兜底演示内容
          const info = extractFileDisplay(targetPath);
          const isMd = info.ext === '.md';
          const sample = isMd
            ? `# ${info.name}\n\n这是在纯浏览器预览模式下的示例文档预览。\n\n- 支持「排版预览 / 源码」一键切换\n- 在桌面客户端中将实时读取磁盘真实文件内容\n`
            : `// ${targetPath}\nexport function previewDemo() {\n  return 'Pi Shell 右侧实时文件预览';\n}\n`;
          setData({
            ok: true,
            filePath: targetPath,
            relativePath: info.shortPath,
            name: info.name,
            ext: info.ext || '.txt',
            sizeBytes: sample.length,
            kind: isMd ? 'markdown' : 'text',
            content: sample,
            lineCount: sample.split('\n').length,
          });
          setViewMode(isMd ? 'rendered' : 'source');
        }
      } catch (err) {
        if (reqSeq !== previewReqSeqRef.current) return;
        const info = extractFileDisplay(targetPath);
        setData({
          ok: false,
          error: err instanceof Error ? err.message : '读取文件失败',
          filePath: targetPath,
          relativePath: info.shortPath,
          name: info.name,
          ext: info.ext,
          sizeBytes: 0,
          kind: 'binary',
        });
      } finally {
        if (reqSeq === previewReqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [cwd]
  );

  useEffect(() => {
    setOfficeLightboxOpen(false);
    if (!isOpen || !fileRequest?.filePath) return;
    void loadPreview(fileRequest.filePath);
  }, [isOpen, fileRequest, loadPreview]);

  // Office 全屏灯箱捕获阶段拦截 Esc，防止泄露到外层全景或聊天快捷键
  useEffect(() => {
    if (!officeLightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setOfficeLightboxOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [officeLightboxOpen]);

  // 若带有 #L 起始行锚点，加载完成后自动滚动到目标行
  useEffect(() => {
    if (!data?.ok || !data.startLine || !codeContainerRef.current) return;
    const row = codeContainerRef.current.querySelector(
      `[data-preview-line="${data.startLine}"]`
    );
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [data]);

  const handleCopyContent = async () => {
    if (!data?.content) return;
    try {
      await navigator.clipboard.writeText(data.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略剪贴板异常
    }
  };

  if (!isOpen) return null;

  const displayInfo = data
    ? { name: data.name, ext: data.ext, shortPath: data.relativePath || data.filePath }
    : extractFileDisplay(fileRequest?.filePath || '');
  const visual = getFileVisualMeta(displayInfo.ext);
  const codeLines = data?.content !== undefined ? data.content.split(/\r?\n/) : [];
  const isOfficePreviewReady = Boolean(data?.ok && data.kind === 'office' && data.htmlContent);
  const isOfficeExtRequested = ['.docx', '.xlsx', '.pptx'].includes(displayInfo.ext);
  const officeTypeBadge =
    data?.officeFormat === 'docx'
      ? 'Word 预览'
      : data?.officeFormat === 'xlsx'
        ? 'Excel 预览'
        : data?.officeFormat === 'pptx'
          ? 'PPT 预览'
          : 'Office 预览';

  const clampedWidth =
    typeof window !== 'undefined' && window.innerWidth > 900
      ? Math.min(width, Math.max(360, window.innerWidth - 520))
      : width;

  return (
    <aside
      style={{ width: `${clampedWidth}px` }}
      className="shrink-0 h-full border-l border-[#ECECEE] bg-white flex flex-col overflow-hidden"
    >
      {/* 1. 顶栏：文件图标 + 文件名 + 快捷操作按钮 */}
      <div className="px-3.5 py-2.5 border-b border-[#ECECEE] bg-[#FBFBFB] flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className={`w-6 h-6 rounded-md border flex items-center justify-center shrink-0 ${visual.bgClass}`}
          >
            {visual.icon}
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-semibold text-zinc-900 truncate">
              {displayInfo.name}
            </div>
            <div
              className="text-[10.5px] font-mono text-zinc-400 truncate"
              title={data?.filePath || fileRequest?.filePath}
            >
              {displayInfo.shortPath}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {data?.ok && data.content !== undefined && (
            <button
              type="button"
              onClick={() => void handleCopyContent()}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-md text-[11.5px] text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer"
              title="复制文件全部文本内容"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="text-emerald-700">已复制</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>复制</span>
                </>
              )}
            </button>
          )}

          {data?.filePath && window.piShell?.revealFileInExplorer && (
            <button
              type="button"
              onClick={() => void window.piShell?.revealFileInExplorer(data.filePath)}
              className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer"
              title="在资源管理器中显示"
            >
              <FolderOpen className="w-3.5 h-3.5" />
            </button>
          )}

          {data?.filePath && window.piShell?.openFileExternal && (
            <button
              type="button"
              onClick={() => void window.piShell?.openFileExternal(data.filePath)}
              className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer"
              title="使用系统默认应用打开"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}

          {fileRequest?.filePath && (
            <button
              type="button"
              onClick={() => void loadPreview(fileRequest.filePath)}
              className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer"
              title="重新读取文件内容"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 cursor-pointer"
            title="收起文件预览"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 2. 元数据与视图切换微条 */}
      {data?.ok && (
        <div className="px-3.5 py-1.5 border-b border-[#F1F2F4] bg-white flex items-center justify-between gap-2 text-[11px] text-zinc-500 shrink-0 select-none">
          <div className="flex items-center gap-2 font-mono">
            <span>{formatBytes(data.sizeBytes)}</span>
            {typeof data.lineCount === 'number' && <span>· {data.lineCount} 行</span>}
            {data.truncated && (
              <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 font-sans">
                已截取前 512KB
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {data.kind === 'markdown' && (
              <div className="inline-flex items-center p-0.5 rounded-md bg-zinc-100 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => setViewMode('rendered')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                    viewMode === 'rendered'
                      ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  <span>预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('source')}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded cursor-pointer ${
                    viewMode === 'source'
                      ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                      : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  <Code2 className="w-3 h-3" />
                  <span>源码</span>
                </button>
              </div>
            )}

            {(data.kind === 'html' || data.kind === 'pdf') && data.fileUrl && (
              <button
                type="button"
                onClick={() => onOpenInBuiltInBrowser(data.fileUrl!)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-900 hover:bg-zinc-800 text-white text-[10.5px] cursor-pointer"
              >
                <Globe className="w-3 h-3" />
                <span>在内置浏览器打开</span>
              </button>
            )}

            {data.kind === 'office' && data.htmlContent && (
              <>
                <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 text-[10.5px] font-medium">
                  {officeTypeBadge}
                </span>
                <button
                  type="button"
                  data-office-fullscreen="true"
                  onClick={() => setOfficeLightboxOpen(true)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100 hover:bg-zinc-200/70 text-zinc-700 text-[10.5px] cursor-pointer"
                  title="全屏放大预览 Office 文档"
                >
                  <Maximize2 className="w-3 h-3" />
                  <span>全屏</span>
                </button>
              </>
            )}

            {data.kind === 'image' && (
              <button
                type="button"
                onClick={() => setImageActualSize((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100 hover:bg-zinc-200/70 text-zinc-700 text-[10.5px] cursor-pointer"
              >
                {imageActualSize ? (
                  <>
                    <Minimize2 className="w-3 h-3" />
                    <span>适应窗口</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3 h-3" />
                    <span>原始尺寸</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 3. 主内容区 */}
      <div
        ref={codeContainerRef}
        className={`flex-1 min-h-0 bg-white ${isOfficePreviewReady ? 'overflow-hidden' : 'overflow-auto'}`}
      >
        {loading ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>{isOfficeExtRequested ? '正在渲染 Office 文档预览…' : '正在读取文件…'}</span>
          </div>
        ) : !data ? (
          <div className="h-full flex items-center justify-center text-xs text-zinc-400">
            点击聊天中的任意文件卡片即可在此预览
          </div>
        ) : !data.ok ? (
          <div className="p-6 flex flex-col items-center justify-center text-center space-y-2">
            <AlertCircle className="w-7 h-7 text-red-400" />
            <div className="text-[13px] font-medium text-zinc-800">无法预览此文件</div>
            <div className="text-[12px] text-zinc-500 max-w-[320px] break-all">
              {data.error || '文件不存在或暂无读取权限'}
            </div>
          </div>
        ) : data.kind === 'office' && data.htmlContent ? (
          <iframe
            data-office-preview-iframe="true"
            data-office-format={data.officeFormat || ''}
            title={`${data.name} - ${officeTypeBadge}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={data.htmlContent}
            className="w-full h-full border-0 block bg-white"
          />
        ) : data.kind === 'image' && data.dataUrl ? (
          <div className="min-h-full p-5 bg-[#FAFAFA] flex items-center justify-center">
            <img
              src={data.dataUrl}
              alt={data.name}
              className={
                imageActualSize
                  ? 'max-w-none rounded-lg border border-zinc-200/80 shadow-xs bg-white'
                  : 'max-w-full max-h-full object-contain rounded-lg border border-zinc-200/80 shadow-xs bg-white'
              }
            />
          </div>
        ) : data.kind === 'markdown' && viewMode === 'rendered' && data.content !== undefined ? (
          <PreviewMarkdownView content={data.content} />
        ) : (data.kind === 'text' || data.kind === 'markdown' || data.kind === 'html') &&
          data.content !== undefined ? (
          <div className="py-2 font-mono text-[12px] leading-[1.6] select-text">
            {codeLines.map((line, idx) => {
              const lineNo = idx + 1;
              const isHighlighted =
                typeof data.startLine === 'number' &&
                lineNo >= data.startLine &&
                lineNo <= (data.endLine ?? data.startLine);
              return (
                <div
                  key={lineNo}
                  data-preview-line={lineNo}
                  className={`flex px-2 hover:bg-zinc-50 ${
                    isHighlighted ? 'bg-amber-50/90 border-l-2 border-amber-400' : ''
                  }`}
                >
                  <span className="w-11 pr-3 text-right text-zinc-300 select-none shrink-0 tabular-nums">
                    {lineNo}
                  </span>
                  <span className="whitespace-pre text-zinc-800 flex-1 pr-4">{line || ' '}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="h-full p-6 flex flex-col items-center justify-center text-center space-y-3">
            <div
              className={`w-11 h-11 rounded-xl border flex items-center justify-center ${visual.bgClass}`}
            >
              {visual.icon}
            </div>
            <div className="space-y-1">
              <div className="text-[13px] font-medium text-zinc-900">{data.name}</div>
              <div className="text-[11.5px] text-zinc-500">
                {data.error ||
                  (data.kind === 'pdf'
                    ? 'PDF 文档可在右侧内置浏览器或系统应用中直接阅读'
                    : '此文件为二进制格式，建议使用系统默认应用打开')}
              </div>
            </div>
            <div className="flex items-center gap-2 pt-1">
              {data.kind === 'pdf' && data.fileUrl && (
                <button
                  type="button"
                  onClick={() => onOpenInBuiltInBrowser(data.fileUrl!)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>在内置浏览器查看</span>
                </button>
              )}
              {window.piShell?.openFileExternal && (
                <button
                  type="button"
                  onClick={() => void window.piShell?.openFileExternal(data.filePath)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-zinc-800 text-[12px] font-medium cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>用默认应用打开</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {/* 4. Office 全屏沙箱预览灯箱 */}
      {officeLightboxOpen && data?.ok && data.kind === 'office' && data.htmlContent && (
        <div
          data-trace-lightbox="true"
          className="fixed inset-0 z-[95] bg-black/35 backdrop-blur-[2px] flex items-center justify-center p-5"
          onClick={() => setOfficeLightboxOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[92vw] h-[88vh] rounded-2xl bg-white border border-zinc-200 shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="h-11 px-4 border-b border-[#ECECEE] flex items-center justify-between gap-2 select-none shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <div
                  className={`w-6 h-6 rounded-md border flex items-center justify-center shrink-0 ${visual.bgClass}`}
                >
                  {visual.icon}
                </div>
                <span className="text-[13px] font-medium text-zinc-900 truncate">{data.name}</span>
                <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-[10.5px] text-zinc-600 shrink-0">
                  {officeTypeBadge}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {window.piShell?.openFileExternal && (
                  <button
                    type="button"
                    onClick={() => void window.piShell?.openFileExternal(data.filePath)}
                    className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-zinc-100 hover:bg-zinc-200 text-[11.5px] text-zinc-800 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>用默认应用打开</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOfficeLightboxOpen(false)}
                  className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
                  title="关闭 (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 bg-white overflow-hidden">
              <iframe
                title={`${data.name} - 全屏预览`}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={data.htmlContent}
                className="w-full h-full border-0 block bg-white"
              />
            </div>
          </div>
        </div>
      )}
    </aside>
  );
};
