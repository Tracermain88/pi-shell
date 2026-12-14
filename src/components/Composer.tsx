/**
 * ============================================================
 * 【模块说明】Antigravity 2.0 同款内聚型对话框（src/components/Composer.tsx）
 * 【核心设计规范】
 *   1. 消灭底部独立状态栏，将附件、@工作区引用、模型选择、思考强度、上下文水位百分比与圆形发送按钮
 *      全部优雅内聚进圆润输入容器（rounded-2xl bg-[#F8F9FA] focus-within:bg-white）底部工具行。
 *   2. 同时适配两种布局姿态（variant）：
 *      - 'centered'：空对话首屏居中展示，浮层自然向下展开；
 *      - 'bottom'：对话进行中沉底展示，浮层自动向上展开避免遮挡。
 *   3. 100% 尊重 Pi 原生能力的无损附件策略：
 *      - 图片原样放入 Pi RPC 原生 images 数组；
 *      - 代码/文档文件仅拼接清爽路径头交由 Pi 原生 read 工具按需读取，绝不硬塞大文本撑爆上下文。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ClipboardCheck,
  FileCode2,
  FileText,
  FolderSearch,
  Paperclip,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Slash,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type {
  ComposerAttachment,
  PiAgentMessage,
  PiImageContent,
  PiModel,
  PiSessionStats,
  PiSlashCommand,
  PiThinkingLevel,
  TurnPerformanceMetrics,
} from '../types/pi';
import { ContextTelemetryPopover } from './ContextTelemetryPopover';

export interface ComposerProps {
  /** 布局姿态：空会话居中 ('centered') 或 对话中沉底 ('bottom') */
  variant?: 'centered' | 'bottom';
  /** 受控输入文本（便于扩展 set_editor_text 预填内容） */
  value: string;
  onChange: (next: string) => void;
  /** 当前是否处于流式生成或工具执行中 */
  isStreaming: boolean;
  /** 是否正在执行原生 `!` / `!!` 快捷终端命令 */
  isRunningBash?: boolean;
  /** 是否正在执行 /compact 上下文压缩 */
  isCompacting?: boolean;
  /** 后台 Pi RPC 是否已连接 */
  connected: boolean;
  /** 当前活动模型 */
  activeModel?: PiModel;
  /** 可用模型列表 */
  models: PiModel[];
  /** 当前思考深度等级 */
  thinkingLevel: PiThinkingLevel;
  /** 可用思考深度等级列表 */
  thinkingLevels: PiThinkingLevel[];
  /** 会话 Token 与上下文窗口统计 */
  sessionStats: PiSessionStats | null;
  /** 实时计算的输出速度与缓存命中率 */
  perfMetrics: TurnPerformanceMetrics;
  /** 当前会话消息（供遥测浮卡展示上下文构成） */
  messages: PiAgentMessage[];
  /** 原生斜杠命令与 Skills 列表 */
  commands: PiSlashCommand[];
  /** 运行中待执行队列 */
  steeringQueue: string[];
  followUpQueue: string[];
  /** 扩展动态状态与编辑器挂件（无数据时零 DOM 占用） */
  extensionStatuses?: Record<string, string>;
  aboveWidgets: Array<{ key: string; lines: string[] }>;
  belowWidgets: Array<{ key: string; lines: string[] }>;
  /** 消息与控制回调 */
  onSendPrompt: (message: string, images: PiImageContent[]) => void;
  onSendSteer: (message: string, images: PiImageContent[]) => void;
  onSendFollowUp: (message: string, images: PiImageContent[]) => void;
  onAbort: () => void;
  onClearQueue: () => void;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: PiThinkingLevel) => void;
  onCompact: () => void;
  onOpenModelSettings: () => void;
  /** 一键联网刷新最新模型目录（触发 Pi 原生 pi update --models） */
  onRefreshModels?: () => Promise<void> | void;
  /** 执行桌面壳子映射到原生 RPC 的高频内置斜杠命令（/new /compact /name /tree /clone /export /copy /settings） */
  onRunBuiltinSlash?: (cmdName: string, argText: string) => void;
  /** 执行 Pi 官方原生 `!` / `!!` 快捷终端命令（直连 RPC `bash` 指令） */
  onRunUserBash?: (command: string, excludeFromContext: boolean) => void;
  /** 中断正在运行的 `!` / `!!` 终端命令（直连 RPC `abort_bash` 指令） */
  onAbortBash?: () => void;
  /** 当前会话/工作区唯一键（切会话或切工作区时自动清空待发送附件，防跨项目误发） */
  sessionScopeKey?: string;
  /** Pi 原生安全护栏与只读规划模式（由 safety-and-plan.ts 扩展驱动） */
  safetyMode?: 'auto' | 'guard' | 'plan';
  /** 切换安全与规划模式回调（通过 /mode auto|guard|plan 0 Token 生效） */
  onSelectSafetyMode?: (mode: 'auto' | 'guard' | 'plan') => void;
  /** 点击已添加的文件附件直接在右侧预览 */
  onPreviewFile?: (filePath: string) => void;
}

/**
 * 对应 Pi 官方 docs/slash-commands.md 的 8 个高频原生客户端快捷命令
 * （Pi 在 RPC 模式下 get_commands 仅返回扩展/Skills，此处把官方高频控制指令无缝补全到 / 菜单）
 */
const BUILTIN_RPC_SLASH_COMMANDS: PiSlashCommand[] = [
  { name: 'new', description: '开始一段全新对话', source: 'builtin' },
  { name: 'compact', description: '压缩当前上下文，可后接压缩重点', source: 'builtin' },
  { name: 'name', description: '重命名当前会话（如 /name 重构登录）', source: 'builtin' },
  { name: 'tree', description: '展开或收起原生会话分支树', source: 'builtin' },
  { name: 'clone', description: '克隆当前活跃分支为新会话', source: 'builtin' },
  { name: 'export', description: '导出当前会话为 HTML 文件', source: 'builtin' },
  { name: 'copy', description: '复制最后一条 AI 回复内容', source: 'builtin' },
  { name: 'settings', description: '打开模型账号与软件更新设置', source: 'builtin' },
];

const BUILTIN_SLASH_NAME_SET = new Set(BUILTIN_RPC_SLASH_COMMANDS.map((c) => c.name));
/** 无需额外参数、点选即可直接触发执行的快捷斜杠命令 */
const INSTANT_BUILTIN_SLASH_SET = new Set(['new', 'tree', 'clone', 'export', 'copy', 'settings']);

/** 浏览器纯视觉预览态下的工作区示例文件列表，确保 @ 搜索在无 Electron 时同样可用 */
const PREVIEW_WORKSPACE_FILES: string[] = [
  'src/App.tsx',
  'src/components/TopHeader.tsx',
  'src/components/Composer.tsx',
  'src/components/SettingsModal.tsx',
  'src/components/MessageList.tsx',
  'src/components/SessionSidebar.tsx',
  'src/types/pi.ts',
  'electron/main.ts',
  'electron/piRpcBridge.ts',
  'package.json',
];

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

/** 格式化文件字节体积 */
function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isCodeFileName(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  return CODE_EXTENSIONS.has(ext);
}

/** 挑选发送给 Pi 的清爽文件路径标识（工作区内优先相对路径） */
function resolveAttachmentPromptPath(item: ComposerAttachment): string {
  const normalizedRel = item.relativePath?.replace(/\\/g, '/').trim();
  if (normalizedRel && !normalizedRel.startsWith('..')) {
    return normalizedRel;
  }
  return item.filePath || normalizedRel || item.name;
}

function makeAttachmentId(): string {
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 将思考强度枚举格式化为首字母大写的清爽标签（如 Off / Medium / High） */
function formatThinkingLabel(level: PiThinkingLevel): string {
  if (!level) return 'Off';
  if (level === 'xhigh') return 'XHigh';
  return level.charAt(0).toUpperCase() + level.slice(1);
}

/** 浏览器端兜底读取 File 为 ComposerAttachment */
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
          name: file.name || 'image.png',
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

/** 将上下文窗口 Token 数格式化为清爽紧凑徽标（如 1M / 200K / 128K） */
function formatContextWindowBadge(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}K`;
  }
  return String(tokens);
}

export const Composer: React.FC<ComposerProps> = ({
  variant = 'bottom',
  value,
  onChange,
  isStreaming,
  isRunningBash = false,
  isCompacting = false,
  connected,
  activeModel,
  models,
  thinkingLevel,
  thinkingLevels,
  sessionStats,
  perfMetrics,
  messages,
  commands,
  steeringQueue,
  followUpQueue,
  extensionStatuses,
  aboveWidgets,
  belowWidgets,
  onSendPrompt,
  onSendSteer,
  onSendFollowUp,
  onAbort,
  onClearQueue,
  onSelectModel,
  onSelectThinking,
  onCompact,
  onOpenModelSettings,
  onRefreshModels,
  onRunBuiltinSlash,
  onRunUserBash,
  onAbortBash,
  sessionScopeKey,
  safetyMode = 'auto',
  onSelectSafetyMode,
  onPreviewFile,
}) => {
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);

  // 切换会话或工作区时清空未发送附件，防止把上个项目的文件误带到新项目
  useEffect(() => {
    setAttachments([]);
  }, [sessionScopeKey]);

  // 光标追踪与 @ / 斜杠弹层状态
  const [cursorPos, setCursorPos] = useState<number>(0);
  const [dismissedAtToken, setDismissedAtToken] = useState<string | null>(null);
  const [workspaceMatches, setWorkspaceMatches] = useState<string[]>([]);
  const [activeMenuIdx, setActiveMenuIdx] = useState<number>(0);

  // 底部内聚微下拉菜单开关（'model' | 'thinking' | 'mode' | null）
  const [openDropdown, setOpenDropdown] = useState<'model' | 'thinking' | 'mode' | null>(null);
  const [modelSearch, setModelSearch] = useState('');
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const anyFileInputRef = useRef<HTMLInputElement>(null);
  const dropdownHostRef = useRef<HTMLDivElement>(null);

  // 兜底监听全局拖拽结束与窗口失焦，彻底杜绝文件拖拽半途离开窗口导致虚线蒙层卡死
  useEffect(() => {
    if (!isDragging) return;
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setIsDragging(false);
    };
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('drop', resetDrag);
    window.addEventListener('blur', resetDrag);
    return () => {
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('drop', resetDrag);
      window.removeEventListener('blur', resetDrag);
    };
  }, [isDragging]);

  // 点击外部自动收起模型/思考微下拉菜单
  useEffect(() => {
    if (!openDropdown) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownHostRef.current && !dropdownHostRef.current.contains(e.target as Node)) {
        setOpenDropdown(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [openDropdown]);

  /** 安全去重合并附件列表 */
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

  // 自适应调整输入框高度（单行起步清爽克制，最高不超过 180px）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const minH = variant === 'centered' ? 52 : 44;
    const nextHeight = Math.min(Math.max(el.scrollHeight, minH), 180);
    el.style.height = `${nextHeight}px`;
  }, [value, variant]);

  // ========== A. `/` 斜杠命令匹配（合并 Pi get_commands 扩展/Skills + 8 个官方高频原生控制命令） ==========
  const allSlashCommands = useMemo(() => {
    const merged: PiSlashCommand[] = [];
    const seen = new Set<string>();
    // 优先展示 Pi 原生扩展与 Skills 命令（如 /mcp、/llama、/skill:xxx）
    for (const c of commands) {
      const cleanName = c.name.replace(/^\/+/, '');
      if (!seen.has(cleanName)) {
        seen.add(cleanName);
        merged.push({ ...c, name: cleanName });
      }
    }
    // 补充 Pi 官方 docs/slash-commands.md 中高频且直接对应 RPC 的快捷命令
    for (const b of BUILTIN_RPC_SLASH_COMMANDS) {
      if (!seen.has(b.name)) {
        seen.add(b.name);
        merged.push(b);
      }
    }
    return merged;
  }, [commands]);

  // 已注册的原生扩展斜杠命令名集合（流式期间发送 /mode 等扩展命令须走 prompt 触发 Pi 即时扩展拦截，而非 steer 插话）
  const extensionSlashNameSet = useMemo(() => {
    const set = new Set<string>(['mode']);
    for (const c of commands) {
      if (c.source === 'extension' && c.name) {
        set.add(c.name.toLowerCase());
      }
    }
    return set;
  }, [commands]);

  const slashMatches = useMemo(() => {
    if (!value.startsWith('/') || value.includes('\n') || value.includes(' ')) {
      return [];
    }
    const query = value.slice(1).toLowerCase();
    return allSlashCommands.filter((c) => c.name.toLowerCase().includes(query)).slice(0, 10);
  }, [value, allSlashCommands]);

  /** 点击或键盘确认一条斜杠命令候选 */
  const handleSelectSlashCommand = (cmd: PiSlashCommand) => {
    if (cmd.source === 'builtin' && INSTANT_BUILTIN_SLASH_SET.has(cmd.name) && onRunBuiltinSlash) {
      onChange('');
      onRunBuiltinSlash(cmd.name, '');
      return;
    }
    onChange(`/${cmd.name} `);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  // ========== B. `@` 工作区文件检索 ==========
  const activeAtToken = useMemo(() => {
    const safePos = Math.min(Math.max(cursorPos, 0), value.length);
    const beforeCursor = value.slice(0, safePos);
    const match = /(?:^|[\s\n])@([^\s@]*)$/.exec(beforeCursor);
    if (!match) return null;
    const query = match[1];
    const tokenStart = safePos - query.length - 1;
    const rawKey = `${tokenStart}:${query}`;
    if (dismissedAtToken === rawKey) return null;
    return {
      query,
      tokenStart,
      tokenEnd: safePos,
      rawKey,
    };
  }, [value, cursorPos, dismissedAtToken]);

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

  useEffect(() => {
    setActiveMenuIdx(0);
  }, [slashMatches.length]);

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

  // ========== C. 添加附件（回形针 / 粘贴 / 拖拽） ==========
  const handlePickNativeAttachments = async () => {
    const api = window.piShell;
    if (api?.pickAttachments) {
      try {
        const picked = await api.pickAttachments();
        mergeAttachments(picked);
        return;
      } catch {
        // 回退浏览器选择器
      }
    }
    anyFileInputRef.current?.click();
  };

  const handleBrowserFilesSelected = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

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

  const handlePastePayload = useCallback(
    async (
      dt: DataTransfer | null,
      preventDefault: () => void,
      options?: { focusTextarea?: boolean }
    ) => {
      if (!dt) return;
      const plainText = dt.getData('text/plain') || '';
      const rawFiles: File[] = [];
      if (dt.files && dt.files.length > 0) {
        rawFiles.push(...Array.from(dt.files));
      } else if (dt.items) {
        for (const item of Array.from(dt.items)) {
          if (item.kind === 'file') {
            const f = item.getAsFile();
            if (f) rawFiles.push(f);
          }
        }
      }

      const api = window.piShell;
      const hasNonImageFile =
        rawFiles.some((f) => !f.type.startsWith('image/')) ||
        Array.from(dt.items || []).some((it) => it.kind === 'file' && !it.type.startsWith('image/'));
      const hasRealFilePath = rawFiles.some((f) =>
        Boolean(api?.getPathForFile?.(f) || api?.getFilePath?.(f) || (f as unknown as { path?: string }).path)
      );
      const hasFilesType = Array.from(dt.types || []).includes('Files');

      // 若剪贴板携带普通/富文本文字（如从 Word/Excel/网页复制文字顺带附带图片预览）且无真实磁盘文件，优先走常规文字粘贴
      if (plainText && !hasNonImageFile && !hasRealFilePath) {
        return;
      }

      // 既无文字也无 Electron 桥也无浏览器文件时直接忽略
      if (!plainText && !hasFilesType && rawFiles.length === 0 && !api?.readClipboardAttachments) {
        return;
      }

      // 命中文件/多文件/文件夹/纯截图粘贴：同步阻止默认行为
      if (hasFilesType || rawFiles.length > 0 || (!plainText && api?.readClipboardAttachments)) {
        preventDefault();
      }

      // 1. Electron 桌面端优先通过主进程读取完整剪贴板（100% 支持资源管理器 Ctrl+C 多选文件、文件夹、中文路径及截图）
      if (api?.readClipboardAttachments) {
        try {
          const nativeAttachments = await api.readClipboardAttachments();
          if (nativeAttachments.length > 0) {
            mergeAttachments(nativeAttachments);
            if (options?.focusTextarea) {
              textareaRef.current?.focus();
            }
            return;
          }
        } catch {
          // 失败时回退到渲染进程 DataTransfer 解析
        }
      }

      // 2. 回退：解析浏览器 clipboardData 中的全部文件/图片（不再局限于 image/*）
      if (rawFiles.length > 0) {
        await handleBrowserFilesSelected(rawFiles);
        if (options?.focusTextarea) {
          textareaRef.current?.focus();
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    await handlePastePayload(e.clipboardData, () => e.preventDefault());
  };

  // 全局对话区快捷粘贴兜底：即使焦点不在输入框内，在主界面直接 Ctrl+V 粘贴文件或截图也能立刻添加附件并聚焦输入框
  useEffect(() => {
    const onWindowPaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.tagName === 'WEBVIEW' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      void handlePastePayload(e.clipboardData, () => e.preventDefault(), { focusTextarea: true });
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [handlePastePayload]);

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

  // ========== D. 原生无损发送逻辑 ==========
  const hasPayload = value.trim().length > 0 || attachments.length > 0;
  const userBashDraft = useMemo(() => {
    if (attachments.length > 0 || isStreaming || isRunningBash) return null;
    const trimmed = value.trimStart();
    if (!trimmed.startsWith('!')) return null;
    const excludeFromContext = trimmed.startsWith('!!');
    const command = (excludeFromContext ? trimmed.slice(2) : trimmed.slice(1)).trim();
    return { excludeFromContext, command };
  }, [value, attachments.length, isStreaming, isRunningBash]);

  const dispatchMessage = (mode: 'prompt' | 'steer' | 'followUp') => {
    const rawText = value.trim();
    if (!rawText && attachments.length === 0) return;

    // 0. 拦截并执行 Pi 原生 `!` / `!!` 快捷终端命令（直连官方 RPC `bash` 指令）
    if (mode === 'prompt' && userBashDraft && onRunUserBash) {
      if (!userBashDraft.command) return;
      onChange('');
      setWorkspaceMatches([]);
      onRunUserBash(userBashDraft.command, userBashDraft.excludeFromContext);
      return;
    }

    // 拦截并执行 8 个客户端内置快捷斜杠命令（映射到原生 Pi RPC 指令，绝不把 /new 当聊天发给模型）
    if (rawText.startsWith('/') && attachments.length === 0 && onRunBuiltinSlash) {
      const match = /^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(rawText);
      if (match && BUILTIN_SLASH_NAME_SET.has(match[1].toLowerCase())) {
        const cmdName = match[1].toLowerCase();
        const argText = (match[2] || '').trim();
        onChange('');
        onRunBuiltinSlash(cmdName, argText);
        return;
      }
    }

    const piImages: PiImageContent[] = attachments
      .filter((a) => a.kind === 'image' && Boolean(a.base64Data))
      .map((a) => ({
        type: 'image',
        data: a.base64Data!,
        mimeType: a.mimeType || 'image/png',
      }));

    const fileItems = attachments.filter((a) => a.kind === 'file');
    let finalMessage = rawText;

    if (fileItems.length > 0) {
      const pathLines = fileItems.map((f) => `- ${resolveAttachmentPromptPath(f)}`).join('\n');
      const userBody = rawText || '请查看上述附加文件。';
      finalMessage = `Attached files in workspace (read as needed):\n${pathLines}\n\n${userBody}`;
    } else if (!finalMessage && piImages.length > 0) {
      finalMessage = '请查看附图。';
    }

    onChange('');
    setAttachments([]);
    setWorkspaceMatches([]);

    // 若无附件且命中已注册的扩展斜杠命令（如 /mode plan），即使处于流式推理中也必须走 onSendPrompt 交由 Pi 扩展命令即时拦截处理
    const extSlashMatch =
      attachments.length === 0 && rawText.startsWith('/')
        ? /^\/([a-zA-Z0-9:_-]+)(?:\s|$)/.exec(rawText)
        : null;
    if (extSlashMatch && extensionSlashNameSet.has(extSlashMatch[1].toLowerCase())) {
      onSendPrompt(finalMessage, piImages);
      return;
    }

    if (mode === 'steer') {
      onSendSteer(finalMessage, piImages);
    } else if (mode === 'followUp') {
      onSendFollowUp(finalMessage, piImages);
    } else {
      onSendPrompt(finalMessage, piImages);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 中文/日文等 IME 输入法选词确认期间按回车，绝不误触发发送或补全！
    if (e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }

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
        if (cmd) handleSelectSlashCommand(cmd);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        const trimmedVal = value.trim();
        const exact = slashMatches.find(
          (c) => `/${c.name.toLowerCase()}` === trimmedVal.toLowerCase()
        );
        const target = exact || slashMatches[activeMenuIdx] || slashMatches[0];
        if (target) {
          if (target.source === 'builtin' && INSTANT_BUILTIN_SLASH_SET.has(target.name)) {
            e.preventDefault();
            handleSelectSlashCommand(target);
            return;
          }
          // 当前输入尚未完整匹配高亮命令名（例如敲了 `/m` 高亮 `/mode`）时按 Enter 自动补全，绝不把半截前缀发给 AI
          if (!exact) {
            e.preventDefault();
            handleSelectSlashCommand(target);
            return;
          }
        }
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!connected || !hasPayload || isRunningBash) return;
      dispatchMessage(isStreaming ? 'steer' : 'prompt');
    } else if (e.key === 'Escape' && isRunningBash && onAbortBash) {
      e.preventDefault();
      onAbortBash();
    } else if (e.key === 'Escape' && isStreaming) {
      e.preventDefault();
      onAbort();
    }
  };

  // 计算当前模型展示文案（优先显示清晰可读的版本名称如 DeepSeek V4.1 Flash，而非晦涩短 ID）
  const currentModelObj = useMemo(() => {
    if (activeModel && activeModel.id && activeModel.id !== 'unknown') {
      const matched = models.find(
        (m) => m.provider === activeModel.provider && m.id === activeModel.id
      );
      return matched || activeModel;
    }
    return models[0];
  }, [activeModel, models]);

  const currentModelDisplay = useMemo(() => {
    if (!currentModelObj) return '';
    return currentModelObj.name?.trim() || currentModelObj.id;
  }, [currentModelObj]);

  // 对下拉模型列表按关键词过滤，并在多提供商场景下自动分组清晰展示
  const groupedDropdownModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const filtered = q
      ? models.filter((m) =>
          `${m.name || ''} ${m.id} ${m.provider}`.toLowerCase().includes(q)
        )
      : models;

    const map = new Map<string, PiModel[]>();
    for (const m of filtered) {
      const bucket = map.get(m.provider) || [];
      bucket.push(m);
      map.set(m.provider, bucket);
    }
    return [...map.entries()];
  }, [models, modelSearch]);

  const handleRefreshModelsClick = async () => {
    if (!onRefreshModels || isRefreshingModels) return;
    setIsRefreshingModels(true);
    try {
      await onRefreshModels();
    } finally {
      setIsRefreshingModels(false);
    }
  };

  const effectiveThinkingLevels: PiThinkingLevel[] =
    thinkingLevels.length > 0 ? thinkingLevels : ['off'];

  const hasQueue = steeringQueue.length > 0 || followUpQueue.length > 0;
  const imageAttachments = attachments.filter((a) => a.kind === 'image');
  const fileAttachments = attachments.filter((a) => a.kind === 'file');
  const extStatusEntries = extensionStatuses
    ? Object.entries(extensionStatuses).filter(([k]) => k !== 'pi-shell-mode')
    : [];

  // 弹层弹出方向：沉底时向上弹出避免溢出底边，居中首屏时向下自然展开
  const popoverPositionClass =
    variant === 'centered' ? 'top-full mt-2' : 'bottom-full mb-2';
  const microDropdownPositionClass =
    variant === 'centered' ? 'top-full mt-1.5' : 'bottom-full mb-1.5';

  return (
    <div className="w-full space-y-2 relative">
      {/* 1. 扩展状态胶囊与上方挂载 Widget（平时为空，零空间占用） */}
      {extStatusEntries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          {extStatusEntries.map(([k, text]) => (
            <span
              key={k}
              className="px-2 py-0.5 rounded-md bg-zinc-100 text-[11px] text-zinc-600 truncate max-w-[220px]"
              title={`${k}: ${text}`}
            >
              {text}
            </span>
          ))}
        </div>
      )}

      {aboveWidgets.map((w) => (
        <div
          key={w.key}
          className="px-3.5 py-2 rounded-xl bg-[#F8F9FA] border border-[#ECECEE] font-mono text-[11px] text-zinc-600 whitespace-pre-wrap"
        >
          {w.lines.join('\n')}
        </div>
      ))}

      {/* 2. 运行中的 Steer / FollowUp 待执行队列 */}
      {hasQueue && (
        <div className="px-3.5 py-2 rounded-xl bg-[#F8F9FA] border border-[#ECECEE] space-y-1.5 text-xs">
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>待发送队列</span>
            <button
              type="button"
              onClick={onClearQueue}
              className="inline-flex items-center gap-1 hover:text-red-600 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>清空</span>
            </button>
          </div>
          {steeringQueue.map((q, i) => (
            <div key={`s-${i}`} className="flex items-center gap-2 text-zinc-900">
              <span className="px-1.5 py-0.5 rounded bg-zinc-200/80 text-zinc-800 text-[10px] font-medium shrink-0">
                Steer
              </span>
              <span className="truncate">{q}</span>
            </div>
          ))}
          {followUpQueue.map((q, i) => (
            <div key={`f-${i}`} className="flex items-center gap-2 text-zinc-900">
              <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-600 text-[10px] font-medium shrink-0">
                排队
              </span>
              <span className="truncate">{q}</span>
            </div>
          ))}
        </div>
      )}

      {/* 3. `@` 工作区文件搜索浮层 */}
      {activeAtToken && workspaceMatches.length > 0 && (
        <div
          className={`pi-popover-enter absolute ${popoverPositionClass} left-0 right-0 rounded-xl bg-white border border-zinc-200/90 shadow-lg overflow-hidden z-30`}
        >
          <div className="px-3 py-1.5 border-b border-zinc-100 bg-[#F8F9FA] text-[11px] text-zinc-500 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5">
              <FolderSearch className="w-3.5 h-3.5 text-zinc-500" />
              <span>引用工作区文件</span>
            </span>
            <span className="font-mono text-[10px] text-zinc-400">↑↓ 选择 · Enter 确认</span>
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
                  className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-zinc-100 text-zinc-900' : 'text-zinc-600 hover:bg-zinc-50'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isCodeFileName(fileName) ? (
                      <FileCode2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    )}
                    <span className="text-[12.5px] font-medium truncate">{fileName}</span>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-400 truncate">{cleanPath}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. `/` 斜杠命令候选浮层 */}
      {!activeAtToken && slashMatches.length > 0 && (
        <div
          className={`pi-popover-enter absolute ${popoverPositionClass} left-0 right-0 rounded-xl bg-white border border-zinc-200/90 shadow-lg overflow-hidden z-30`}
        >
          <div className="px-3 py-1.5 border-b border-zinc-100 bg-[#F8F9FA] text-[11px] text-zinc-500 flex items-center justify-between">
            <span className="inline-flex items-center gap-1">
              <Slash className="w-3 h-3" />
              <span>命令与 Skills</span>
            </span>
            <span className="font-mono text-[10px] text-zinc-400">Tab 补全</span>
          </div>
          <div className="max-h-60 overflow-y-auto py-1">
            {slashMatches.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                onMouseEnter={() => setActiveMenuIdx(idx)}
                onClick={() => handleSelectSlashCommand(cmd)}
                className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                  idx === activeMenuIdx ? 'bg-zinc-100 text-zinc-900' : 'hover:bg-zinc-50'
                }`}
              >
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-[12px] font-medium text-zinc-900">
                    /{cmd.name}
                  </span>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] ${
                      cmd.source === 'builtin'
                        ? 'bg-zinc-100 text-zinc-500'
                        : 'bg-blue-50 text-blue-600'
                    }`}
                  >
                    {cmd.source === 'builtin' ? '快捷' : cmd.source === 'skill' ? 'Skill' : '扩展'}
                  </span>
                </div>
                <span className="text-[11.5px] text-zinc-400 truncate">
                  {cmd.description || ''}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 5. Antigravity 2.0 圆润内聚主输入容器 */}
      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative rounded-2xl bg-[#F8F9FA] border transition-all ${
          isDragging
            ? 'bg-white border-zinc-400 shadow-[0_2px_14px_rgba(0,0,0,0.06)]'
            : userBashDraft
              ? 'bg-white border-amber-300/90 shadow-[0_2px_12px_rgba(245,158,11,0.06)]'
              : safetyMode === 'plan'
                ? 'bg-white border-indigo-300/90 shadow-[0_2px_12px_rgba(99,102,241,0.06)]'
                : 'border-zinc-200/90 focus-within:bg-white focus-within:border-zinc-300 focus-within:shadow-[0_2px_12px_rgba(0,0,0,0.04)]'
        }`}
      >
        {/* 识别到 `!` / `!!` 快捷终端命令时的极简顶部模式提示 */}
        {userBashDraft && (
          <div className="px-3.5 pt-2.5 pb-0.5 flex items-center justify-between gap-2 text-[11px] select-none">
            <span className="inline-flex items-center gap-1.5 font-medium text-amber-800">
              <span className="px-1.5 py-[0.5px] rounded bg-amber-100/90 font-mono text-[10.5px]">
                {userBashDraft.excludeFromContext ? '!!' : '!'}
              </span>
              <span>
                {userBashDraft.excludeFromContext
                  ? '仅本地执行终端命令（不占 AI 上下文）'
                  : '执行终端命令（输出结果将附带给 AI）'}
              </span>
            </span>
            <span className="text-[10.5px] text-zinc-400">Enter 运行</span>
          </div>
        )}
        {/* 只读规划模式 (Plan) 顶部极简提示条 */}
        {!userBashDraft && safetyMode === 'plan' && (
          <div className="px-3.5 pt-2.5 pb-0.5 flex items-center justify-between gap-2 text-[11px] select-none">
            <span className="inline-flex items-center gap-1.5 font-medium text-indigo-700 min-w-0">
              <ClipboardCheck className="w-3.5 h-3.5 shrink-0 text-indigo-600" />
              <span className="truncate">
                只读规划模式 (Plan) · AI 仅调研并提交方案，批准后自动解锁写入
              </span>
            </span>
            {onSelectSafetyMode && (
              <button
                type="button"
                onClick={() => onSelectSafetyMode('auto')}
                className="shrink-0 text-[10.5px] text-indigo-600 hover:text-indigo-800 hover:underline cursor-pointer"
              >
                退出规划
              </button>
            )}
          </div>
        )}
        {/* 拖入文件时的虚线高亮提示层 */}
        {isDragging && (
          <div className="pointer-events-none absolute inset-1.5 z-20 rounded-xl border border-dashed border-zinc-400 bg-white/95 flex items-center justify-center gap-2 text-xs font-medium text-zinc-800">
            <Upload className="w-4 h-4 text-zinc-700" />
            <span>松开添加文件或图片附件</span>
          </div>
        )}

        {/* 已添加的图片缩略图与文件胶囊预览条 */}
        {attachments.length > 0 && (
          <div className="px-3.5 pt-3 pb-1 flex flex-wrap items-center gap-2">
            {imageAttachments.map((img) => (
              <div
                key={img.id}
                className="relative group w-12 h-12 rounded-xl border border-zinc-200 overflow-hidden bg-white shrink-0"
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
                  className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  title="移除图片"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}

            {fileAttachments.map((file) => {
              const isDir = file.mimeType === 'inode/directory';
              const sizeText = isDir ? '文件夹' : formatFileSize(file.sizeBytes);
              const relHint = file.relativePath?.replace(/\\/g, '/');
              const previewTarget = file.filePath || relHint;
              return (
                <div
                  key={file.id}
                  data-file-path={previewTarget || undefined}
                  title={
                    previewTarget
                      ? isDir
                        ? `点击在资源管理器中打开目录\n${previewTarget}`
                        : `点击在右侧预览\n${previewTarget}`
                      : file.name
                  }
                  className="group inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-xl bg-white border border-zinc-200/90 hover:border-zinc-300 text-xs max-w-[240px] transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (!previewTarget) return;
                      if (isDir) {
                        void window.piShell?.openPathInExplorer?.(previewTarget);
                      } else {
                        onPreviewFile?.(previewTarget);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    {isDir ? (
                      <FolderSearch className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    ) : isCodeFileName(file.name) ? (
                      <FileCode2 className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-violet-600 shrink-0" />
                    )}
                    <span className="font-medium text-zinc-800 truncate">{file.name}</span>
                    {sizeText && (
                      <span className="text-[10px] text-zinc-400 shrink-0 tabular-nums">
                        {sizeText}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeAttachment(file.id)}
                    className="p-0.5 rounded text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer shrink-0"
                    title="移除附件"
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
          rows={1}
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
              ? '补充指令以插话或排队… (Esc 停止)'
              : '输入任务或提问… (@ 引用文件，/ 命令)'
          }
          className="w-full px-4 pt-3.5 pb-1.5 text-[14px] leading-relaxed text-[#18181B] placeholder:text-zinc-400 bg-transparent resize-none focus:outline-none max-h-44"
        />

        {/* ========== 对话框底部内聚工具栏（模型 / 思考 / 附件 / 上下文水位 / 发送） ========== */}
        <div
          ref={dropdownHostRef}
          className="px-2.5 pb-2.5 pt-1 flex items-center justify-between gap-2 select-none"
        >
          {/* 左侧一组：附件图标 + @图标 + 分隔细点 + 模型选择微下拉 + 思考强度微下拉 */}
          <div className="flex items-center gap-0.5 min-w-0 flex-1">
            {/* 1. 添加文件或图片附件（仅图标） */}
            <button
              type="button"
              onClick={() => void handlePickNativeAttachments()}
              className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer shrink-0"
              title="添加文件或图片附件"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            {/* 2. @ 引用工作区文件（仅图标） */}
            <button
              type="button"
              onClick={handleTriggerAtButton}
              className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer shrink-0"
              title="引用工作区文件"
            >
              <AtSign className="w-4 h-4" />
            </button>

            {/* 浏览器降级隐藏文件选择器 */}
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

            {/* 分隔细点 */}
            <span className="w-1 h-1 rounded-full bg-zinc-300 mx-1 shrink-0" />

            {/* 3. 模型选择微下拉器（无可用模型时显示“选择/配置模型 →”直达设置中心） */}
            {models.length === 0 ? (
              <button
                type="button"
                onClick={onOpenModelSettings}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[12px] font-medium text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900 transition-colors cursor-pointer truncate"
                title="点击打开模型与账号设置中心"
              >
                <span className="truncate">选择/配置模型 →</span>
              </button>
            ) : (
              <div className="relative min-w-0 max-w-[190px] sm:max-w-[240px]">
                <button
                  type="button"
                  onClick={() => {
                    setModelSearch('');
                    setOpenDropdown((cur) => (cur === 'model' ? null : 'model'));
                  }}
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[12px] font-medium transition-colors cursor-pointer max-w-full overflow-hidden ${
                    openDropdown === 'model'
                      ? 'bg-zinc-200/70 text-zinc-900'
                      : 'text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900'
                  }`}
                  title={
                    currentModelObj
                      ? `当前模型：${currentModelObj.name || currentModelObj.id}（${currentModelObj.provider}/${currentModelObj.id}${currentModelObj.contextWindow ? ` · ${formatContextWindowBadge(currentModelObj.contextWindow)}` : ''}）`
                      : '切换模型'
                  }
                >
                  <span className="truncate">{currentModelDisplay}</span>
                  <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
                </button>

                {openDropdown === 'model' && (
                  <div
                    className={`pi-popover-enter absolute ${microDropdownPositionClass} left-0 w-72 sm:w-80 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-40`}
                  >
                    {models.length > 8 && (
                      <div className="px-2 pt-1 pb-1.5 border-b border-zinc-100">
                        <div className="relative">
                          <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={modelSearch}
                            onChange={(e) => setModelSearch(e.target.value)}
                            placeholder="筛选模型名称或 ID…"
                            className="w-full h-7 pl-7 pr-2 rounded-lg bg-zinc-50 border border-zinc-200/80 text-[11.5px] text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
                          />
                        </div>
                      </div>
                    )}

                    <div className="max-h-64 overflow-y-auto py-0.5">
                      {groupedDropdownModels.length === 0 ? (
                        <div className="px-3 py-4 text-center text-[11.5px] text-zinc-400">
                          未找到匹配的模型
                        </div>
                      ) : (
                        groupedDropdownModels.map(([providerId, items], groupIdx) => {
                          const showGroupHeader = groupedDropdownModels.length > 1;
                          return (
                            <div
                              key={providerId}
                              className={groupIdx > 0 && showGroupHeader ? 'mt-1 pt-1 border-t border-zinc-100' : ''}
                            >
                              {showGroupHeader && (
                                <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
                                  {providerId}
                                </div>
                              )}
                              {items.map((m) => {
                                const isCurrent =
                                  activeModel?.provider === m.provider && activeModel?.id === m.id;
                                const displayName = m.name?.trim() || m.id;
                                const showSubId = displayName.toLowerCase() !== m.id.toLowerCase();
                                const ctxBadge = formatContextWindowBadge(m.contextWindow);
                                return (
                                  <button
                                    key={`${m.provider}::${m.id}`}
                                    type="button"
                                    onClick={() => {
                                      onSelectModel(m.provider, m.id);
                                      setOpenDropdown(null);
                                    }}
                                    className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[12px] transition-colors cursor-pointer ${
                                      isCurrent
                                        ? 'bg-zinc-100/90 text-zinc-900 font-medium'
                                        : 'text-zinc-700 hover:bg-zinc-50'
                                    }`}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="truncate">{displayName}</span>
                                        {ctxBadge && (
                                          <span className="px-1 py-[0.5px] rounded bg-zinc-100 text-[9.5px] font-mono text-zinc-500 shrink-0">
                                            {ctxBadge}
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[10.5px] text-zinc-400 truncate font-mono">
                                        {showSubId
                                          ? m.id
                                          : showGroupHeader
                                            ? m.api || m.provider
                                            : m.provider}
                                      </div>
                                    </div>
                                    {isCurrent && (
                                      <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })
                      )}
                    </div>

                    <div className="mt-1 pt-1 border-t border-zinc-100 px-1 flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setOpenDropdown(null);
                          onOpenModelSettings();
                        }}
                        className="flex-1 px-2.5 py-1.5 rounded-lg text-left text-[11.5px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-50 flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Settings className="w-3.5 h-3.5" />
                        <span>管理模型与账号…</span>
                      </button>
                      {onRefreshModels && (
                        <button
                          type="button"
                          disabled={isRefreshingModels}
                          onClick={() => void handleRefreshModelsClick()}
                          className="px-2 py-1.5 rounded-lg text-[11.5px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-50 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                          title="立即联网刷新最新模型列表"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${isRefreshingModels ? 'animate-spin' : ''}`}
                          />
                          <span>刷新</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 4. 思考强度微下拉器 */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() =>
                  setOpenDropdown((cur) => (cur === 'thinking' ? null : 'thinking'))
                }
                className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[12px] transition-colors cursor-pointer ${
                  openDropdown === 'thinking'
                    ? 'bg-zinc-200/70 text-zinc-900 font-medium'
                    : 'text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900'
                }`}
                title="切换思考推理强度"
              >
                <Sparkles className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>{formatThinkingLabel(thinkingLevel)}</span>
                <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
              </button>

              {openDropdown === 'thinking' && (
                <div
                  className={`pi-popover-enter absolute ${microDropdownPositionClass} left-0 w-36 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-40`}
                >
                  {effectiveThinkingLevels.map((lv) => {
                    const isCurrent = lv === thinkingLevel;
                    return (
                      <button
                        key={lv}
                        type="button"
                        onClick={() => {
                          onSelectThinking(lv);
                          setOpenDropdown(null);
                        }}
                        className={`w-full px-3 py-1.5 text-left flex items-center justify-between text-[12px] transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-zinc-100/90 text-zinc-900 font-medium'
                            : 'text-zinc-600 hover:bg-zinc-50'
                        }`}
                      >
                        <span>{formatThinkingLabel(lv)}</span>
                        {isCurrent && <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 安全护栏与只读规划模式微下拉（/mode auto | guard | plan） */}
            {onSelectSafetyMode && (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setOpenDropdown((cur) => (cur === 'mode' ? null : 'mode'))
                  }
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded-lg text-[12px] transition-colors cursor-pointer ${
                    safetyMode === 'plan'
                      ? 'bg-indigo-50/90 text-indigo-700 border border-indigo-200/80 hover:bg-indigo-100/80 font-medium'
                      : safetyMode === 'guard'
                        ? 'bg-amber-50/90 text-amber-800 border border-amber-200/80 hover:bg-amber-100/80 font-medium'
                        : openDropdown === 'mode'
                          ? 'bg-zinc-200/70 text-zinc-900 font-medium'
                          : 'text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-900'
                  }`}
                  title="切换执行权限模式（/mode auto · guard · plan）"
                  data-testid="safety-mode-trigger"
                >
                  {safetyMode === 'plan' ? (
                    <ClipboardCheck className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  ) : safetyMode === 'guard' ? (
                    <Shield className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  ) : (
                    <Zap className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  )}
                  <span>
                    {safetyMode === 'plan' ? '规划' : safetyMode === 'guard' ? '护栏' : '全自动'}
                  </span>
                  <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
                </button>

                {openDropdown === 'mode' && (
                  <div
                    className={`pi-popover-enter absolute ${microDropdownPositionClass} left-0 w-60 rounded-xl bg-white border border-zinc-200/90 shadow-lg py-1 z-40`}
                  >
                    {(
                      [
                        {
                          id: 'auto' as const,
                          label: '全自动',
                          desc: '自由读写执行，零弹窗打断',
                          Icon: Zap,
                          iconColor: 'text-zinc-500',
                        },
                        {
                          id: 'guard' as const,
                          label: '护栏模式',
                          desc: '高危命令与跨工作区修改前弹窗确认',
                          Icon: Shield,
                          iconColor: 'text-amber-600',
                        },
                        {
                          id: 'plan' as const,
                          label: '只读规划 (Plan)',
                          desc: '物理锁定只读，提交方案批准后解锁',
                          Icon: ClipboardCheck,
                          iconColor: 'text-indigo-600',
                        },
                      ] as const
                    ).map((opt) => {
                      const isCurrent = safetyMode === opt.id;
                      const OptIcon = opt.Icon;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            onSelectSafetyMode(opt.id);
                            setOpenDropdown(null);
                          }}
                          className={`w-full px-3 py-2 text-left flex items-start justify-between gap-2 transition-colors cursor-pointer ${
                            isCurrent ? 'bg-zinc-100/90' : 'hover:bg-zinc-50'
                          }`}
                        >
                          <div className="flex items-start gap-2 min-w-0">
                            <OptIcon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${opt.iconColor}`} />
                            <div className="min-w-0">
                              <div
                                className={`text-[12px] leading-tight ${
                                  isCurrent ? 'font-semibold text-zinc-900' : 'font-medium text-zinc-700'
                                }`}
                              >
                                {opt.label}
                              </div>
                              <div className="text-[10.5px] text-zinc-400 leading-snug mt-0.5">
                                {opt.desc}
                              </div>
                            </div>
                          </div>
                          {isCurrent && <Check className="w-3.5 h-3.5 text-zinc-900 shrink-0 mt-0.5" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 右侧一组：速度/缓存命中/上下文遥测微标 + 32x32 圆形发送/运行控制按钮 */}
          <div className="flex items-center gap-2 shrink-0">
            {/* 1. 上下文余量、生成速率与缓存命中率遥测微标（点击弹出详情浮卡） */}
            <ContextTelemetryPopover
              popoverPositionClass={microDropdownPositionClass}
              connected={connected}
              isCompacting={isCompacting}
              sessionStats={sessionStats}
              perfMetrics={perfMetrics}
              messages={messages}
              onCompact={onCompact}
            />

            {/* 2. 发送 / 运行中控制按钮 */}
            {isRunningBash ? (
              <button
                type="button"
                onClick={onAbortBash}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[#18181B] hover:bg-red-600 text-white text-[11.5px] font-medium transition-colors cursor-pointer shadow-2xs"
                title="停止当前终端命令 (abort_bash)"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止命令</span>
              </button>
            ) : isStreaming ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!connected || !hasPayload}
                  onClick={() => dispatchMessage('steer')}
                  className="h-7 px-2.5 rounded-full bg-zinc-900 text-white text-[11.5px] font-medium hover:bg-zinc-800 disabled:opacity-30 disabled:cursor-not-allowed transition-all cursor-pointer"
                  title="Steer：当前工具结束后立即插话纠偏（Enter）"
                >
                  Steer
                </button>
                <button
                  type="button"
                  disabled={!connected || !hasPayload}
                  onClick={() => dispatchMessage('followUp')}
                  className="h-7 px-2.5 rounded-full bg-white border border-zinc-200 text-zinc-700 text-[11.5px] font-medium hover:bg-zinc-50 disabled:opacity-35 disabled:cursor-not-allowed transition-all cursor-pointer"
                  title="排队：当前轮次完成后自动接着执行"
                >
                  排队
                </button>

                <button
                  type="button"
                  onClick={onAbort}
                  className="w-8 h-8 rounded-full bg-[#18181B] hover:bg-red-600 text-white flex items-center justify-center transition-colors cursor-pointer shadow-2xs"
                  title="停止运行 (Esc)"
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={!connected || !hasPayload}
                onClick={() => dispatchMessage('prompt')}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                  connected && hasPayload
                    ? 'bg-[#18181B] text-white hover:bg-zinc-800 shadow-2xs cursor-pointer'
                    : 'bg-zinc-200/80 text-zinc-400 cursor-not-allowed'
                }`}
                title={connected ? '发送 (Enter)' : '等待连接 Pi RPC'}
              >
                <ArrowUp className="w-4 h-4 stroke-[2.25]" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 6. 扩展挂载在输入框下方的 Widget（平时为空） */}
      {belowWidgets.map((w) => (
        <div
          key={w.key}
          className="px-3.5 py-2 rounded-xl bg-[#F8F9FA] border border-[#ECECEE] font-mono text-[11px] text-zinc-600 whitespace-pre-wrap"
        >
          {w.lines.join('\n')}
        </div>
      ))}
    </div>
  );
};
