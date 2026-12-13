/**
 * ============================================================
 * 【模块说明】全局快捷命令面板与原生全文检索（src/components/CommandPaletteModal.tsx）
 * 【设计美学】
 *   对标 Linear / Antigravity / OpenCode：Ctrl+K 随叫随走，不给侧边栏堆砌繁杂搜索框。
 *   支持：
 *   1. 直读原生 .jsonl 全文检索历史会话（标题 + 聊天正文命中片段，零私有数据库）；
 *   2. 常用动作直达（新建对话、独立 Git Worktree 隔离任务、切对话/轨迹、开改动抽屉、内置浏览器、VS Code / 终端打开、设置）；
 *   3. 多工作区与可用模型模糊快切；
 *   4. 全键盘 ↑/↓/Enter/Esc 丝滑操作。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Code2,
  Cpu,
  FileDiff,
  Folder,
  GitBranch,
  GitFork,
  Globe,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Terminal,
  X,
} from 'lucide-react';
import type {
  NativeSessionSearchHit,
  NativeSessionSummary,
  PiModel,
} from '../types/pi';

export interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentCwd: string;
  isGitRepo: boolean;
  workspaces: string[];
  sessions: NativeSessionSummary[];
  models: PiModel[];
  currentModelKey?: string;
  onNewSession: () => void;
  onNewWorktreeSession: () => void;
  onSelectSession: (session: NativeSessionSummary) => void;
  onSelectWorkspace: (dirPath: string) => void;
  onSelectModel: (provider: string, modelId: string) => void;
  onSwitchView: (mode: 'chat' | 'trace_panorama') => void;
  onToggleRightPanel: (panel: 'git' | 'browser' | 'tree') => void;
  onOpenSettings: () => void;
  onOpenExternalTool: (tool: 'vscode' | 'terminal' | 'explorer') => void;
}

interface PaletteItem {
  id: string;
  group: 'actions' | 'sessions' | 'workspaces' | 'models';
  label: string;
  subtitle?: string;
  badge?: string;
  icon: React.ReactNode;
  run: () => void;
}

function formatTimeShort(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  currentCwd,
  isGitRepo,
  workspaces,
  sessions,
  models,
  currentModelKey,
  onNewSession,
  onNewWorktreeSession,
  onSelectSession,
  onSelectWorkspace,
  onSelectModel,
  onSwitchView,
  onToggleRightPanel,
  onOpenSettings,
  onOpenExternalTool,
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [searchHits, setSearchHits] = useState<NativeSessionSearchHit[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setActiveIdx(0);
    setSearchHits(null);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [isOpen]);

  // 防抖调用主进程原生 .jsonl 全文检索
  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchHits(null);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    const api = window.piShell;
    if (!api?.searchNativeSessions) {
      const qLower = trimmed.toLowerCase();
      setSearchHits(
        sessions
          .filter(
            (s) =>
              s.title.toLowerCase().includes(qLower) || s.cwd.toLowerCase().includes(qLower)
          )
          .slice(0, 12)
          .map((session) => ({ session, matchType: 'title', snippet: session.cwd }))
      );
      return;
    }

    setIsSearching(true);
    const timer = window.setTimeout(() => {
      void api
        .searchNativeSessions!(trimmed)
        .then((hits) => {
          if (!cancelled) {
            setSearchHits(Array.isArray(hits) ? hits : []);
          }
        })
        .catch(() => {
          if (!cancelled) setSearchHits([]);
        })
        .finally(() => {
          if (!cancelled) setIsSearching(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, query, sessions]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    // 1. 历史会话（有检索结果时优先展示命中，空输入时展示最近 5 条）
    const sessionSource: NativeSessionSearchHit[] = searchHits
      ? searchHits.slice(0, 10)
      : sessions.slice(0, 5).map((session) => ({
          session,
          matchType: 'title',
          snippet: session.cwd,
        }));

    for (const hit of sessionSource) {
      list.push({
        id: `sess:${hit.session.sessionId}`,
        group: 'sessions',
        label: hit.session.title || '空白会话',
        subtitle: hit.snippet || hit.session.cwd,
        badge: hit.matchType === 'content' ? '正文命中' : formatTimeShort(hit.session.updatedAt),
        icon: <MessageSquare className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
        run: () => {
          onClose();
          onSelectSession(hit.session);
        },
      });
    }

    // 2. 常用快捷动作
    const actionDefs: Array<{
      id: string;
      label: string;
      subtitle: string;
      keywords: string;
      badge?: string;
      icon: React.ReactNode;
      run: () => void;
    }> = [
      {
        id: 'act:new',
        label: '新建对话',
        subtitle: '开启一个新会话（当前运行中的会话将自动转入后台）',
        keywords: 'new session chat 新建 对话',
        icon: <Plus className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onNewSession();
        },
      },
      ...(isGitRepo
        ? [
            {
              id: 'act:worktree',
              label: '在独立 Git Worktree 中新建并发任务',
              subtitle: '在 D 盘开辟隔离分支目录运行并行任务，避免与当前目录互相覆盖',
              keywords: 'worktree branch parallel 隔离 并发 分支',
              badge: 'Git',
              icon: <GitFork className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
              run: () => {
                onClose();
                onNewWorktreeSession();
              },
            },
          ]
        : []),
      {
        id: 'act:git',
        label: '打开工作区改动与 Git Diff 抽屉',
        subtitle: '查看修改文件、红绿 Diff、单文件撤销或本地提交',
        keywords: 'git diff changes commit 改动 差异 提交',
        icon: <FileDiff className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onToggleRightPanel('git');
        },
      },
      {
        id: 'act:chat',
        label: '切换到对话视图',
        subtitle: '返回主聊天阅读流与输入框',
        keywords: 'chat conversation 对话 聊天 返回',
        icon: <MessageSquare className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onSwitchView('chat');
        },
      },
      {
        id: 'act:trace',
        label: '切换到执行轨迹视图',
        subtitle: '查看本会话简版 / 全量原生执行轨迹与系统装配详情',
        keywords: 'trace trajectory 轨迹 复盘',
        icon: <Activity className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onSwitchView('trace_panorama');
        },
      },
      {
        id: 'act:browser',
        label: '打开 / 收起内置浏览器',
        subtitle: '在右侧抽屉内直接预览网页或本地 HTML',
        keywords: 'browser web 浏览器 预览',
        icon: <Globe className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onToggleRightPanel('browser');
        },
      },
      {
        id: 'act:tree',
        label: '打开 / 收起对话分支树',
        subtitle: '浏览 Pi 原生树状会话节点并切换分支',
        keywords: 'tree branch fork 分支 树',
        icon: <GitBranch className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onToggleRightPanel('tree');
        },
      },
      {
        id: 'act:vscode',
        label: '在 VS Code 中打开当前工作区',
        subtitle: currentCwd,
        keywords: 'vscode code editor ide 编辑器 打开',
        icon: <Code2 className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onOpenExternalTool('vscode');
        },
      },
      {
        id: 'act:terminal',
        label: '在外部终端打开当前工作区',
        subtitle: '使用 Windows Terminal / PowerShell 打开此目录',
        keywords: 'terminal powershell wt bash 终端 命令行',
        icon: <Terminal className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onOpenExternalTool('terminal');
        },
      },
      {
        id: 'act:settings',
        label: '打开设置中心',
        subtitle: '管理模型账号、AGENTS.md、Skills、MCP、Prompt 模板与更新',
        keywords: 'settings config model mcp skill prompt 设置 模型',
        badge: 'Ctrl+,',
        icon: <Settings className="w-3.5 h-3.5 text-zinc-500 shrink-0" />,
        run: () => {
          onClose();
          onOpenSettings();
        },
      },
    ];

    for (const act of actionDefs) {
      if (
        !q ||
        act.label.toLowerCase().includes(q) ||
        act.subtitle.toLowerCase().includes(q) ||
        act.keywords.toLowerCase().includes(q)
      ) {
        list.push({
          id: act.id,
          group: 'actions',
          label: act.label,
          subtitle: act.subtitle,
          badge: act.badge,
          icon: act.icon,
          run: act.run,
        });
      }
    }

    // 3. 多工作区快切
    for (const dir of workspaces) {
      if (q && !dir.toLowerCase().includes(q)) continue;
      if (!q && dir.toLowerCase() === currentCwd.toLowerCase()) continue;
      list.push({
        id: `ws:${dir}`,
        group: 'workspaces',
        label: dir.split(/[\\/]/).filter(Boolean).pop() || dir,
        subtitle: dir,
        badge: dir.toLowerCase() === currentCwd.toLowerCase() ? '当前' : '切换工作区',
        icon: <Folder className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
        run: () => {
          onClose();
          onSelectWorkspace(dir);
        },
      });
    }

    // 4. 模型模糊快切（仅输入关键词时展开，避免空搜索列表过长）
    if (q) {
      const matchedModels = models
        .filter(
          (m) =>
            (m.name || '').toLowerCase().includes(q) ||
            m.id.toLowerCase().includes(q) ||
            m.provider.toLowerCase().includes(q)
        )
        .slice(0, 6);
      for (const m of matchedModels) {
        const key = `${m.provider}/${m.id}`;
        list.push({
          id: `model:${key}`,
          group: 'models',
          label: m.name || m.id,
          subtitle: `${m.provider} / ${m.id}`,
          badge: key === currentModelKey ? '当前' : '切换模型',
          icon: <Cpu className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
          run: () => {
            onClose();
            onSelectModel(m.provider, m.id);
          },
        });
      }
    }

    return list;
  }, [
    query,
    searchHits,
    sessions,
    isGitRepo,
    currentCwd,
    workspaces,
    models,
    currentModelKey,
    onClose,
    onNewSession,
    onNewWorktreeSession,
    onSelectSession,
    onSelectWorkspace,
    onSelectModel,
    onSwitchView,
    onToggleRightPanel,
    onOpenSettings,
    onOpenExternalTool,
  ]);

  useEffect(() => {
    setActiveIdx(0);
  }, [items.length, query]);

  // 键盘上下滚动保持高亮项可见
  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(`[data-palette-idx="${activeIdx}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length > 0) setActiveIdx((prev) => (prev + 1) % items.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length > 0) setActiveIdx((prev) => (prev - 1 + items.length) % items.length);
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const target = items[activeIdx];
      if (target) target.run();
    }
  };

  const groupLabels: Record<PaletteItem['group'], string> = {
    sessions: query.trim() ? '命中历史会话（标题与正文）' : '最近会话',
    actions: '快捷操作',
    workspaces: '工作区',
    models: '切换模型',
  };

  // 按分组顺序渲染，同时保持扁平 activeIdx 映射
  const renderedGroups: Array<{
    group: PaletteItem['group'];
    entries: Array<{ item: PaletteItem; flatIdx: number }>;
  }> = [];
  items.forEach((item, flatIdx) => {
    const last = renderedGroups[renderedGroups.length - 1];
    if (last && last.group === item.group) {
      last.entries.push({ item, flatIdx });
    } else {
      renderedGroups.push({ group: item.group, entries: [{ item, flatIdx }] });
    }
  });

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/20 backdrop-blur-[1.5px] flex items-start justify-center pt-[11vh] px-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="全局快捷命令与历史会话检索"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-[580px] rounded-2xl bg-white border border-zinc-200/90 shadow-2xl overflow-hidden flex flex-col max-h-[68vh]"
      >
        {/* 顶行搜索输入框 */}
        <div className="px-4 py-3 border-b border-[#ECECEE] flex items-center gap-2.5">
          <Search className="w-4 h-4 text-zinc-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索全部历史会话内容、工作区、模型或快捷指令…"
            className="flex-1 bg-transparent text-[13.5px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 cursor-pointer"
              title="清空搜索"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="px-1.5 py-0.5 rounded bg-zinc-100 border border-zinc-200/80 text-[10px] font-mono text-zinc-500">
            Esc
          </kbd>
        </div>

        {/* 结果列表 */}
        <div ref={listRef} className="flex-1 overflow-y-auto py-1.5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-zinc-400">
              {isSearching ? '正在检索原生会话记录…' : '没有匹配的历史会话或快捷操作'}
            </div>
          ) : (
            renderedGroups.map((g) => (
              <div key={g.group} className="mb-1 last:mb-0">
                <div className="px-4 py-1 text-[10.5px] font-medium text-zinc-400 flex items-center justify-between">
                  <span>{groupLabels[g.group]}</span>
                  {g.group === 'sessions' && isSearching && (
                    <span className="text-[10px] text-zinc-400">检索中…</span>
                  )}
                </div>
                {g.entries.map(({ item, flatIdx }) => {
                  const isActive = flatIdx === activeIdx;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-palette-idx={flatIdx}
                      onMouseEnter={() => setActiveIdx(flatIdx)}
                      onClick={item.run}
                      className={`w-full px-4 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                        isActive ? 'bg-[#F4F4F5] text-zinc-950' : 'text-zinc-700 hover:bg-[#FAFAFA]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {item.icon}
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium truncate">{item.label}</div>
                          {item.subtitle && (
                            <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                      </div>
                      {item.badge && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10.5px] shrink-0 ${
                            item.badge === '正文命中'
                              ? 'bg-blue-50 text-blue-700 font-medium'
                              : 'bg-zinc-100 text-zinc-500 font-mono'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* 底部极简键盘提示栏 */}
        <div className="px-4 py-2 border-t border-[#F1F2F4] bg-[#FAFAFB] flex items-center justify-between text-[11px] text-zinc-400 select-none">
          <span>直读原生 .jsonl · 零私有数据库</span>
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>Enter 执行</span>
          </div>
        </div>
      </div>
    </div>
  );
};
