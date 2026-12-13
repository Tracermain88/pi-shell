/**
 * ============================================================
 * 【模块说明】全局 Antigravity 极简自定义右键菜单（src/components/ContextMenu.tsx）
 * 【核心能力】
 *   1. 选中任意回复文本后右键：一键「复制选中内容」（若选中内容本身是网址，同时支持直接打开）；
 *   2. 在 AI 回复的任意链接上右键：
 *      - 「在客户端浏览器打开」（右侧内置浏览器立即打开）
 *      - 「在外部浏览器打开」（调用系统 Chrome/Edge 打开）
 *      - 「复制链接地址」
 *   3. 在文件卡片 / 本地文件链接上右键：
 *      - 「在右侧预览文件」
 *      - 「在资源管理器中显示」
 *      - 「用默认应用打开」
 *      - 「复制文件路径」
 *   4. 在 AI 回复区域任意位置右键：支持「复制整条回复」；
 *   5. 在输入框（textarea / input）中右键：完整支持「剪切 / 复制 / 粘贴 / 全选」。
 * ============================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Globe,
  Link2,
  Scissors,
} from 'lucide-react';
import { normalizeBrowserInput } from './BrowserDrawer';

export interface ContextMenuProps {
  /** 在右侧客户端内置浏览器打开指定链接 */
  onOpenInBuiltInBrowser: (url: string) => void;
  /** 在系统默认外部浏览器打开指定链接 */
  onOpenExternalUrl: (url: string) => void;
  /** 在右侧文件预览面板打开指定本地文件 */
  onPreviewFile: (filePath: string) => void;
  /** 轻量提示反馈 */
  onNotify?: (message: string) => void;
}

interface MenuEntry {
  id: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  dividerBefore?: boolean;
}

interface MenuState {
  x: number;
  y: number;
  items: MenuEntry[];
}

/** 判断一段选中文本是否像是一个可直接打开的网址 */
function detectUrlFromSelection(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.includes(' ')) return null;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  if (/^(localhost|127\.0\.0\.1):\d+(\/\S*)?$/i.test(trimmed)) {
    return normalizeBrowserInput(trimmed);
  }
  return null;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  onOpenInBuiltInBrowser,
  onOpenExternalUrl,
  onPreviewFile,
  onNotify,
}) => {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 记录右键按下瞬间的文本选区，防止右键略微偏离高亮区域时浏览器提前清空选区
  const rightDownSelectionRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });

  const copyText = useCallback(
    async (text: string, feedback: string) => {
      try {
        await navigator.clipboard.writeText(text);
        onNotify?.(feedback);
      } catch {
        // 忽略剪贴板权限异常
      }
    },
    [onNotify]
  );

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Electron <webview> 内部自行处理右键，不干预
      if (target.tagName.toLowerCase() === 'webview') return;

      const items: MenuEntry[] = [];
      const addItem = (entry: MenuEntry) => items.push(entry);

      const editableEl = target.closest(
        'textarea, input[type="text"], input[type="password"], input[type="search"], input[type="url"], input:not([type])'
      ) as HTMLTextAreaElement | HTMLInputElement | null;
      const isPasswordInput =
        editableEl instanceof HTMLInputElement && editableEl.type === 'password';

      // 提取当前鼠标选中的文本（区分输入框选区与普通文档选区，兜底保留右键按下瞬间的有效选区）
      let selectedText = '';
      if (editableEl) {
        const start = editableEl.selectionStart ?? 0;
        const end = editableEl.selectionEnd ?? 0;
        if (end > start) {
          selectedText = editableEl.value.slice(start, end);
        }
      } else {
        const liveSel = window.getSelection()?.toString() || '';
        const snap = rightDownSelectionRef.current;
        selectedText = liveSel || (Date.now() - snap.at < 400 ? snap.text : '');
      }

      // 1. 检测是否右键点击在 Web 链接上（或选中文本本身就是网址）
      const linkEl = target.closest('[data-link-url], a[href^="http://"], a[href^="https://"]') as
        | HTMLElement
        | null;
      const linkUrl =
        linkEl?.getAttribute('data-link-url') ||
        (linkEl instanceof HTMLAnchorElement ? linkEl.href : '') ||
        detectUrlFromSelection(selectedText) ||
        '';

      // 2. 检测是否右键点击在文件卡片或本地文件链接上
      const fileEl = target.closest('[data-file-path]') as HTMLElement | null;
      const filePath = fileEl?.getAttribute('data-file-path') || '';

      // 3. 检测是否位于 AI 回复块内（支持一键复制整条回复）
      const replyEl = target.closest('[data-assistant-reply-text]') as HTMLElement | null;
      const fullReplyText = replyEl?.getAttribute('data-assistant-reply-text') || '';

      // ---------- 场景 A：链接操作（同时提供本客户端内打开 + 外部浏览器打开） ----------
      if (linkUrl) {
        addItem({
          id: 'open-in-client',
          label: '在客户端浏览器打开',
          icon: <Globe className="w-3.5 h-3.5 text-blue-600" />,
          onClick: () => onOpenInBuiltInBrowser(linkUrl),
        });
        addItem({
          id: 'open-external',
          label: '在外部浏览器打开',
          icon: <ExternalLink className="w-3.5 h-3.5 text-zinc-500" />,
          onClick: () => onOpenExternalUrl(linkUrl),
        });
        addItem({
          id: 'copy-link',
          label: '复制链接地址',
          icon: <Link2 className="w-3.5 h-3.5 text-zinc-500" />,
          onClick: () => void copyText(linkUrl, '已复制链接地址'),
        });
      }

      // ---------- 场景 B：文件卡片 / 文件路径操作 ----------
      if (filePath) {
        addItem({
          id: 'preview-file',
          label: '在右侧预览文件',
          icon: <Eye className="w-3.5 h-3.5 text-blue-600" />,
          dividerBefore: items.length > 0,
          onClick: () => onPreviewFile(filePath),
        });
        if (window.piShell?.revealFileInExplorer) {
          addItem({
            id: 'reveal-file',
            label: '在资源管理器中显示',
            icon: <FolderOpen className="w-3.5 h-3.5 text-zinc-500" />,
            onClick: () => void window.piShell?.revealFileInExplorer(filePath),
          });
        }
        if (window.piShell?.openFileExternal) {
          addItem({
            id: 'open-file-ext',
            label: '用系统默认应用打开',
            icon: <ExternalLink className="w-3.5 h-3.5 text-zinc-500" />,
            onClick: () => void window.piShell?.openFileExternal(filePath),
          });
        }
        addItem({
          id: 'copy-file-path',
          label: '复制文件路径',
          icon: <Copy className="w-3.5 h-3.5 text-zinc-500" />,
          onClick: () => void copyText(filePath, '已复制文件路径'),
        });
      }

      // ---------- 场景 C：输入控件（剪切 / 复制 / 粘贴 / 全选；密码框隐藏复制与剪切防泄密） ----------
      if (editableEl) {
        if (selectedText && !isPasswordInput) {
          addItem({
            id: 'cut-input',
            label: '剪切',
            icon: <Scissors className="w-3.5 h-3.5 text-zinc-500" />,
            dividerBefore: items.length > 0,
            onClick: () => {
              void copyText(selectedText, '已剪切');
              const start = editableEl.selectionStart ?? 0;
              const end = editableEl.selectionEnd ?? 0;
              editableEl.focus();
              editableEl.setRangeText('', start, end, 'start');
              editableEl.dispatchEvent(new Event('input', { bubbles: true }));
            },
          });
          addItem({
            id: 'copy-input',
            label: '复制',
            icon: <Copy className="w-3.5 h-3.5 text-zinc-500" />,
            onClick: () => void copyText(selectedText, '已复制'),
          });
        }
        addItem({
          id: 'paste-input',
          label: '粘贴',
          icon: <ClipboardPaste className="w-3.5 h-3.5 text-zinc-500" />,
          dividerBefore: items.length > 0 && (!selectedText || isPasswordInput),
          onClick: async () => {
            try {
              const clip = await navigator.clipboard.readText();
              if (!clip) return;
              const start = editableEl.selectionStart ?? editableEl.value.length;
              const end = editableEl.selectionEnd ?? editableEl.value.length;
              editableEl.focus();
              editableEl.setRangeText(clip, start, end, 'end');
              editableEl.dispatchEvent(new Event('input', { bubbles: true }));
            } catch {
              // 忽略剪贴板读取失败
            }
          },
        });
        addItem({
          id: 'select-all-input',
          label: '全选',
          icon: <CheckSquare className="w-3.5 h-3.5 text-zinc-500" />,
          onClick: () => {
            editableEl.focus();
            editableEl.select();
          },
        });
      } else {
        // ---------- 场景 D：选中回复文本复制 & 复制整条回复 ----------
        if (selectedText.trim()) {
          addItem({
            id: 'copy-selection',
            label: '复制选中内容',
            icon: <Copy className="w-3.5 h-3.5 text-zinc-700" />,
            dividerBefore: items.length > 0,
            onClick: () => void copyText(selectedText, '已复制选中内容'),
          });
        }

        if (fullReplyText.trim()) {
          addItem({
            id: 'copy-full-reply',
            label: '复制整条回复',
            icon: <Copy className="w-3.5 h-3.5 text-zinc-500" />,
            dividerBefore: items.length > 0 && !selectedText.trim(),
            onClick: () => void copyText(fullReplyText, '已复制整条回复'),
          });
        }
      }

      if (items.length === 0) {
        setMenu(null);
        return;
      }

      e.preventDefault();
      // 估算弹窗尺寸防止超出屏幕边界
      const estWidth = 208;
      const estHeight = items.length * 34 + 16;
      const x = Math.min(e.clientX, Math.max(8, window.innerWidth - estWidth - 8));
      const y = Math.min(e.clientY, Math.max(8, window.innerHeight - estHeight - 8));
      setMenu({ x, y, items });
    };

    const closeMenu = () => setMenu(null);
    const handleMouseDown = (e: MouseEvent) => {
      if (e.button === 2) {
        const snapText = window.getSelection()?.toString() || '';
        rightDownSelectionRef.current = { text: snapText, at: Date.now() };
      }
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };

    window.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);

    return () => {
      window.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }, [copyText, onOpenExternalUrl, onOpenInBuiltInBrowser, onPreviewFile]);

  if (!menu) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
      className="pi-popover-enter fixed z-[100] min-w-[196px] rounded-xl bg-white border border-zinc-200/90 shadow-[0_12px_32px_rgba(0,0,0,0.12)] py-1.5 select-none"
    >
      {menu.items.map((item) => (
        <React.Fragment key={item.id}>
          {item.dividerBefore && <div className="my-1 border-t border-zinc-100" />}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              item.onClick();
            }}
            className="w-full px-3 py-1.5 text-left text-[12.5px] text-zinc-700 hover:bg-zinc-100/80 hover:text-zinc-900 flex items-center gap-2.5 transition-colors cursor-pointer"
          >
            <span className="shrink-0">{item.icon}</span>
            <span className="truncate">{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};
