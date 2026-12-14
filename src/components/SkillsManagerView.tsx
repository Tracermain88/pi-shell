/**
 * ============================================================
 * 【模块说明】全画布「技能库」管理工作台（src/components/SkillsManagerView.tsx）
 * 【设计参考】Cursor Skills / Antigravity Manager / Raycast 双栏资产工作台
 * 【核心能力】
 *   1. 多源统一纳管：自动聚合 D 盘跨 Agent 公共库（D:\aiwork\agent-shared\skills）、Pi 内置、
 *      个人仓库（pi-plugins）、当前工作区及用户自定义外部目录，绝不拷贝污染。
 *   2. 智能套件折叠：OfficeCLI 等多技能套件自动归组，凸显「推荐单入口 (~90 tok)」与附属资源数。
 *   3. 白盒预览与在线编辑：右侧直接渲染 SKILL.md Markdown 正文，支持在线编辑保存、星标置顶、
 *      一键勾选进当前会话、回收站安全删除，以及新建空白 / Git 克隆 / 挂载本地目录三种导入方式。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Layers,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  SkillDetailResult,
  SkillLibraryItem,
  SkillSourceEntry,
  SkillSourceKind,
} from '../types/pi';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface SkillsManagerViewProps {
  cwd: string;
  skills: SkillLibraryItem[];
  sources: SkillSourceEntry[];
  sharedSkillsDir: string;
  /** 当前会话暂存清单中已勾选的技能目录列表 */
  stagedSkillPaths: string[];
  onRefresh: () => Promise<void>;
  onToggleSkillInSession: (dirPath: string) => void;
  onBackToChat: () => void;
  onNotify: (msg: string, level?: 'info' | 'warning' | 'error') => void;
}

function normPath(p: string): string {
  return p.trim().replace(/\//g, '\\').toLowerCase();
}

function formatTokenCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return `${n}`;
}

/**
 * SKILL.md 顶部 YAML Frontmatter（预览时剥离，避免与上方标题/简介重复；编辑时仍保留完整原文）。
 * 兼容 BOM，且要求首行为 `key:` 形式，避免误吞正文中以 `---` 水平线开头的内容。
 */
const FRONTMATTER_RE = /^\uFEFF?---\r?\n[A-Za-z0-9_-]+:[\s\S]*?\r?\n---\r?\n?/;

function stripFrontmatter(content: string): string {
  const m = content.match(FRONTMATTER_RE);
  if (!m) return content;
  // 仅剥离紧随 Frontmatter 的空行，不吞正文缩进
  return content.slice(m[0].length).replace(/^(?:[ \t]*\r?\n)+/, '');
}

export const SkillsManagerView: React.FC<SkillsManagerViewProps> = ({
  cwd,
  skills,
  sources,
  sharedSkillsDir,
  stagedSkillPaths,
  onRefresh,
  onToggleSkillInSession,
  onNotify,
}) => {
  const api = window.piShell;

  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | SkillSourceKind>('all');
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(null);
  const [collapsedSuites, setCollapsedSuites] = useState<Record<string, boolean>>({});
  const [isRefreshing, setIsRefreshing] = useState(false);

  // 右侧详情与编辑状态
  const [detail, setDetail] = useState<SkillDetailResult | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [showAssets, setShowAssets] = useState(false);
  const [confirmDeleteDir, setConfirmDeleteDir] = useState<string | null>(null);

  // 阅读预览：剥离顶部 YAML Frontmatter（编辑模式仍使用完整 detail.content）
  const previewContent = useMemo(() => stripFrontmatter(detail?.content || ''), [detail?.content]);
  /** 详情请求序号：快速切换技能时丢弃过期响应，防止旧详情覆盖新选中项的 editDraft */
  const detailReqSeqRef = useRef(0);

  // 顶部弹窗：导入/新建技能 & 来源目录管理
  const [importModalTab, setImportModalTab] = useState<'none' | 'blank' | 'git' | 'folder'>('none');
  const [isSourcesModalOpen, setIsSourcesModalOpen] = useState(false);
  const [blankName, setBlankName] = useState('');
  const [blankDesc, setBlankDesc] = useState('');
  const [blankTargetRoot, setBlankTargetRoot] = useState('');
  const [gitRepoUrl, setGitRepoUrl] = useState('');
  const [isBusyImport, setIsBusyImport] = useState(false);

  const stagedSet = useMemo(() => new Set(stagedSkillPaths.map(normPath)), [stagedSkillPaths]);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return skills.filter((item) => {
      if (sourceFilter !== 'all' && item.sourceKind !== sourceFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q) ||
        (item.suiteLabel || '').toLowerCase().includes(q)
      );
    });
  }, [skills, searchQuery, sourceFilter]);

  const selectedSkill = useMemo(() => {
    if (selectedSkillId) {
      const hit = filteredSkills.find((s) => s.id === selectedSkillId);
      if (hit) return hit;
      const hitAll = skills.find((s) => s.id === selectedSkillId);
      if (hitAll) return hitAll;
    }
    return filteredSkills[0] || skills[0] || null;
  }, [selectedSkillId, filteredSkills, skills]);

  // 按套件归组展示
  const groupedList = useMemo(() => {
    const suiteMap = new Map<
      string,
      { suiteId: string; suiteLabel: string; items: SkillLibraryItem[] }
    >();
    const standalone: SkillLibraryItem[] = [];

    for (const item of filteredSkills) {
      if (item.suiteId) {
        let g = suiteMap.get(item.suiteId);
        if (!g) {
          g = { suiteId: item.suiteId, suiteLabel: item.suiteLabel || item.suiteId, items: [] };
          suiteMap.set(item.suiteId, g);
        }
        g.items.push(item);
      } else {
        standalone.push(item);
      }
    }
    return { suites: Array.from(suiteMap.values()), standalone };
  }, [filteredSkills]);

  // 选中技能切换时自动读取完整 SKILL.md 正文与资源清单
  const loadDetail = useCallback(
    async (skill: SkillLibraryItem | null) => {
      const reqSeq = ++detailReqSeqRef.current;
      if (!skill || !api?.readSkillDetail) {
        setDetail(null);
        setIsLoadingDetail(false);
        return;
      }
      // 切换到不同技能时先清空旧详情（同一技能保存后重载则保留，避免闪烁）
      setDetail((prev) => (prev && prev.filePath === skill.filePath ? prev : null));
      setIsLoadingDetail(true);
      setIsEditing(false);
      setConfirmDeleteDir(null);
      setShowAssets(false);
      try {
        const res = await api.readSkillDetail(skill.filePath, cwd);
        if (reqSeq !== detailReqSeqRef.current) return;
        setDetail(res);
        setEditDraft(res.content || '');
      } catch {
        if (reqSeq !== detailReqSeqRef.current) return;
        setDetail(null);
        setEditDraft('');
      } finally {
        if (reqSeq === detailReqSeqRef.current) {
          setIsLoadingDetail(false);
        }
      }
    },
    [api, cwd]
  );

  useEffect(() => {
    void loadDetail(selectedSkill);
  }, [selectedSkill?.id, loadDetail]);

  // 当前来源筛选下技能数归零（如移除自定义目录后）时自动回退「全部」，避免隐藏胶囊导致的空白死角
  useEffect(() => {
    if (sourceFilter !== 'all' && !skills.some((s) => s.sourceKind === sourceFilter)) {
      setSourceFilter('all');
    }
  }, [skills, sourceFilter]);

  const handleRefreshAll = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleToggleStar = async (skill: SkillLibraryItem) => {
    if (!api?.toggleStarSkill) return;
    await api.toggleStarSkill(skill.dirPath);
    await onRefresh();
  };

  const handleSaveEdit = async () => {
    if (!selectedSkill || !api?.saveSkillDetail) return;
    setIsSavingEdit(true);
    try {
      const res = await api.saveSkillDetail(selectedSkill.filePath, editDraft, cwd);
      if (!res.ok) {
        onNotify(res.error || '保存失败', 'error');
        return;
      }
      setIsEditing(false);
      onNotify(`已保存 ${selectedSkill.name}/SKILL.md`);
      await onRefresh();
      await loadDetail(selectedSkill);
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleDeleteSkill = async (skill: SkillLibraryItem) => {
    if (!api?.deleteSkillFolder) return;
    const res = await api.deleteSkillFolder(skill.dirPath, cwd);
    setConfirmDeleteDir(null);
    if (!res.ok) {
      onNotify(res.error || '删除失败', 'error');
      return;
    }
    onNotify(`已将「${skill.name}」移入 Windows 回收站`);
    setSelectedSkillId(null);
    await onRefresh();
  };

  const handleCreateBlank = async () => {
    if (!api?.createBlankSkill) return;
    if (!blankName.trim()) {
      onNotify('请先填写技能英文标识（如 pdf-helper）', 'warning');
      return;
    }
    setIsBusyImport(true);
    try {
      const res = await api.createBlankSkill(
        blankName.trim(),
        blankDesc.trim(),
        blankTargetRoot || sharedSkillsDir,
        cwd
      );
      if (!res.ok) {
        onNotify(res.error || '创建失败', 'error');
        return;
      }
      setImportModalTab('none');
      setBlankName('');
      setBlankDesc('');
      onNotify(`已创建新技能「${blankName.trim()}」`);
      await onRefresh();
      if (res.dirPath) {
        setSelectedSkillId(normPath(res.dirPath));
      }
    } finally {
      setIsBusyImport(false);
    }
  };

  const handleImportGit = async () => {
    if (!api?.importSkillFromGit) return;
    if (!gitRepoUrl.trim()) {
      onNotify('请先输入 Git 仓库地址', 'warning');
      return;
    }
    setIsBusyImport(true);
    try {
      const res = await api.importSkillFromGit(gitRepoUrl.trim(), blankTargetRoot || sharedSkillsDir);
      if (!res.ok) {
        onNotify(res.error || '导入失败', 'error');
        return;
      }
      setImportModalTab('none');
      setGitRepoUrl('');
      onNotify(`已从 Git 仓库导入（发现 ${res.discoveredCount ?? 0} 个技能）`);
      await onRefresh();
    } finally {
      setIsBusyImport(false);
    }
  };

  const handlePickExternalSourceDir = async () => {
    if (!api?.pickSkillSourceFolder) return;
    const res = await api.pickSkillSourceFolder();
    if (!res) return;
    setImportModalTab('none');
    onNotify(`已挂载外部技能目录：${res.picked}`);
    await onRefresh();
  };

  const handleRemoveSourceDir = async (dirPath: string) => {
    if (!api?.removeSkillSourceFolder) return;
    await api.removeSkillSourceFolder(dirPath);
    onNotify('已移出自定义扫描目录（原文件夹保留）');
    await onRefresh();
  };

  /** 左栏扁平列表行：名称 + 必要微标 + 1 行截断描述 + 悬停星标与紧凑 +/✓ 按钮（Token 与来源收进 title） */
  const renderSkillRow = (item: SkillLibraryItem, inSuite = false) => {
    const isSelected = selectedSkill?.id === item.id;
    const isInSession = stagedSet.has(normPath(item.dirPath));
    const tooltip = [
      item.name,
      item.description,
      `开局目录 ~${formatTokenCount(item.catalogTokensEst)} tok · 完整正文 ~${formatTokenCount(item.bodyTokensEst)} tok · 来源 ${item.sourceLabel}`,
    ]
      .filter(Boolean)
      .join('\n');
    return (
      <div
        key={item.id}
        data-skill-card={item.name}
        onClick={() => setSelectedSkillId(item.id)}
        title={tooltip}
        className={`group flex items-center gap-1.5 ${inSuite ? 'pl-7' : 'pl-2.5'} pr-1.5 py-1.5 rounded-md cursor-pointer transition-colors ${
          isSelected ? 'bg-zinc-900/[0.07]' : 'hover:bg-zinc-100/80'
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 min-w-0">
            <span
              className={`text-[12.5px] truncate ${
                isSelected ? 'font-semibold text-zinc-900' : 'font-medium text-zinc-800'
              }`}
            >
              {item.name}
            </span>
            {item.isSuiteEntry && (
              <span className="px-1 rounded bg-zinc-200/70 text-zinc-600 text-[9.5px] leading-[15px] shrink-0">
                单入口
              </span>
            )}
            {item.assetCount > 0 && (
              <span className="px-1 rounded bg-blue-50 text-blue-600 text-[9.5px] leading-[15px] shrink-0">
                +{item.assetCount}资源
              </span>
            )}
          </div>
          {item.description && (
            <p className="text-[11px] text-zinc-400 truncate leading-snug">{item.description}</p>
          )}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleToggleStar(item);
          }}
          className={`p-1 rounded transition-colors cursor-pointer shrink-0 ${
            item.starred
              ? 'text-amber-500 hover:bg-amber-50'
              : 'text-zinc-300 opacity-0 group-hover:opacity-100 hover:text-zinc-600 hover:bg-zinc-200/60'
          }`}
          title={item.starred ? '取消置顶常用' : '置顶到右侧能力栏顶部'}
        >
          <Star className={`w-3 h-3 ${item.starred ? 'fill-amber-400' : ''}`} />
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSkillInSession(item.dirPath);
          }}
          className={`w-5 h-5 rounded flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
            isInSession
              ? 'bg-zinc-900 text-white'
              : 'text-zinc-400 opacity-60 group-hover:opacity-100 hover:bg-zinc-200 hover:text-zinc-900'
          }`}
          title={isInSession ? '已选入本会话（点击移出）' : '选入本会话（发送消息后生效）'}
        >
          {isInSession ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
        </button>
      </div>
    );
  };

  // 去重统计可用筛选来源
  const sourceFilterOptions: Array<{ key: 'all' | SkillSourceKind; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'shared', label: 'D盘公共' },
    { key: 'agent', label: 'Pi 内置' },
    { key: 'plugins', label: 'pi-plugins' },
    { key: 'workspace', label: '工作区' },
    { key: 'custom', label: '自定义' },
  ];

  const writableRootOptions = sources.filter(
    (s) => s.kind === 'shared' || s.kind === 'agent' || s.kind === 'plugins' || s.kind === 'custom'
  );

  const existingSourceCount = sources.filter((s) => s.exists).length;

  return (
    <div
      data-skills-manager-view="true"
      className="flex-1 min-w-0 h-full flex flex-col bg-white overflow-hidden"
    >
      {/* 1. 唯一一条极简顶栏：标题/数量 + 来源筛选胶囊 + 搜索 + 来源目录 + 导入 + 刷新 */}
      <div className="h-12 shrink-0 px-4 border-b border-[#ECECEE] bg-white flex items-center gap-3">
        <div
          className="flex items-center gap-1.5 shrink-0"
          title="默认不随新会话加载（0 Token 占位），需要时在右侧「能力」栏按会话勾选即可"
        >
          <Layers className="w-4 h-4 text-zinc-800" />
          <h1 className="text-[13.5px] font-semibold text-zinc-900">技能库</h1>
          <span className="text-[11.5px] font-mono text-zinc-400 tabular-nums">{skills.length}</span>
        </div>

        <span className="h-4 w-px bg-[#E4E4E7] shrink-0" />

        <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto [scrollbar-width:none]">
          {sourceFilterOptions.map((opt) => {
            const count =
              opt.key === 'all'
                ? skills.length
                : skills.filter((s) => s.sourceKind === opt.key).length;
            if (opt.key !== 'all' && count === 0) return null;
            const active = sourceFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setSourceFilter(opt.key)}
                className={`h-6 px-2 rounded-full text-[11.5px] whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  active
                    ? 'bg-[#18181B] text-white font-medium'
                    : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900'
                }`}
              >
                {opt.label}
                {opt.key !== 'all' && (
                  <span className={`ml-1 tabular-nums ${active ? 'text-white/70' : 'text-zinc-400'}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索技能…"
              className="w-44 h-7 pl-7 pr-2 rounded-md bg-[#F6F6F7] border border-transparent text-[12px] text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:bg-white focus:border-zinc-300 transition-colors"
            />
          </div>

          <button
            type="button"
            onClick={() => setIsSourcesModalOpen(true)}
            className="relative h-7 w-7 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 flex items-center justify-center cursor-pointer transition-colors"
            title={`管理本地扫描的技能来源目录（${existingSourceCount} 个）`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => void handleRefreshAll()}
            disabled={isRefreshing}
            className="h-7 w-7 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 flex items-center justify-center cursor-pointer transition-colors disabled:opacity-50"
            title="重新扫描全部技能目录"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => {
              setBlankTargetRoot(sharedSkillsDir);
              setImportModalTab('blank');
            }}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium cursor-pointer transition-colors"
            title="新建空白技能 / Git 克隆 / 挂载本地目录"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>导入</span>
          </button>
        </div>
      </div>

      {/* 2. 主体双栏：左技能扁平列表 + 右详情/正文阅读与编辑 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 左栏扁平列表 */}
        <div className="w-[300px] xl:w-[340px] shrink-0 border-r border-[#ECECEE] bg-[#FAFAFA] overflow-y-auto p-2 space-y-2">
          {filteredSkills.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <Sparkles className="w-6 h-6 text-zinc-300 mx-auto" />
              <div className="text-[12.5px] text-zinc-500">没有匹配的技能</div>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSourceFilter('all');
                }}
                className="text-[11.5px] text-zinc-600 underline hover:text-zinc-900 cursor-pointer"
              >
                重置筛选
              </button>
            </div>
          ) : (
            <>
              {/* 套件折叠组：套件头只标一次来源与数量 */}
              {groupedList.suites.map((suite) => {
                const isCollapsed = Boolean(collapsedSuites[suite.suiteId]);
                const suiteSources = Array.from(new Set(suite.items.map((i) => i.sourceLabel))).join(
                  ' / '
                );
                return (
                  <div key={suite.suiteId}>
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedSuites((prev) => ({
                          ...prev,
                          [suite.suiteId]: !isCollapsed,
                        }))
                      }
                      className="w-full h-7 px-1.5 rounded-md flex items-center gap-1.5 text-left hover:bg-zinc-100/80 cursor-pointer transition-colors"
                      title="多技能套件：挂载总纲单入口后按文档懒加载其余子技能"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      )}
                      <Package className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                      <span className="text-[12px] font-semibold text-zinc-800 truncate">
                        {suite.suiteLabel}
                      </span>
                      <span className="text-[11px] text-zinc-400 whitespace-nowrap shrink-0">
                        · {suiteSources} · {suite.items.length}
                      </span>
                    </button>

                    {!isCollapsed && (
                      <div className="mt-px space-y-px">
                        {suite.items.map((item) => renderSkillRow(item, true))}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* 独立技能扁平列表 */}
              {groupedList.standalone.length > 0 && (
                <div className="space-y-px">
                  {groupedList.suites.length > 0 && (
                    <div className="h-6 px-2 flex items-center text-[11px] text-zinc-400">
                      独立技能 · {groupedList.standalone.length}
                    </div>
                  )}
                  {groupedList.standalone.map((item) => renderSkillRow(item))}
                </div>
              )}
            </>
          )}
        </div>

        {/* 右栏详情与正文区 */}
        <div className="flex-1 min-w-0 h-full flex flex-col bg-white overflow-hidden">
          {!selectedSkill ? (
            <div className="flex-1 flex flex-col items-center justify-center text-zinc-400 text-[13px] gap-2">
              <Layers className="w-8 h-8 text-zinc-200" />
              <span>从左侧选择一个技能查看详细规则与附属资源</span>
            </div>
          ) : (
            <>
              {/* 详情头部元数据 */}
              <div className="shrink-0 px-6 py-4 border-b border-[#ECECEE] space-y-2.5">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <h2 className="text-[16px] font-semibold text-zinc-900">
                      {selectedSkill.name}
                    </h2>
                    {selectedSkill.isSuiteEntry && (
                      <span className="px-2 py-0.5 rounded-full bg-zinc-900 text-white text-[10.5px] font-medium whitespace-nowrap">
                        套件总纲单入口
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 text-[11px] whitespace-nowrap">
                      {selectedSkill.sourceLabel}
                    </span>
                  </div>

                  {/* 动作按钮组 */}
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleSkillInSession(selectedSkill.dirPath)}
                      className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                        stagedSet.has(normPath(selectedSkill.dirPath))
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                          : 'bg-[#18181B] hover:bg-zinc-800 text-white'
                      }`}
                    >
                      {stagedSet.has(normPath(selectedSkill.dirPath)) ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>已选入本会话</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-3.5 h-3.5" />
                          <span>在本会话启用</span>
                        </>
                      )}
                    </button>

                    {!isEditing ? (
                      <button
                        type="button"
                        disabled={isLoadingDetail || !detail?.ok}
                        onClick={() => {
                          setEditDraft(detail?.content || '');
                          setIsEditing(true);
                        }}
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] text-zinc-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>编辑</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={isSavingEdit}
                          onClick={() => void handleSaveEdit()}
                          className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-medium disabled:opacity-50 cursor-pointer"
                        >
                          {isSavingEdit ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Save className="w-3.5 h-3.5" />
                          )}
                          <span>保存</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsEditing(false);
                            setEditDraft(detail?.content || '');
                          }}
                          className="h-8 px-2.5 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-[12px] text-zinc-600 cursor-pointer"
                        >
                          取消
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => void api?.openPathInExplorer(selectedSkill.dirPath)}
                      className="h-8 w-8 rounded-lg bg-white border border-zinc-200 hover:bg-zinc-50 text-zinc-500 hover:text-zinc-900 flex items-center justify-center cursor-pointer"
                      title="在资源管理器中打开所在文件夹"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>

                    {confirmDeleteDir === selectedSkill.dirPath ? (
                      <div className="inline-flex items-center gap-1 pl-1">
                        <button
                          type="button"
                          onClick={() => void handleDeleteSkill(selectedSkill)}
                          className="h-8 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11.5px] font-medium cursor-pointer"
                        >
                          确认移入回收站
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteDir(null)}
                          className="h-8 px-2 rounded-lg bg-zinc-100 text-zinc-600 text-[11.5px] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteDir(selectedSkill.dirPath)}
                        className="h-8 w-8 rounded-lg bg-white border border-zinc-200 hover:bg-red-50 hover:border-red-200 text-zinc-400 hover:text-red-600 flex items-center justify-center cursor-pointer"
                        title="移入回收站"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* 全宽描述文本，杜绝窄列纵向折字 */}
                <p className="text-[12.5px] text-zinc-600 leading-relaxed">
                  {selectedSkill.description}
                </p>

                {/* 路径行：共享库仅以克制的内联徽章提示 */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-zinc-500">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="font-mono truncate max-w-[520px]" title={selectedSkill.filePath}>
                      {selectedSkill.filePath}
                    </span>
                    {selectedSkill.sharedWithExternal && (
                      <span
                        className="px-1.5 rounded bg-amber-50 border border-amber-200/70 text-amber-700 text-[10.5px] leading-[16px] whitespace-nowrap shrink-0 cursor-help"
                        title={`位于跨 Agent 共享库（${sharedSkillsDir}），编辑或删除将同步影响 DSH 及所有共享此目录的 Agent。`}
                      >
                        DSH 共享
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-zinc-400">
                    开局目录 ~{formatTokenCount(selectedSkill.catalogTokensEst)} tok · 完整正文 ~
                    {formatTokenCount(selectedSkill.bodyTokensEst)} tok
                  </span>
                  {detail && detail.assets.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAssets((v) => !v)}
                      className="inline-flex items-center gap-1 text-blue-600 hover:underline cursor-pointer"
                    >
                      <span>附带 {selectedSkill.assetCount} 个资源文件</span>
                      {showAssets ? (
                        <ChevronDown className="w-3 h-3" />
                      ) : (
                        <ChevronRight className="w-3 h-3" />
                      )}
                    </button>
                  )}
                </div>

                {showAssets && detail && detail.assets.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-[#F8F9FA] border border-[#ECECEE] max-h-32 overflow-y-auto flex flex-wrap gap-1.5">
                    {detail.assets.map((rel) => (
                      <span
                        key={rel}
                        className="px-1.5 py-0.5 rounded bg-white border border-zinc-200/80 font-mono text-[10.5px] text-zinc-600"
                      >
                        {rel}
                      </span>
                    ))}
                    {selectedSkill.assetCount > detail.assets.length && (
                      <span className="text-[10.5px] text-zinc-400 self-center">
                        … 等共 {selectedSkill.assetCount} 个文件
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* 正文阅读或在线编辑器 */}
              <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
                {isLoadingDetail ? (
                  <div className="py-12 flex items-center justify-center gap-2 text-zinc-400 text-[12.5px]">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在加载 SKILL.md…</span>
                  </div>
                ) : isEditing ? (
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    spellCheck={false}
                    className="w-full h-full min-h-[420px] p-4 rounded-xl bg-[#FAFAFA] border border-zinc-200 font-mono text-[12.5px] leading-relaxed text-zinc-800 focus:outline-none focus:border-zinc-900 resize-none"
                  />
                ) : detail?.ok ? (
                  <div className="max-w-[820px]">
                    <MarkdownRenderer text={previewContent} />
                  </div>
                ) : (
                  <div className="text-[12.5px] text-red-600">
                    {detail?.error || '无法读取 SKILL.md 内容'}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* 弹窗 1：导入 / 新建技能 */}
      {importModalTab !== 'none' && (
        <div
          className="fixed inset-0 z-[80] bg-black/25 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => !isBusyImport && setImportModalTab('none')}
        >
          <div
            className="w-full max-w-[480px] rounded-2xl bg-white border border-[#ECECEE] shadow-[0_20px_50px_-12px_rgba(0,0,0,0.2)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[#ECECEE] flex items-center justify-between">
              <span className="text-[14px] font-semibold text-zinc-900">导入或新建技能</span>
              <button
                type="button"
                onClick={() => setImportModalTab('none')}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 pt-3 flex items-center gap-1.5">
              {(
                [
                  { id: 'blank', label: '新建空白 Skill', icon: Plus },
                  { id: 'git', label: '从 Git 仓库克隆', icon: GitBranch },
                  { id: 'folder', label: '挂载本地目录', icon: FolderPlus },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = importModalTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setImportModalTab(t.id)}
                    className={`flex-1 h-8 px-2 rounded-lg text-[12px] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#18181B] text-white font-medium'
                        : 'bg-[#F4F4F5] text-zinc-600 hover:text-zinc-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="p-5 space-y-3.5">
              {importModalTab === 'blank' && (
                <>
                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-zinc-700">
                      技能英文标识（文件夹名与 /skill: 命令名）
                    </label>
                    <input
                      type="text"
                      value={blankName}
                      onChange={(e) => setBlankName(e.target.value)}
                      placeholder="例如：pdf-review 或 sql-audit"
                      className="w-full h-9 px-3 rounded-lg bg-white border border-zinc-200 text-[12.5px] font-mono focus:outline-none focus:border-zinc-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-zinc-700">
                      适用场景描述（供模型按需触发判断）
                    </label>
                    <textarea
                      rows={3}
                      value={blankDesc}
                      onChange={(e) => setBlankDesc(e.target.value)}
                      placeholder="简述什么任务下应加载本技能，例如：审阅合同与 PDF 附件风险条款时使用…"
                      className="w-full p-2.5 rounded-lg bg-white border border-zinc-200 text-[12.5px] focus:outline-none focus:border-zinc-900 resize-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-zinc-700">存放位置</label>
                    <select
                      value={blankTargetRoot || sharedSkillsDir}
                      onChange={(e) => setBlankTargetRoot(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-white border border-zinc-200 text-[12px] text-zinc-800 focus:outline-none focus:border-zinc-900"
                    >
                      {writableRootOptions.map((s) => (
                        <option key={s.dirPath} value={s.dirPath}>
                          {s.label} — {s.dirPath}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="pt-1 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setImportModalTab('none')}
                      className="h-8 px-3 rounded-lg border border-zinc-200 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={isBusyImport || !blankName.trim()}
                      onClick={() => void handleCreateBlank()}
                      className="h-8 px-4 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium disabled:opacity-40 cursor-pointer"
                    >
                      {isBusyImport ? '创建中…' : '创建技能'}
                    </button>
                  </div>
                </>
              )}

              {importModalTab === 'git' && (
                <>
                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-zinc-700">
                      Git 仓库地址（支持 HTTPS、SSH 或 owner/repo）
                    </label>
                    <input
                      type="text"
                      value={gitRepoUrl}
                      onChange={(e) => setGitRepoUrl(e.target.value)}
                      placeholder="例如：anthropics/skills 或 https://github.com/..."
                      className="w-full h-9 px-3 rounded-lg bg-white border border-zinc-200 text-[12.5px] font-mono focus:outline-none focus:border-zinc-900"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[12px] font-medium text-zinc-700">克隆目标库</label>
                    <select
                      value={blankTargetRoot || sharedSkillsDir}
                      onChange={(e) => setBlankTargetRoot(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-lg bg-white border border-zinc-200 text-[12px] text-zinc-800 focus:outline-none focus:border-zinc-900"
                    >
                      {writableRootOptions.map((s) => (
                        <option key={s.dirPath} value={s.dirPath}>
                          {s.label} — {s.dirPath}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-[11.5px] text-zinc-400">
                    克隆完成后自动递归扫描仓库内所有 SKILL.md，不会自动注入新会话（保持 0 污染）。
                  </p>
                  <div className="pt-1 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setImportModalTab('none')}
                      className="h-8 px-3 rounded-lg border border-zinc-200 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={isBusyImport || !gitRepoUrl.trim()}
                      onClick={() => void handleImportGit()}
                      className="h-8 px-4 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium disabled:opacity-40 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {isBusyImport && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{isBusyImport ? '克隆中…' : '开始导入'}</span>
                    </button>
                  </div>
                </>
              )}

              {importModalTab === 'folder' && (
                <div className="space-y-3">
                  <p className="text-[12.5px] text-zinc-600 leading-relaxed">
                    直接挂载电脑上任意包含 <code className="font-mono text-[11.5px]">SKILL.md</code> 的文件夹（例如其他 Agent 的技能目录），<strong>不拷贝文件、零磁盘冗余</strong>，随时可移出。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handlePickExternalSourceDir()}
                    className="w-full h-10 rounded-xl bg-[#18181B] hover:bg-zinc-800 text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <FolderPlus className="w-4 h-4" />
                    <span>选择本地技能目录…</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 弹窗 2：来源目录管理 */}
      {isSourcesModalOpen && (
        <div
          className="fixed inset-0 z-[80] bg-black/25 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setIsSourcesModalOpen(false)}
        >
          <div
            className="w-full max-w-[540px] rounded-2xl bg-white border border-[#ECECEE] shadow-[0_20px_50px_-12px_rgba(0,0,0,0.2)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[#ECECEE] flex items-center justify-between">
              <span className="text-[14px] font-semibold text-zinc-900">已纳管的技能来源目录</span>
              <button
                type="button"
                onClick={() => setIsSourcesModalOpen(false)}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <div className="rounded-xl border border-[#ECECEE] divide-y divide-[#F1F2F4]">
                {sources.map((src) => (
                  <div
                    key={src.dirPath}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            src.exists ? 'bg-emerald-500' : 'bg-zinc-300'
                          }`}
                        />
                        <span className="text-[12.5px] font-medium text-zinc-800">{src.label}</span>
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 truncate" title={src.dirPath}>
                        {src.dirPath}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {src.exists && (
                        <button
                          type="button"
                          onClick={() => void api?.openPathInExplorer(src.dirPath)}
                          className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 cursor-pointer"
                          title="打开目录"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {src.removable && (
                        <button
                          type="button"
                          onClick={() => void handleRemoveSourceDir(src.dirPath)}
                          className="p-1.5 rounded-md text-zinc-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                          title="移出扫描列表（不删磁盘文件）"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => void handlePickExternalSourceDir()}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12px] font-medium cursor-pointer"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>挂载外部目录</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsSourcesModalOpen(false)}
                  className="h-8 px-3 rounded-lg border border-zinc-200 text-[12px] text-zinc-600 hover:bg-zinc-50 cursor-pointer"
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
