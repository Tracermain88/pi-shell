/**
 * ============================================================
 * 【模块说明】第 0 层：开局装备与系统提示词底座（src/components/trace/TraceLoadoutBar.tsx）
 * 【核心职责】
 *   1. 默认折叠为紧凑单行状态条，凝练展示 4 枚清晰微胶囊：
 *      「身份与工作区」「规矩 AGENTS.md」「工具箱」「待命/点亮技能」，
 *      右侧提供「查看系统提示词」一键直达第 3 层检查器；
 *   2. 展开后呈现清爽四格白话卡片，完整列出每份规矩文件、MCP 暴露策略（中文白话）、
 *      点亮 vs 待命技能对比，并醒目列出中途环境热变更补丁（点击直达对应补丁节点）。
 * ============================================================
 */
import React, { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileText,
  FolderOpen,
  Globe,
  ScrollText,
  Settings,
  Wrench,
  Zap,
} from 'lucide-react';
import type { TraceLoadoutLayer } from '../../types/trace';
import { formatTokenCount, formatTraceClock, shortPathBase } from './traceUiUtils';

export interface TraceLoadoutBarProps {
  /** 第 0 层完整开局装备数据 */
  loadout: TraceLoadoutLayer;
  /** 当前右侧检查器选中的节点 ID（用于微弱高亮对应入口） */
  selectedNodeId?: string | null;
  /** 点击「查看系统提示词」或中途热变更补丁，选中并定位对应节点 */
  onSelectNode: (nodeId: string) => void;
  /** 点击规则文件或 SKILL.md 时在右侧文件预览面板打开 */
  onPreviewFile?: (filePath: string) => void;
  /** 快捷前往设置里的「扩展与习惯」页签 */
  onOpenExtensionsSettings?: () => void;
}

export const TraceLoadoutBar: React.FC<TraceLoadoutBarProps> = ({
  loadout,
  selectedNodeId,
  onSelectNode,
  onPreviewFile,
  onOpenExtensionsSettings,
}) => {
  const [expanded, setExpanded] = useState(false);

  const hotPatches = loadout.patches.filter((p) => !p.isInitial);
  const enabledMcpCount = loadout.mcpServers.filter((m) => m.enabled).length;
  const litSkillCount = loadout.skills.filter((s) => s.hitCount > 0).length;
  const totalSkillCount = loadout.skills.length;
  const modelDisplay = loadout.identity.modelId || loadout.identity.modelName || '未选模型';
  const thinkingDisplay = loadout.identity.thinkingLevel || 'off';
  const workspaceShort = shortPathBase(loadout.identity.cwd);

  const isInitialSystemSelected =
    Boolean(loadout.initialSystemNodeId) && selectedNodeId === loadout.initialSystemNodeId;

  // 技能排序：本场已点亮排最前，其余按字母序
  const sortedSkills = [...loadout.skills].sort((a, b) => {
    if (a.hitCount > 0 && b.hitCount === 0) return -1;
    if (a.hitCount === 0 && b.hitCount > 0) return 1;
    return b.hitCount - a.hitCount || a.name.localeCompare(b.name);
  });

  // MCP 排序：已调用 > 已启用 > 已停用
  const sortedMcps = [...loadout.mcpServers].sort((a, b) => {
    if (a.hitCount !== b.hitCount) return b.hitCount - a.hitCount;
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <section className="@container rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/85 transition-colors">
      {/* ==================== 1. 紧凑单行折叠装备栏 ==================== */}
      <div className="px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0 flex-1">
          {/* 展开/收起触发区 */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1 pr-1 py-0.5 rounded-md text-[11.5px] font-medium text-zinc-700 hover:text-zinc-950 transition-colors cursor-pointer shrink-0"
            title={expanded ? '收起开局装备详情' : '展开查看本场 AI 规矩、工具箱与技能清单'}
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
            )}
            <span>开局装备</span>
          </button>

          {/* 胶囊 1：身份与工作区 */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={`模型：${modelDisplay}\n思考强度：${thinkingDisplay}\n工作区：${loadout.identity.cwd || '未知'}`}
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white border border-[#ECECEE] text-[11px] text-zinc-700 hover:border-zinc-300 transition-colors cursor-pointer max-w-[260px]"
          >
            <Cpu className="w-3 h-3 text-zinc-400 shrink-0" />
            <span className="font-mono text-[10.5px] truncate">{modelDisplay}</span>
            <span className="text-zinc-300">·</span>
            <span className="text-zinc-500 shrink-0">{thinkingDisplay}</span>
            {workspaceShort && (
              <>
                <span className="text-zinc-300 hidden sm:inline">·</span>
                <span className="text-zinc-500 truncate hidden sm:inline max-w-[96px]">
                  {workspaceShort}
                </span>
              </>
            )}
          </button>

          {/* 胶囊 2：规矩 AGENTS.md */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={
              loadout.ruleFiles.length > 0
                ? `已装载规矩：${loadout.ruleFiles.map((r) => r.label).join('、')}`
                : '暂未检测到 AGENTS.md 等规矩文件'
            }
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer ${
              loadout.ruleFiles.length > 0
                ? 'bg-amber-50/70 border-amber-200/70 text-amber-900 hover:border-amber-300'
                : 'bg-white border-[#ECECEE] text-zinc-500 hover:border-zinc-300'
            }`}
          >
            <FileText className="w-3 h-3 shrink-0 opacity-80" />
            <span>规矩 {loadout.ruleFiles.length}</span>
          </button>

          {/* 胶囊 3：随身工具箱 */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={`已声明工具 ${loadout.activeTools.length} 个（内置 ${loadout.toolGroups.builtin.length} / MCP ${loadout.toolGroups.mcp.length} / 扩展 ${loadout.toolGroups.extension.length}）；已启用 MCP 连接器 ${enabledMcpCount} 个`}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#ECECEE] text-[11px] text-zinc-700 hover:border-zinc-300 transition-colors cursor-pointer"
          >
            <Wrench className="w-3 h-3 text-zinc-400 shrink-0" />
            <span>工具箱 {loadout.activeTools.length}</span>
            {loadout.mcpServers.length > 0 && (
              <span className="text-[10px] text-cyan-700 font-medium">
                · MCP {enabledMcpCount}
              </span>
            )}
          </button>

          {/* 胶囊 4：待命/点亮技能 */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={
              totalSkillCount > 0
                ? `本场已点亮 ${litSkillCount} 个技能，共 ${totalSkillCount} 个可用技能`
                : '暂未配置可用技能包'
            }
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer ${
              litSkillCount > 0
                ? 'bg-emerald-50/80 border-emerald-200/80 text-emerald-800 font-medium hover:border-emerald-300'
                : 'bg-white border-[#ECECEE] text-zinc-600 hover:border-zinc-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                litSkillCount > 0 ? 'bg-emerald-500' : 'bg-zinc-300'
              }`}
            />
            <BookOpen className="w-3 h-3 shrink-0 opacity-80" />
            <span>
              技能 {litSkillCount}/{totalSkillCount}
            </span>
          </button>

          {/* 中途热变更徽章（仅发生热更新时出现，点击直达最近一次热补丁节点） */}
          {hotPatches.length > 0 && (
            <button
              type="button"
              onClick={() => onSelectNode(hotPatches[hotPatches.length - 1].id)}
              title="点击在右侧检查器查看最近一次中途环境热更新 Diff"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-50 border border-violet-200/80 text-[11px] text-violet-700 font-medium hover:bg-violet-100/70 transition-colors cursor-pointer"
            >
              <Zap className="w-2.5 h-2.5 shrink-0" />
              <span>热变更 {hotPatches.length}</span>
            </button>
          )}
        </div>

        {/* 右侧：直达「查看系统提示词」按钮 */}
        <div className="flex items-center gap-1 shrink-0">
          {loadout.initialSystemNodeId ? (
            <button
              type="button"
              onClick={() => onSelectNode(loadout.initialSystemNodeId!)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition-colors cursor-pointer ${
                isInitialSystemSelected
                  ? 'bg-zinc-900 text-white border-zinc-900'
                  : 'bg-white text-zinc-700 border-[#ECECEE] hover:border-zinc-300 hover:text-zinc-950'
              }`}
              title="在右侧详情检查器中分段阅读完整系统提示词与初始工具定义"
            >
              <ScrollText className="w-3.5 h-3.5 shrink-0" />
              <span>查看系统提示词</span>
              {loadout.totalPromptEstimatedTokens > 0 && (
                <span
                  className={`font-mono text-[10px] ${
                    isInitialSystemSelected ? 'text-zinc-300' : 'text-zinc-400'
                  }`}
                >
                  ~{formatTokenCount(loadout.totalPromptEstimatedTokens)}
                </span>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-zinc-500 hover:text-zinc-800 hover:bg-white border border-transparent hover:border-[#ECECEE] transition-colors cursor-pointer"
              title="首条消息发送后将落盘完整系统提示词"
            >
              <ScrollText className="w-3 h-3" />
              <span>{expanded ? '收起装备' : '装备详情'}</span>
            </button>
          )}

          {onOpenExtensionsSettings && (
            <button
              type="button"
              onClick={onOpenExtensionsSettings}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-800 hover:bg-white transition-colors cursor-pointer"
              title="管理 AGENTS.md、MCP 与 Skills 配置"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* ==================== 2. 展开态：清爽四格白话卡片 ==================== */}
      {expanded && (
        <div className="px-3 pb-3 pt-2 border-t border-[#ECECEE] bg-white rounded-b-xl space-y-2.5">
          <div className="grid grid-cols-1 @[520px]:grid-cols-2 gap-2.5">
            {/* 格子 1：身份与工作区 */}
            <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/55 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
                  <Cpu className="w-3.5 h-3.5 text-zinc-500" />
                  身份与工作区
                </span>
                {loadout.sections.length > 0 && (
                  <span className="text-[10.5px] font-mono text-zinc-400">
                    {loadout.sections.length} 段 · ~{formatTokenCount(loadout.totalPromptEstimatedTokens)} tok
                  </span>
                )}
              </div>

              <div className="space-y-1 text-[11.5px] text-zinc-600">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400 shrink-0">当前模型</span>
                  <span className="font-mono text-[11px] text-zinc-800 truncate" title={modelDisplay}>
                    {modelDisplay}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400 shrink-0">思考强度</span>
                  <span className="text-zinc-800">
                    {thinkingDisplay}
                    {loadout.identity.provider ? (
                      <span className="text-zinc-400 ml-1">({loadout.identity.provider})</span>
                    ) : null}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400 shrink-0 inline-flex items-center gap-1">
                    <FolderOpen className="w-3 h-3" />
                    工作目录
                  </span>
                  <span
                    className="font-mono text-[10.5px] text-zinc-700 truncate max-w-[220px]"
                    title={loadout.identity.cwd || '未指定'}
                  >
                    {loadout.identity.cwd || '未指定'}
                  </span>
                </div>
              </div>
            </div>

            {/* 格子 2：遵守的规矩（AGENTS.md / CLAUDE.md） */}
            <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/55 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
                  <FileText className="w-3.5 h-3.5 text-amber-600" />
                  遵守的规矩
                </span>
                <span className="text-[10.5px] text-zinc-400">
                  {loadout.ruleFiles.length > 0 ? `${loadout.ruleFiles.length} 份规则` : '未配置'}
                </span>
              </div>

              {loadout.ruleFiles.length === 0 ? (
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  当前工作区未检测到 AGENTS.md 或项目规则文件，AI 仅遵循默认通用行为规范。
                </p>
              ) : (
                <div className="space-y-1.5 max-h-28 overflow-y-auto pr-0.5">
                  {loadout.ruleFiles.map((rule) => (
                    <div
                      key={rule.filePath}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <button
                        type="button"
                        data-file-path={rule.filePath}
                        onClick={() => onPreviewFile?.(rule.filePath)}
                        title={`点击预览规则文件\n${rule.filePath}`}
                        className="inline-flex items-center gap-1.5 min-w-0 text-left text-zinc-700 hover:text-zinc-950 cursor-pointer"
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            rule.hitCount > 0
                              ? 'bg-emerald-500'
                              : rule.inSystemPrompt
                                ? 'bg-amber-500'
                                : 'bg-zinc-300'
                          }`}
                        />
                        <span className="font-mono text-[10.5px] truncate">{rule.label}</span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0 text-[10px]">
                        <span className="px-1.5 py-[1px] rounded bg-white border border-[#ECECEE] text-zinc-500">
                          {rule.scope === 'global' ? '全局' : '项目'}
                        </span>
                        {rule.inSystemPrompt && (
                          <span className="px-1.5 py-[1px] rounded bg-amber-50 text-amber-800">
                            开局已装
                          </span>
                        )}
                        {rule.hitCount > 0 && (
                          <span className="px-1.5 py-[1px] rounded bg-emerald-50 text-emerald-700 font-mono">
                            ×{rule.hitCount}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 格子 3：随身工具箱与 MCP 连接器 */}
            <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/55 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
                  <Wrench className="w-3.5 h-3.5 text-emerald-600" />
                  随身工具箱与 MCP
                </span>
                <span className="text-[10.5px] text-zinc-400">
                  内置 {loadout.toolGroups.builtin.length}
                  {loadout.toolGroups.extension.length > 0
                    ? ` · 扩展 ${loadout.toolGroups.extension.length}`
                    : ''}
                </span>
              </div>

              {sortedMcps.length === 0 ? (
                <p className="text-[11px] text-zinc-500 leading-relaxed">
                  已装备 {loadout.toolGroups.builtin.length} 个 Pi 内置基础工具（读写改文件、终端命令与搜索），未挂载外部 MCP 连接器。
                </p>
              ) : (
                <div className="space-y-1.5 max-h-28 overflow-y-auto pr-0.5">
                  {sortedMcps.map((mcp) => (
                    <div
                      key={mcp.name}
                      className="flex items-center justify-between gap-2 text-[11px]"
                      title={mcp.description || `${mcp.name} · ${mcp.exposureLabel}`}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            !mcp.enabled
                              ? 'bg-zinc-300'
                              : mcp.hitCount > 0
                                ? 'bg-emerald-500'
                                : 'bg-cyan-500'
                          }`}
                        />
                        <Globe className="w-3 h-3 text-zinc-400 shrink-0" />
                        <span
                          className={`truncate font-medium ${
                            mcp.enabled ? 'text-zinc-800' : 'text-zinc-400 line-through'
                          }`}
                        >
                          {mcp.name}
                        </span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0 text-[10px]">
                        <span
                          title={mcp.enabled ? mcp.exposureLabel : '已停用'}
                          className="px-1.5 py-[1px] rounded bg-white border border-[#ECECEE] text-zinc-500"
                        >
                          {!mcp.enabled
                            ? '已停用'
                            : mcp.exposure === 'deferred'
                              ? '按需检索'
                              : mcp.exposure === 'direct'
                                ? '直连可用'
                                : mcp.exposure === 'codemode'
                                  ? '脚本调用'
                                  : '隐藏'}
                        </span>
                        {mcp.hitCount > 0 && (
                          <span className="px-1.5 py-[1px] rounded bg-emerald-50 text-emerald-700 font-mono">
                            ×{mcp.hitCount}
                          </span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 格子 4：待命与点亮技能包 */}
            <div className="rounded-xl border border-[#ECECEE] bg-[#F8F9FA]/55 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-zinc-800">
                  <BookOpen className="w-3.5 h-3.5 text-violet-600" />
                  技能包（已点亮 vs 待命）
                </span>
                <span className="text-[10.5px] text-zinc-400">
                  已点亮 {litSkillCount} / 共 {totalSkillCount}
                </span>
              </div>

              {sortedSkills.length === 0 ? (
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  当前未发现已安装的 Skills 指南包。
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {sortedSkills.map((sk) => {
                    const isLit = sk.hitCount > 0;
                    return (
                      <button
                        key={sk.filePath || sk.name}
                        type="button"
                        data-file-path={sk.filePath || undefined}
                        onClick={() => sk.filePath && onPreviewFile?.(sk.filePath)}
                        title={`${sk.name}${sk.description ? `\n${sk.description}` : ''}\n${
                          isLit ? `本场已点亮调用 ${sk.hitCount} 次` : '待命中（暂未调用）'
                        }\n点击预览 SKILL.md`}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border transition-colors cursor-pointer ${
                          isLit
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-medium hover:border-emerald-300'
                            : 'bg-white border-[#ECECEE] text-zinc-500 hover:border-zinc-300 hover:text-zinc-800'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isLit ? 'bg-emerald-500' : 'bg-zinc-300'
                          }`}
                        />
                        <span className="truncate max-w-[140px]">{sk.name}</span>
                        {isLit && <span className="font-mono text-[10px]">×{sk.hitCount}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 中途环境热变更补丁清单（点击直达对应补丁节点查看 Diff） */}
          {hotPatches.length > 0 && (
            <div className="rounded-xl border border-violet-200/70 bg-violet-50/40 px-3 py-2 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-violet-800">
                <span className="inline-flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-violet-600" />
                  本场中途环境热变更（共 {hotPatches.length} 次）
                </span>
                <span className="text-[10.5px] text-violet-600/80">点击查看分段 Diff 与增删工具</span>
              </div>
              <div className="space-y-1">
                {hotPatches.map((patch, idx) => {
                  const active = selectedNodeId === patch.id;
                  return (
                    <button
                      key={patch.id}
                      type="button"
                      onClick={() => onSelectNode(patch.id)}
                      className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[11.5px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-violet-100/90 text-violet-950 font-medium'
                          : 'bg-white/80 hover:bg-white text-zinc-700 border border-violet-200/50'
                      }`}
                    >
                      <span className="truncate">
                        <span className="font-mono text-[10.5px] text-violet-600 mr-1.5">
                          #{idx + 1}
                        </span>
                        {patch.summary}
                      </span>
                      <span className="text-[10.5px] font-mono text-zinc-400 shrink-0">
                        {formatTraceClock(patch.timestamp)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
