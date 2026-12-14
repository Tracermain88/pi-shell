/**
 * ============================================================
 * 【模块说明】右侧可拖拽「能力」栏（src/components/CapabilitiesPanel.tsx）
 * 【核心交互设计】
 *   1. 按会话隔离、默认零污染：新会话默认全部不选（Skills=0、MCP=0、工具按设置基线默认全关即纯 4 工具裸机）。
 *   2. 延迟生效防误触保护缓存：
 *      - 在此勾选或取消勾选任何项时，界面立刻反馈选中状态（暂存态），但**绝不立刻重启 Pi 进程**；
 *      - 若误触后取消或点击「还原」，0 重启、0 缓存损耗；
 *      - 只有当用户真正发出下一条消息时，才会按 Pi 官方原生 CLI 参数应用变更！
 *   3. 智能套件折叠：像 OfficeCLI 11 个官方技能自动折叠为一行，点击主勾选框默认挂载最轻量的 `officecli` 总纲单入口（~90 tok），
 *      展开后亦可按需勾选 `morph-ppt` 或任意单项子技能。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  FileCode2,
  Globe,
  Layers,
  Plug,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  TerminalSquare,
  Users,
  X,
} from 'lucide-react';
import type {
  BuiltinToolGroupId,
  PiEnvironmentSnapshot,
  SessionLoadout,
  SkillLibraryItem,
} from '../types/pi';

export interface CapabilitiesPanelProps {
  isOpen: boolean;
  width: number;
  /** 当前会话已真正生效的能力装载清单 */
  committedLoadout: SessionLoadout;
  /** 用户在右侧栏实时勾选的暂存清单（发出下条消息时才应用） */
  stagedLoadout: SessionLoadout;
  /** 是否存在尚未发送生效的暂存变更 */
  hasPendingChanges: boolean;
  /** 当前会话是否已有历史消息（用于诚实告知首轮零损耗 vs 续聊重建 1 次缓存） */
  hasConversation: boolean;
  /** 当前是否正在流式回复中 */
  isStreaming: boolean;
  /** 全量技能库条目 */
  skills: SkillLibraryItem[];
  /** 当前环境快照（用于读取 MCP 服务与规则文件列表） */
  envSnapshot: PiEnvironmentSnapshot | null;
  onUpdateStagedLoadout: (next: SessionLoadout) => void;
  onRevertStagedLoadout: () => void;
  onClearAllStaged: () => void;
  onInsertSkillCommand?: (skillName: string) => void;
  onOpenSkillsManager: () => void;
  onClose: () => void;
}

const TOOL_GROUP_META: Array<{
  id: BuiltinToolGroupId;
  label: string;
  desc: string;
  icon: React.FC<{ className?: string }>;
}> = [
  {
    id: 'web',
    label: '联网搜索与抓取',
    desc: 'web_search / web_fetch 实时检索网页',
    icon: Search,
  },
  {
    id: 'browser',
    label: '内置浏览器操控',
    desc: '操控右侧内置浏览器打开、截图与调试',
    icon: Globe,
  },
  {
    id: 'codemode',
    label: '代码编排沙箱',
    desc: 'Pi 原生 QuickJS 批量并行编排工具',
    icon: TerminalSquare,
  },
  {
    id: 'subagent',
    label: '只读子代理',
    desc: '大仓库调研外包子进程以省主会话上下文',
    icon: Users,
  },
  {
    id: 'interactive',
    label: '交互卡片与进度灯',
    desc: '选择题澄清卡片与多阶段任务步骤条',
    icon: SlidersHorizontal,
  },
];

function normPath(p: string): string {
  return p.trim().replace(/\//g, '\\').toLowerCase();
}

export const CapabilitiesPanel: React.FC<CapabilitiesPanelProps> = ({
  isOpen,
  width,
  committedLoadout,
  stagedLoadout,
  hasPendingChanges,
  hasConversation,
  isStreaming,
  skills,
  envSnapshot,
  onUpdateStagedLoadout,
  onRevertStagedLoadout,
  onClearAllStaged,
  onInsertSkillCommand,
  onOpenSkillsManager,
  onClose,
}) => {
  const [expandedSuites, setExpandedSuites] = useState<Record<string, boolean>>({});
  const [skillFilter, setSkillFilter] = useState('');

  const stagedSkillKeySet = useMemo(
    () => new Set(stagedLoadout.skills.map(normPath)),
    [stagedLoadout.skills]
  );
  const committedSkillKeySet = useMemo(
    () => new Set(committedLoadout.skills.map(normPath)),
    [committedLoadout.skills]
  );

  // 统计暂存态中已选能力总数（Skills + 工具分组 + MCP）
  const stagedSelectedCount =
    stagedLoadout.skills.length +
    stagedLoadout.toolGroups.length +
    stagedLoadout.mcpServers.length;

  // 将技能拆分为「套件分组」与「独立技能」，并按搜索词过滤
  const { suites, standaloneSkills } = useMemo(() => {
    const q = skillFilter.trim().toLowerCase();
    const filtered = q
      ? skills.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q) ||
            (s.suiteLabel || '').toLowerCase().includes(q)
        )
      : skills;

    const suiteMap = new Map<
      string,
      {
        suiteId: string;
        suiteLabel: string;
        entry?: SkillLibraryItem;
        items: SkillLibraryItem[];
        hasStarred: boolean;
      }
    >();
    const standalone: SkillLibraryItem[] = [];

    for (const item of filtered) {
      if (item.suiteId) {
        let group = suiteMap.get(item.suiteId);
        if (!group) {
          group = {
            suiteId: item.suiteId,
            suiteLabel: item.suiteLabel || item.suiteId,
            items: [],
            hasStarred: false,
          };
          suiteMap.set(item.suiteId, group);
        }
        group.items.push(item);
        if (item.isSuiteEntry) group.entry = item;
        if (item.starred) group.hasStarred = true;
      } else {
        standalone.push(item);
      }
    }

    const suiteList = Array.from(suiteMap.values()).sort((a, b) => {
      if (a.hasStarred !== b.hasStarred) return a.hasStarred ? -1 : 1;
      return a.suiteLabel.localeCompare(b.suiteLabel);
    });

    return { suites: suiteList, standaloneSkills: standalone };
  }, [skills, skillFilter]);

  if (!isOpen) return null;

  const toggleSkillPath = (dirPath: string) => {
    const key = normPath(dirPath);
    const exists = stagedSkillKeySet.has(key);
    const nextSkills = exists
      ? stagedLoadout.skills.filter((p) => normPath(p) !== key)
      : [...stagedLoadout.skills, dirPath];
    onUpdateStagedLoadout({ ...stagedLoadout, skills: nextSkills });
  };

  /** 点击套件主开关：未选任何子项时默认勾选最轻量的「总纲单入口 (~90 tok)」；已选任何子项时一键取消整套 */
  const toggleSuiteMaster = (suite: {
    entry?: SkillLibraryItem;
    items: SkillLibraryItem[];
  }) => {
    const suiteKeys = new Set(suite.items.map((i) => normPath(i.dirPath)));
    const anySelected = suite.items.some((i) => stagedSkillKeySet.has(normPath(i.dirPath)));
    if (anySelected) {
      onUpdateStagedLoadout({
        ...stagedLoadout,
        skills: stagedLoadout.skills.filter((p) => !suiteKeys.has(normPath(p))),
      });
    } else {
      const target = suite.entry || suite.items[0];
      if (!target) return;
      onUpdateStagedLoadout({
        ...stagedLoadout,
        skills: [...stagedLoadout.skills, target.dirPath],
      });
    }
  };

  const toggleToolGroup = (groupId: BuiltinToolGroupId) => {
    const has = stagedLoadout.toolGroups.includes(groupId);
    const nextGroups = has
      ? stagedLoadout.toolGroups.filter((g) => g !== groupId)
      : [...stagedLoadout.toolGroups, groupId];
    onUpdateStagedLoadout({ ...stagedLoadout, toolGroups: nextGroups });
  };

  const toggleMcpServer = (serverName: string) => {
    const has = stagedLoadout.mcpServers.includes(serverName);
    const nextMcp = has
      ? stagedLoadout.mcpServers.filter((m) => m !== serverName)
      : [...stagedLoadout.mcpServers, serverName];
    onUpdateStagedLoadout({ ...stagedLoadout, mcpServers: nextMcp });
  };

  const mcpServers = envSnapshot?.mcpServers || [];
  const ruleFiles = envSnapshot?.ruleFiles || [];

  return (
    <aside
      data-capabilities-panel="true"
      style={{ width: `${width}px` }}
      className="shrink-0 h-full bg-[#FAFAFA] border-l border-[#ECECEE] flex flex-col select-none overflow-hidden"
    >
      {/* 1. 顶部极简标题栏 */}
      <div className="h-10 shrink-0 px-3 border-b border-[#ECECEE] bg-white flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
          <span className="text-[12.5px] font-semibold text-zinc-900 truncate">本会话能力</span>
          {stagedSelectedCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-zinc-100 text-zinc-700 text-[10.5px] font-mono tabular-nums">
              {stagedSelectedCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {stagedSelectedCount > 0 && (
            <button
              type="button"
              onClick={onClearAllStaged}
              className="px-1.5 py-0.5 rounded text-[11px] text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition-colors cursor-pointer"
              title="一键清空本会话全部额外能力，回到纯 4 工具裸机"
            >
              清空
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-800 hover:bg-zinc-100 transition-colors cursor-pointer"
            title="收起能力栏"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 2. 延迟生效状态提示条（核心防误触保护） */}
      {hasPendingChanges ? (
        <div
          data-loadout-pending="true"
          className="px-3 py-2 bg-amber-50/85 border-b border-amber-200/70 flex items-start justify-between gap-2"
        >
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-amber-900">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
              <span>已暂存 · 发送消息后生效</span>
            </div>
            <p className="text-[10.5px] text-amber-700/90 leading-snug">
              {isStreaming
                ? '当前回复不受打扰，将在你发下条消息时启用'
                : hasConversation
                  ? '现在取消不损缓存；发出后将按新能力续接（重建 1 次缓存）'
                  : '现在取消零损耗；发出首条消息时按此清单启动'}
            </p>
          </div>
          <button
            type="button"
            onClick={onRevertStagedLoadout}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-amber-200 hover:bg-amber-100/60 text-[10.5px] font-medium text-amber-800 shrink-0 cursor-pointer transition-colors"
            title="撤销未发送的暂存改动"
          >
            <RotateCcw className="w-2.5 h-2.5" />
            <span>还原</span>
          </button>
        </div>
      ) : (
        <div className="px-3 py-1.5 bg-white/70 border-b border-[#F1F2F4] flex items-center justify-between gap-2 text-[11px] text-zinc-500">
          <span className="truncate">
            {stagedSelectedCount === 0
              ? '纯原生裸机（仅 read / bash / edit / write）'
              : `已生效 ${stagedSelectedCount} 项 · 仅作用于当前会话`}
          </span>
        </div>
      )}

      {/* 3. 主体可滚动能力清单 */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-4">
        {/* 分区 A：技能（Skills） */}
        <section className="space-y-1.5">
          <div className="px-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-zinc-400">
              技能 Skills ({stagedLoadout.skills.length}/{skills.length})
            </span>
            {skills.length > 6 && (
              <input
                type="text"
                value={skillFilter}
                onChange={(e) => setSkillFilter(e.target.value)}
                placeholder="筛选…"
                className="w-24 h-5 px-1.5 rounded bg-white border border-zinc-200/80 text-[10.5px] text-zinc-700 placeholder:text-zinc-400 focus:outline-none focus:border-zinc-400"
              />
            )}
          </div>

          {skills.length === 0 ? (
            <div className="px-2.5 py-3 rounded-lg bg-white border border-[#ECECEE] text-[11.5px] text-zinc-400 text-center">
              暂无已发现技能，可点击底部前往技能库导入
            </div>
          ) : (
            <div className="space-y-1">
              {/* 套件折叠行（如 OfficeCLI 办公套件） */}
              {suites.map((suite) => {
                const selectedInSuite = suite.items.filter((i) =>
                  stagedSkillKeySet.has(normPath(i.dirPath))
                );
                const isChecked = selectedInSuite.length > 0;
                const isExpanded = Boolean(expandedSuites[suite.suiteId] || skillFilter.trim());
                const entryTok = suite.entry?.catalogTokensEst ?? 90;

                return (
                  <div
                    key={suite.suiteId}
                    className={`rounded-lg border transition-colors ${
                      isChecked
                        ? 'bg-white border-zinc-300 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                        : 'bg-white/80 border-[#ECECEE] hover:border-zinc-300/80'
                    }`}
                  >
                    <div className="px-2 py-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedSuites((prev) => ({
                            ...prev,
                            [suite.suiteId]: !isExpanded,
                          }))
                        }
                        className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 cursor-pointer shrink-0"
                        title={isExpanded ? '收起套件子项' : '展开查看全部子技能'}
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        data-cap-suite={suite.suiteId}
                        onClick={() => toggleSuiteMaster(suite)}
                        className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[12px] font-medium text-zinc-800 truncate">
                              {suite.suiteLabel}
                            </span>
                            <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                              {isChecked
                                ? `已选 ${selectedInSuite.length}`
                                : `~${entryTok}t`}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                            {isChecked
                              ? selectedInSuite.map((s) => s.name).join(', ')
                              : `默认挂总纲单入口，按文档懒加载 (${suite.items.length} 项)`}
                          </div>
                        </div>

                        <span
                          className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                            isChecked ? 'bg-[#18181B]' : 'bg-zinc-200'
                          }`}
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                              isChecked ? 'translate-x-[14px]' : 'translate-x-[2px]'
                            }`}
                          />
                        </span>
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="px-2 pb-2 pt-1 border-t border-[#F1F2F4] space-y-0.5">
                        {suite.items.map((item) => {
                          const checked = stagedSkillKeySet.has(normPath(item.dirPath));
                          const activeCommitted = committedSkillKeySet.has(normPath(item.dirPath));
                          return (
                            <div
                              key={item.id}
                              className="group flex items-center gap-1.5 px-1.5 py-1 rounded-md hover:bg-zinc-50 transition-colors"
                            >
                              <label className="flex-1 min-w-0 flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleSkillPath(item.dirPath)}
                                  className="w-3.5 h-3.5 rounded border-zinc-300 accent-[#18181B] cursor-pointer shrink-0"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1">
                                    <span className="text-[11.5px] text-zinc-800 truncate">
                                      {item.name}
                                    </span>
                                    {item.isSuiteEntry && (
                                      <span className="px-1 py-px rounded bg-zinc-100 text-zinc-600 text-[9.5px] shrink-0">
                                        单入口
                                      </span>
                                    )}
                                    {item.assetCount > 0 && (
                                      <span className="px-1 py-px rounded bg-blue-50 text-blue-600 text-[9.5px] shrink-0">
                                        +{item.assetCount}资源
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </label>

                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                                ~{item.catalogTokensEst}t
                              </span>

                              {activeCommitted && onInsertSkillCommand && (
                                <button
                                  type="button"
                                  onClick={() => onInsertSkillCommand(item.name)}
                                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/70 transition-all cursor-pointer shrink-0"
                                  title={`往输入框填入 /skill:${item.name}`}
                                >
                                  <CornerDownLeft className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* 独立技能行 */}
              {standaloneSkills.map((item) => {
                const checked = stagedSkillKeySet.has(normPath(item.dirPath));
                const activeCommitted = committedSkillKeySet.has(normPath(item.dirPath));
                return (
                  <div
                    key={item.id}
                    className={`group px-2.5 py-2 rounded-lg border flex items-center gap-2 transition-colors ${
                      checked
                        ? 'bg-white border-zinc-300 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                        : 'bg-white/80 border-[#ECECEE] hover:border-zinc-300/80'
                    }`}
                  >
                    <button
                      type="button"
                      data-cap-skill={item.name}
                      onClick={() => toggleSkillPath(item.dirPath)}
                      className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1">
                          {item.starred && (
                            <Star className="w-3 h-3 text-amber-500 fill-amber-400 shrink-0" />
                          )}
                          <span className="text-[12px] font-medium text-zinc-800 truncate">
                            {item.name}
                          </span>
                          <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                            ~{item.catalogTokensEst}t
                          </span>
                        </div>
                        <div className="text-[10.5px] text-zinc-400 truncate mt-0.5">
                          {item.sourceLabel} · {item.description}
                        </div>
                      </div>

                      <span
                        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                          checked ? 'bg-[#18181B]' : 'bg-zinc-200'
                        }`}
                      >
                        <span
                          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                            checked ? 'translate-x-[14px]' : 'translate-x-[2px]'
                          }`}
                        />
                      </span>
                    </button>

                    {activeCommitted && onInsertSkillCommand && (
                      <button
                        type="button"
                        onClick={() => onInsertSkillCommand(item.name)}
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-zinc-400 hover:text-zinc-900 hover:bg-zinc-200/70 transition-all cursor-pointer shrink-0"
                        title={`往输入框填入 /skill:${item.name}`}
                      >
                        <CornerDownLeft className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 分区 B：内置扩展工具包（5 项） */}
        <section className="space-y-1.5">
          <div className="px-1 flex items-center justify-between">
            <span className="text-[11px] font-medium text-zinc-400">
              内置工具 ({stagedLoadout.toolGroups.length}/{TOOL_GROUP_META.length})
            </span>
          </div>

          <div className="rounded-lg border border-[#ECECEE] bg-white divide-y divide-[#F1F2F4]">
            {TOOL_GROUP_META.map((tool) => {
              const Icon = tool.icon;
              const checked = stagedLoadout.toolGroups.includes(tool.id);
              return (
                <button
                  key={tool.id}
                  type="button"
                  data-cap-tool={tool.id}
                  onClick={() => toggleToolGroup(tool.id)}
                  className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#FAFAFA] transition-colors cursor-pointer"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <Icon
                      className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                        checked ? 'text-zinc-900' : 'text-zinc-400'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-zinc-800 truncate">
                        {tool.label}
                      </div>
                      <div className="text-[10.5px] text-zinc-400 truncate">{tool.desc}</div>
                    </div>
                  </div>

                  <span
                    className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                      checked ? 'bg-[#18181B]' : 'bg-zinc-200'
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                        checked ? 'translate-x-[14px]' : 'translate-x-[2px]'
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 分区 C：MCP 外部服务 */}
        {mcpServers.length > 0 && (
          <section className="space-y-1.5">
            <div className="px-1">
              <span className="text-[11px] font-medium text-zinc-400">
                MCP 服务 ({stagedLoadout.mcpServers.length}/{mcpServers.length})
              </span>
            </div>

            <div className="rounded-lg border border-[#ECECEE] bg-white divide-y divide-[#F1F2F4]">
              {mcpServers.map((srv) => {
                const checked = stagedLoadout.mcpServers.includes(srv.name);
                return (
                  <button
                    key={srv.name}
                    type="button"
                    data-cap-mcp={srv.name}
                    onClick={() => toggleMcpServer(srv.name)}
                    className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[#FAFAFA] transition-colors cursor-pointer"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <Plug
                        className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                          checked ? 'text-zinc-900' : 'text-zinc-400'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[12px] font-medium text-zinc-800 truncate">
                            {srv.name}
                          </span>
                          <span className="px-1 py-px rounded bg-zinc-100 text-zinc-500 text-[9.5px] font-mono">
                            {srv.exposure}
                          </span>
                        </div>
                        <div className="text-[10.5px] text-zinc-400 truncate">
                          {srv.description || srv.target}
                        </div>
                      </div>
                    </div>

                    <span
                      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                        checked ? 'bg-[#18181B]' : 'bg-zinc-200'
                      }`}
                    >
                      <span
                        className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                          checked ? 'translate-x-[14px]' : 'translate-x-[2px]'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 分区 D：规则文件（仅存在 AGENTS.md / CLAUDE.md 时显现） */}
        {ruleFiles.length > 0 && (
          <section className="space-y-1.5">
            <div className="px-1">
              <span className="text-[11px] font-medium text-zinc-400">
                规则文件 ({ruleFiles.length})
              </span>
            </div>

            <button
              type="button"
              onClick={() =>
                onUpdateStagedLoadout({
                  ...stagedLoadout,
                  contextFiles: !stagedLoadout.contextFiles,
                })
              }
              className="w-full px-2.5 py-2 rounded-lg border border-[#ECECEE] bg-white hover:bg-[#FAFAFA] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-start gap-2 min-w-0">
                <FileCode2
                  className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                    stagedLoadout.contextFiles ? 'text-zinc-900' : 'text-zinc-400'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-zinc-800 truncate">
                    加载 AGENTS.md 规则
                  </div>
                  <div className="text-[10.5px] text-zinc-400 truncate">
                    {ruleFiles.map((r) => r.label).join(' · ')}
                  </div>
                </div>
              </div>

              <span
                className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                  stagedLoadout.contextFiles ? 'bg-[#18181B]' : 'bg-zinc-200'
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                    stagedLoadout.contextFiles ? 'translate-x-[14px]' : 'translate-x-[2px]'
                  }`}
                />
              </span>
            </button>
          </section>
        )}
      </div>

      {/* 4. 底部直达完整技能库管理 */}
      <div className="p-2 border-t border-[#ECECEE] bg-white">
        <button
          type="button"
          onClick={onOpenSkillsManager}
          className="w-full h-8 px-2.5 rounded-lg text-[12px] text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 flex items-center justify-between transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-zinc-500" />
            <span>管理技能库与来源</span>
          </span>
          <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
        </button>
      </div>
    </aside>
  );
};
