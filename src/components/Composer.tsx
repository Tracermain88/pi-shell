/**
 * ============================================================
 * 【模块说明】原生多模态输入、附件胶囊与运行中插话区（src/components/Composer.tsx）
 * 【核心设计与原生无损策略】
 *   1. 四维一体添加附件与图片：
 *      - 左下角「附件（回形针）」：Electron 下调用系统原生多选框 `pickAttachments()`，
 *        浏览器预览态平滑回退至 `<input type="file" multiple>`；
 *      - 左下角「图片」按钮 + `Ctrl+V` 直接粘贴剪贴板截图；
 *      - 整块输入区支持文件/图片拖拽（Drag & Drop），拖入时浮现虚线高亮提示层，
 *        优先通过 Electron `getPathForFile` + `readDroppedFilePaths` 解析真实磁盘路径；
 *      - 输入 `@`（或点击左下角 `@` 按钮）即时弹出当前工作区文件快速搜索菜单（`listWorkspaceFiles`），
 *        支持键盘上下键与回车秒选，自动转化为精致的文件附件胶囊。
 *   2. 100% 尊重 Pi 原生能力的发送编码策略（绝不硬塞几万字文件内容撑爆上下文！）：
 *      - 图片附件：原样封装进 Pi RPC 原生 `images: PiImageContent[]` 数组透传给多模态模型；
 *      - 文件附件：将文件路径以规范清爽的原生提示头拼在用户消息最前面：
 *        `Attached files in workspace (read as needed):\n- src/App.tsx\n\n<用户提问>`
 *        （若用户只挂了文件没打字，自动补上 `请查看上述附加文件。`），交由 Pi 最擅长的原生 `read` 工具按需精准读取！
 *   3. 完整保留 `/` 原生斜杠命令与 Skills 菜单、运行中 Steer 纠偏 / FollowUp 排队 / 优雅停止，
 *      以及扩展 `setWidget` 上下方挂载块。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign,
  Clock,
  CornerDownRight,
  FileCode2,
  FileText,
  FolderSearch,
  ImagePlus,
  Paperclip,
  ArrowUp,
  Slash,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ComposerAttachment, PiImageContent, PiSlashCommand } from '../types/pi';

export interface ComposerProps {
  /** 输入框文本（由父组件受控，方便扩展通过 set_editor_text 预填内容） */
  value: string;
  onChange: (next: string) => void;
  /** Pi 当前是否正在流式运行 */
  isStreaming: boolean;
  /** 后台 RPC 进程是否已连接 */
  connected: boolean;
  /** Pi 原生可发现命令与 Skills（来自 get_commands） */
  commands: PiSlashCommand[];
  /** 来自 queue_update 的当前待执行排队消息 */
  steeringQueue: string[];
  followUpQueue: string[];
  /** 来自扩展 setWidget 的上方/下方提示块 */
  aboveWidgets: Array<{ key: string; lines: string[] }>;
  belowWidgets: Array<{ key: string; lines: string[] }>;
  /** 普通发送 */
  onSendPrompt: (message: string, images: PiImageContent[]) => void;
  /** 运行中插话纠偏 */
  onSendSteer: (message: string, images: PiImageContent[]) => void;
  /** 运行中排队后续任务 */
  onSendFollowUp: (message: string, images: PiImageContent[]) => void;
  /** 停止当前运行（先 clear_queue 恢复排队文字，再 abort） */
  onAbort: () => void;
  /** 清空排队 */
  onClearQueue: () => void;
}

/** 浏览器预览模式（无 Electron IPC）下的工作区示例文件列表，确保 @ 搜索在纯网页预览时同样丝滑可用 */
const PREVIEW_WORKSPACE_FILES: string[] = [
  'src/App.tsx',
  'src/components/TopHeader.tsx',
  'src/components/Composer.tsx',
  'src/components/SettingsModal.tsx',
  'src/components/MessageList.tsx',
  'src/components/SessionSidebar.tsx',
  'src/components/StatusFooter.tsx',
  'src/types/pi.ts',
  'src/constants/providers.ts',
  'electron/main.ts',
  'electron/piRpcBridge.ts',
  'package.json',
  'PRD.md',
];

/** 代码后缀集合：用来给文件胶囊匹配更贴切的代码图标 */
const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'json',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'cpp',
  'css',
  'html',
  'sh',
  'ps1',
  'yml',
  'yaml',
  'toml',
]);

/** 将字节数格式化为人类易读的体积字符串（如 840 B / 4.2 KB / 1.8 MB） */
function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 判断文件名是否属于代码类文件 */
function isCodeFileName(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  return CODE_EXTENSIONS.has(ext);
}

/** 为发送给 Pi 的提示头挑选最清晰准确的路径标识（工作区内优先相对路径，工作区外用绝对路径） */
function resolveAttachmentPromptPath(item: ComposerAttachment): string {
  const normalizedRel = item.relativePath?.replace(/\\/g, '/').trim();
  if (normalizedRel && !normalizedRel.startsWith('..')) {
    return normalizedRel;
  }
  return item.filePath || normalizedRel || item.name;
}

/** 生成本地唯一附件 ID */
function makeAttachmentId(): string {
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 浏览器端兜底读取器：当处于浏览器预览态或剪贴板无磁盘路径时，使用 FileReader 将 File 转为 ComposerAttachment
 */
function readFileViaBrowser(file: File): Promise<ComposerAttachment> {
  return new Promise((resolve) => {
    const isImage = file.type.startsWith('image/');
    if (isImage) {
      const reader = new FileReader();
      reader.onload = () => {
        const res = typeof reader.result === 'string' ? reader.result : '';
        const commaIdx = res.indexOf(',');
        const base64Data = commaIdx >= 0 ? res.slice(commaIdx + 1) : res;
        resolve({
          id: makeAttachmentId(),
          kind: 'image',
          name: file.name || '粘贴图片.png',
          sizeBytes: file.size,
          mimeType: file.type || 'image/png',
          base64Data,
        });
      };
      reader.onerror = () => {
        resolve({
          id: makeAttachmentId(),
          kind: 'file',
          name: file.name,
          relativePath: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'application/octet-stream',
        });
      };
      reader.readAsDataURL(file);
      return;
    }

    // 普通非图片文件：绝不塞入大文本，仅对 < 4KB 的小文本附带 200 字悬停预览
    const rawElectronPath = (file as unknown as { path?: string }).path;
    if (file.size > 0 && file.size <= 4096) {
      const reader = new FileReader();
      reader.onload = () => {
        const preview =
          typeof reader.result === 'string' ? reader.result.slice(0, 200) : undefined;
        resolve({
          id: makeAttachmentId(),
          kind: 'file',
          name: file.name,
          filePath: rawElectronPath || undefined,
          relativePath: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'text/plain',
          textPreview: preview,
        });
      };
      reader.onerror = () => {
        resolve({
          id: makeAttachmentId(),
          kind: 'file',
          name: file.name,
          filePath: rawElectronPath || undefined,
          relativePath: file.name,
          sizeBytes: file.size,
          mimeType: file.type || 'application/octet-stream',
        });
      };
      reader.readAsText(file);
    } else {
      resolve({
        id: makeAttachmentId(),
        kind: 'file',
        name: file.name,
        filePath: rawElectronPath || undefined,
        relativePath: file.name,
        sizeBytes: file.size,
        mimeType: file.type || 'application/octet-stream',
      });
    }
  });
}

export const Composer: React.FC<ComposerProps> = ({
  value,
  onChange,
  isStreaming,
  connected,
  commands,
  steeringQueue,
  followUpQueue,
  aboveWidgets,
  belowWidgets,
  onSendPrompt,
  onSendSteer,
  onSendFollowUp,
  onAbort,
  onClearQueue,
}) => {
  // 统一管理的待发送附件列表（同时包含 kind: 'image' 与 kind: 'file'）
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);

  // 拖拽高亮状态与嵌套计数器（防止滑过子元素时闪烁）
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);

  // 光标位置追踪（用于精准识别光标前的 `@查询词`）
  const [cursorPos, setCursorPos] = useState<number>(0);
  const [dismissedAtToken, setDismissedAtToken] = useState<string | null>(null);
  const [workspaceMatches, setWorkspaceMatches] = useState<string[]>([]);
  const [activeMenuIdx, setActiveMenuIdx] = useState<number>(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const anyFileInputRef = useRef<HTMLInputElement>(null);

  /** 向附件列表安全合并新项（按文件路径去重，粘贴图片除外） */
  const mergeAttachments = useCallback((incoming: ComposerAttachment[]) => {
    if (!incoming || incoming.length === 0) return;
    setAttachments((prev) => {
      const next = [...prev];
      for (const item of incoming) {
        const dedupKey = item.filePath || (item.kind === 'file' ? item.relativePath : '');
        const exists =
          dedupKey &&
          next.some(
            (cur) =>
              (cur.filePath && cur.filePath === item.filePath) ||
              (cur.kind === 'file' && cur.relativePath && cur.relativePath === item.relativePath)
          );
        if (!exists) {
          next.push({ ...item, id: item.id || makeAttachmentId() });
        }
      }
      return next;
    });
  }, []);

  // 自适应调整输入框高度（保持克制优雅，最高不超过 176px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 52), 176);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  // ========== A. 识别 `/` 原生斜杠命令菜单 ==========
  const slashMatches = useMemo(() => {
    if (!value.startsWith('/') || value.includes('\n') || value.includes(' ')) {
      return [];
    }
    const query = value.slice(1).toLowerCase();
    return commands.filter((c) => c.name.toLowerCase().includes(query)).slice(0, 8);
  }, [value, commands]);

  // ========== B. 识别光标前的 `@` 工作区文件引用请求 ==========
  const activeAtToken = useMemo(() => {
    const safePos = Math.min(Math.max(cursorPos, 0), value.length);
    const beforeCursor = value.slice(0, safePos);
    // 匹配行首或空白符之后的 `@xxx`
    const match = /(?:^|[\s\n])@([^\s@]*)$/.exec(beforeCursor);
    if (!match) return null;
    const query = match[1];
    const tokenStart = safePos - query.length - 1; // `@` 符号所在的精确下标
    const rawKey = `${tokenStart}:${query}`;
    if (dismissedAtToken === rawKey) return null;
    return {
      query,
      tokenStart,
      tokenEnd: safePos,
      rawKey,
    };
  }, [value, cursorPos, dismissedAtToken]);

  // 当检测到活跃的 `@` 查询词时，异步拉取当前工作区匹配的文件列表
  useEffect(() => {
    if (!activeAtToken) {
      setWorkspaceMatches([]);
      return;
    }

    let cancelled = false;
    const q = activeAtToken.query.trim();
    const api = window.piShell;

    if (api?.listWorkspaceFiles) {
      api
        .listWorkspaceFiles(q)
        .then((list) => {
          if (!cancelled) {
            setWorkspaceMatches((list || []).slice(0, 10));
            setActiveMenuIdx(0);
          }
        })
        .catch(() => {
          if (!cancelled) setWorkspaceMatches([]);
        });
    } else {
      // 浏览器预览模式降级过滤
      const lower = q.toLowerCase();
      const filtered = PREVIEW_WORKSPACE_FILES.filter((p) =>
        p.toLowerCase().includes(lower)
      ).slice(0, 8);
      setWorkspaceMatches(filtered);
      setActiveMenuIdx(0);
    }

    return () => {
      cancelled = true;
    };
  }, [activeAtToken]);

  // 当斜杠菜单列表变化时重置高亮索引
  useEffect(() => {
    setActiveMenuIdx(0);
  }, [slashMatches.length]);

  /** 点选 `@` 菜单中的某个工作区文件：将其转为精致文件胶囊并清理输入框里的 `@查询词` */
  const handlePickWorkspaceFile = (relPath: string) => {
    if (!activeAtToken) return;
    const cleanRel = relPath.replace(/\\/g, '/');
    const baseName = cleanRel.split('/').pop() || cleanRel;

    mergeAttachments([
      {
        id: makeAttachmentId(),
        kind: 'file',
        name: baseName,
        relativePath: cleanRel,
        sizeBytes: 0,
        mimeType: 'text/plain',
      },
    ]);

    const prefix = value.slice(0, activeAtToken.tokenStart);
    const suffix = value.slice(activeAtToken.tokenEnd);
    const nextValue = `${prefix}${suffix}`.replace(/ {2,}/g, ' ');
    onChange(nextValue);
    setWorkspaceMatches([]);

    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(prefix.length, prefix.length);
        setCursorPos(prefix.length);
      }
    });
  };

  /** 点击左下角「@」快捷按钮：在光标处插入 `@` 并立即唤起工作区文件搜索弹层 */
  const handleTriggerAtButton = () => {
    const el = textareaRef.current;
    const pos = el ? el.selectionStart ?? value.length : value.length;
    const before = value.slice(0, pos);
    const after = value.slice(pos);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const inserted = needsSpace ? ' @' : '@';
    const nextValue = `${before}${inserted}${after}`;
    const nextPos = before.length + inserted.length;

    setDismissedAtToken(null);
    onChange(nextValue);
    setCursorPos(nextPos);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  // ========== C. 添加附件（回形针 / 图片按钮 / 粘贴 / 拖拽） ==========

  /** 点击左下角「回形针」添加任意附件 */
  const handlePickNativeAttachments = async () => {
    const api = window.piShell;
    if (api?.pickAttachments) {
      try {
        const picked = await api.pickAttachments();
        mergeAttachments(picked);
        return;
      } catch {
        // 若 IPC 异常则平滑回退到浏览器文件框
      }
    }
    anyFileInputRef.current?.click();
  };

  /** 处理浏览器 `<input type="file">` 选中的文件列表 */
  const handleBrowserFilesSelected = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

    // 若在 Electron 环境内，优先尝试用 getPathForFile + readDroppedFilePaths 拿真实相对/绝对路径
    const api = window.piShell;

    if (api?.readDroppedFilePaths) {
      const diskPaths: string[] = [];
      const memoryOnlyFiles: File[] = [];
      for (const f of arr) {
        const p = api.getPathForFile?.(f) || (f as unknown as { path?: string }).path;
        if (p) {
          diskPaths.push(p);
        } else {
          memoryOnlyFiles.push(f);
        }
      }
      if (diskPaths.length > 0) {
        try {
          const parsed = await api.readDroppedFilePaths(diskPaths);
          mergeAttachments(parsed);
        } catch {
          const fallback = await Promise.all(arr.map(readFileViaBrowser));
          mergeAttachments(fallback);
          return;
        }
      }
      if (memoryOnlyFiles.length > 0) {
        const parsedMem = await Promise.all(memoryOnlyFiles.map(readFileViaBrowser));
        mergeAttachments(parsedMem);
      }
      return;
    }

    const parsedAll = await Promise.all(arr.map(readFileViaBrowser));
    mergeAttachments(parsedAll);
  };

  /** 支持 Ctrl+V 直接粘贴剪贴板截图或复制的文件 */
  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      const parsed = await Promise.all(pastedFiles.map(readFileViaBrowser));
      mergeAttachments(parsed);
    }
  };

  /** 整块输入区拖拽（Drag & Drop）事件处理 */
  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepthRef.current += 1;
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const droppedFiles = e.dataTransfer?.files;
    if (droppedFiles && droppedFiles.length > 0) {
      await handleBrowserFilesSelected(droppedFiles);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  // ========== D. 100% 原生无损编码发送逻辑 ==========
  const hasPayload = value.trim().length > 0 || attachments.length > 0;

  const dispatchMessage = (mode: 'prompt' | 'steer' | 'followUp') => {
    const rawText = value.trim();
    if (!rawText && attachments.length === 0) return;

    // 1. 图片附件 -> 原样放入 Pi RPC 原生 images 数组
    const piImages: PiImageContent[] = attachments
      .filter((a) => a.kind === 'image' && Boolean(a.base64Data))
      .map((a) => ({
        type: 'image',
        data: a.base64Data!,
        mimeType: a.mimeType || 'image/png',
      }));

    // 2. 文件附件 -> 绝不硬塞大段文件内容爆上下文！拼接清爽规范的原生路径提示头，让 Pi 按需调 read 工具读取
    const fileItems = attachments.filter((a) => a.kind === 'file');
    let finalMessage = rawText;

    if (fileItems.length > 0) {
      const pathLines = fileItems.map((f) => `- ${resolveAttachmentPromptPath(f)}`).join('\n');
      const userBody = rawText || '请查看上述附加文件。';
      finalMessage = `Attached files in workspace (read as needed):\n${pathLines}\n\n${userBody}`;
    } else if (!finalMessage && piImages.length > 0) {
      finalMessage = '请查看附图。';
    }

    // 清空输入框与已挂载附件
    onChange('');
    setAttachments([]);
    setWorkspaceMatches([]);

    if (mode === 'steer') {
      onSendSteer(finalMessage, piImages);
    } else if (mode === 'followUp') {
      onSendFollowUp(finalMessage, piImages);
    } else {
      onSendPrompt(finalMessage, piImages);
    }
  };

  // 键盘快捷键：支持 `@` 文件菜单与 `/` 命令菜单上下选择，Enter 发送（Shift+Enter 换行），Esc 停止或收起弹层
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 1. 若 `@` 工作区文件菜单正打开
    if (activeAtToken && workspaceMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveMenuIdx((i) => (i + 1) % workspaceMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveMenuIdx((i) => (i - 1 + workspaceMatches.length) % workspaceMatches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = workspaceMatches[activeMenuIdx] || workspaceMatches[0];
        if (chosen) handlePickWorkspaceFile(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedAtToken(activeAtToken.rawKey);
        return;
      }
    }

    // 2. 若 `/` 原生命令菜单正打开
    if (slashMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveMenuIdx((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveMenuIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const cmd = slashMatches[activeMenuIdx] || slashMatches[0];
        if (cmd) onChange(`/${cmd.name} `);
        return;
      }
    }

    // 3. 常规发送与运行中停止快捷键
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!connected || !hasPayload) return;
      dispatchMessage(isStreaming ? 'steer' : 'prompt');
    } else if (e.key === 'Escape' && isStreaming) {
      e.preventDefault();
      onAbort();
    }
  };

  const hasQueue = steeringQueue.length > 0 || followUpQueue.length > 0;
  const imageAttachments = attachments.filter((a) => a.kind === 'image');
  const fileAttachments = attachments.filter((a) => a.kind === 'file');

  return (
    <div className="shrink-0 px-6 pb-4 pt-2 bg-white">
      <div className="max-w-3xl mx-auto space-y-2 relative">
        {/* 1. 扩展挂载在输入框上方的 Widget（aboveEditor） */}
        {aboveWidgets.map((w) => (
          <div
            key={w.key}
            className="px-3.5 py-2 rounded-xl bg-[#F8F8F6] border border-[#E6E6E2] font-mono text-[11px] text-[#57585A] whitespace-pre-wrap"
          >
            {w.lines.join('\n')}
          </div>
        ))}

        {/* 2. 当前运行中的 Steer / FollowUp 待执行队列展示 */}
        {hasQueue && (
          <div className="px-3.5 py-2.5 rounded-xl bg-[#FAF9F7] border border-[#E6E6E2] space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-[11px] text-[#787774]">
              <span>等待送达 Pi 的消息队列</span>
              <button
                type="button"
                onClick={onClearQueue}
                className="inline-flex items-center gap-1 hover:text-red-600 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                清空队列
              </button>
            </div>
            {steeringQueue.map((q, i) => (
              <div key={`s-${i}`} className="flex items-center gap-2 text-[#18181B]">
                <span className="px-1.5 py-0.5 rounded-md bg-blue-100/80 text-blue-800 text-[10px] font-medium shrink-0">
                  Steer 纠偏
                </span>
                <span className="truncate">{q}</span>
              </div>
            ))}
            {followUpQueue.map((q, i) => (
              <div key={`f-${i}`} className="flex items-center gap-2 text-[#18181B]">
                <span className="px-1.5 py-0.5 rounded-md bg-[#EAEAE6] text-[#3F3F46] text-[10px] font-medium shrink-0">
                  FollowUp 排队
                </span>
                <span className="truncate">{q}</span>
              </div>
            ))}
          </div>
        )}

        {/* 3. `@` 工作区文件快速搜索菜单 */}
        {activeAtToken && workspaceMatches.length > 0 && (
          <div className="pi-popover-enter absolute bottom-full left-0 right-0 mb-2 rounded-xl bg-white border border-[#E4E4E0] shadow-xl overflow-hidden z-30">
            <div className="px-3.5 py-1.5 border-b border-[#EFEFED] bg-[#FAF9F7] text-[10.5px] text-[#787774] flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <FolderSearch className="w-3.5 h-3.5 text-[#57585A]" />
                引用当前工作区文件（按 ↑↓ 选择，Enter 添加为原生附件胶囊）
              </span>
              <span className="font-mono text-[10px] text-[#9B9A97]">Esc 关闭</span>
            </div>
            <div className="max-h-52 overflow-y-auto py-1">
              {workspaceMatches.map((relPath, idx) => {
                const isSelected = idx === activeMenuIdx;
                const cleanPath = relPath.replace(/\\/g, '/');
                const fileName = cleanPath.split('/').pop() || cleanPath;
                return (
                  <button
                    key={relPath}
                    type="button"
                    onMouseEnter={() => setActiveMenuIdx(idx)}
                    onClick={() => handlePickWorkspaceFile(relPath)}
                    className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                      isSelected ? 'bg-[#F3F3F0] text-[#18181B]' : 'text-[#3F3F46] hover:bg-[#F8F8F6]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isCodeFileName(fileName) ? (
                        <FileCode2 className="w-3.5 h-3.5 text-[#52525B] shrink-0" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-[#787774] shrink-0" />
                      )}
                      <span className="text-xs font-medium truncate">{fileName}</span>
                    </div>
                    <span className="font-mono text-[11px] text-[#8E8E93] truncate">
                      {cleanPath}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 4. `/` 原生命令与 Skills 候选弹层 */}
        {!activeAtToken && slashMatches.length > 0 && (
          <div className="pi-popover-enter absolute bottom-full left-0 right-0 mb-2 rounded-xl bg-white border border-[#E4E4E0] shadow-xl overflow-hidden z-30">
            <div className="px-3.5 py-1.5 border-b border-[#EFEFED] bg-[#FAF9F7] text-[10.5px] text-[#787774] flex items-center justify-between">
              <span className="inline-flex items-center gap-1">
                <Slash className="w-3 h-3" />
                Pi 原生命令 / Skills / 扩展指令
              </span>
              <span className="font-mono text-[10px] text-[#9B9A97]">Tab 补全</span>
            </div>
            <div className="max-h-52 overflow-y-auto divide-y divide-[#F5F5F2]">
              {slashMatches.map((cmd, idx) => (
                <button
                  key={cmd.name}
                  type="button"
                  onMouseEnter={() => setActiveMenuIdx(idx)}
                  onClick={() => onChange(`/${cmd.name} `)}
                  className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    idx === activeMenuIdx ? 'bg-[#F3F3F0]' : 'hover:bg-[#F8F8F6]'
                  }`}
                >
                  <span className="font-mono text-xs font-medium text-[#18181B]">
                    /{cmd.name}
                  </span>
                  <span className="text-[11px] text-[#787774] truncate">
                    {cmd.description || cmd.source || ''}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 5. 主输入卡片容器（支持整块区域文件与图片拖拽） */}
        <div
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative rounded-2xl border bg-white transition-all ${
            isDragging
              ? 'border-[#18181B] ring-3 ring-[#18181B]/8 shadow-md'
              : isStreaming
                ? 'border-blue-300/90 shadow-xs'
                : 'border-[#DFDFDB] focus-within:border-[#18181B]/65 focus-within:shadow-sm shadow-2xs'
          }`}
        >
          {/* 拖入文件时的优雅虚线高亮覆盖提示层 */}
          {isDragging && (
            <div className="pointer-events-none absolute inset-1.5 z-20 rounded-xl border-2 border-dashed border-[#18181B]/35 bg-[#FAF9F7]/95 backdrop-blur-[2px] flex items-center justify-center gap-2 text-xs font-medium text-[#18181B]">
              <Upload className="w-4 h-4 text-[#18181B]" />
              <span>松开以添加文件或图片附件</span>
            </div>
          )}

          {/* 精致的附件预览条（图片圆角缩略图 + 文件信息胶囊） */}
          {attachments.length > 0 && (
            <div className="px-3.5 pt-3 pb-1 flex flex-wrap items-center gap-2">
              {/* 图片缩略图组 */}
              {imageAttachments.map((img) => (
                <div
                  key={img.id}
                  className="relative group w-14 h-14 rounded-xl border border-[#E5E5E2] overflow-hidden bg-[#F8F8F6] shadow-2xs shrink-0"
                  title={`${img.name}${img.sizeBytes ? ` (${formatFileSize(img.sizeBytes)})` : ''}`}
                >
                  {img.base64Data && (
                    <img
                      src={`data:${img.mimeType};base64,${img.base64Data}`}
                      alt={img.name}
                      className="w-full h-full object-cover"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => removeAttachment(img.id)}
                    className="absolute top-1 right-1 p-0.5 rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    title="移除此图片"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}

              {/* 文件附件胶囊组 */}
              {fileAttachments.map((file) => {
                const sizeText = formatFileSize(file.sizeBytes);
                const relHint = file.relativePath?.replace(/\\/g, '/');
                const showRelSubtitle = relHint && relHint !== file.name;
                const tooltipParts = [
                  file.filePath || relHint || file.name,
                  sizeText ? `大小：${sizeText}` : '工作区文件引用（由 Pi 原生 read 按需读取）',
                  file.textPreview ? `\n预览：\n${file.textPreview}` : '',
                ].filter(Boolean);

                return (
                  <div
                    key={file.id}
                    title={tooltipParts.join('\n')}
                    className="group inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-xl bg-[#F7F7F5] hover:bg-[#F2F2EE] border border-[#E6E6E2] transition-colors max-w-[250px]"
                  >
                    <div className="w-6 h-6 rounded-lg bg-white border border-[#EAEAE6] flex items-center justify-center shrink-0">
                      {isCodeFileName(file.name) ? (
                        <FileCode2 className="w-3.5 h-3.5 text-[#3F3F46]" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-[#71717A]" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-[#18181B] truncate">
                          {file.name}
                        </span>
                        <span className="text-[10px] text-[#8E8E93] shrink-0 tabular-nums">
                          {sizeText || '引用'}
                        </span>
                      </div>
                      {showRelSubtitle && (
                        <div className="text-[10px] font-mono text-[#8E8E93] truncate">
                          {relHint}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => removeAttachment(file.id)}
                      className="p-1 rounded-lg text-[#8E8E93] hover:text-[#18181B] hover:bg-[#E5E5E0] transition-colors cursor-pointer shrink-0"
                      title="移除此文件附件"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* 多行自适应文本输入区 */}
          <textarea
            ref={textareaRef}
            rows={2}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
            }}
            onSelect={(e) => {
              const target = e.target as HTMLTextAreaElement;
              setCursorPos(target.selectionStart ?? 0);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isStreaming
                ? 'Pi 正在执行中… 输入补充指令可随时 Steer 纠偏或 FollowUp 排队（Esc 停止）'
                : '向 Pi 发送任务… 输入 @ 引用工作区文件，/ 呼出命令，支持拖拽文件或 Ctrl+V 粘贴截图'
            }
            className="w-full px-4 pt-3 pb-1.5 text-[13.5px] leading-relaxed text-[#18181B] placeholder:text-[#9B9A97] bg-transparent resize-none focus:outline-none max-h-44"
          />

          {/* 底部工具入口与发送控制栏 */}
          <div className="px-3 pb-2.5 pt-1 flex items-center justify-between gap-2">
            {/* 左下角：回形针添加附件 + 添加图片 + @ 工作区引用 */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handlePickNativeAttachments()}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs text-[#64666A] hover:bg-[#F3F3F0] hover:text-[#18181B] transition-colors cursor-pointer"
                title="添加本地代码、文档或图片附件（也可直接拖拽文件到输入框）"
              >
                <Paperclip className="w-3.5 h-3.5" />
                <span>附件</span>
              </button>

              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs text-[#64666A] hover:bg-[#F3F3F0] hover:text-[#18181B] transition-colors cursor-pointer"
                title="添加本地图片（同样支持直接 Ctrl+V 粘贴截图）"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>图片</span>
              </button>

              <button
                type="button"
                onClick={handleTriggerAtButton}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs text-[#64666A] hover:bg-[#F3F3F0] hover:text-[#18181B] transition-colors cursor-pointer"
                title="快速搜索并引用当前工作区文件 (@)"
              >
                <AtSign className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">文件</span>
              </button>

              {/* 浏览器降级或通用文件多选隐藏 input */}
              <input
                ref={anyFileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void handleBrowserFilesSelected(e.target.files);
                  e.target.value = '';
                }}
              />

              {/* 纯图片多选隐藏 input */}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void handleBrowserFilesSelected(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            {/* 右下角：空闲态=发送；流式运行态=Steer 纠偏 + FollowUp 排队 + 停止 */}
            <div className="flex items-center gap-1.5">
              {isStreaming ? (
                <>
                  <button
                    type="button"
                    disabled={!connected || !hasPayload}
                    onClick={() => dispatchMessage('steer')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 transition-colors cursor-pointer"
                    title="Steer：等当前工具跑完立即纠正方向"
                  >
                    <CornerDownRight className="w-3.5 h-3.5" />
                    Steer 纠偏
                  </button>
                  <button
                    type="button"
                    disabled={!connected || !hasPayload}
                    onClick={() => dispatchMessage('followUp')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DCDCD8] bg-white text-xs font-medium text-[#18181B] hover:bg-[#F6F6F4] disabled:opacity-40 transition-colors cursor-pointer"
                    title="FollowUp：等本轮任务彻底完成后自动接着做"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    FollowUp 排队
                  </button>
                  <button
                    type="button"
                    onClick={onAbort}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 transition-colors cursor-pointer"
                    title="中止当前运行（Esc）"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    停止
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!connected || !hasPayload}
                  onClick={() => dispatchMessage('prompt')}
                  className="inline-flex items-center gap-1.5 h-7 px-3 rounded-xl bg-[#18181B] text-white text-xs font-medium hover:bg-[#27272A] disabled:bg-[#E4E4E0] disabled:text-[#9B9A97] transition-all cursor-pointer shadow-2xs"
                  title={connected ? '发送消息（Enter）' : '等待连接原生 Pi RPC 内核'}
                >
                  <ArrowUp className="w-3.5 h-3.5 stroke-[2.25]" />
                  <span>发送</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 6. 扩展挂载在输入框下方的 Widget（belowEditor） */}
        {belowWidgets.map((w) => (
          <div
            key={w.key}
            className="px-3.5 py-2 rounded-xl bg-[#F8F8F6] border border-[#E6E6E2] font-mono text-[11px] text-[#57585A] whitespace-pre-wrap"
          >
            {w.lines.join('\n')}
          </div>
        ))}
      </div>
    </div>
  );
};
