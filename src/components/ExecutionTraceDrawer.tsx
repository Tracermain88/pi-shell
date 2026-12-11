/**
 * ============================================================
 * 【模块说明】极简分层式「执行轨迹」白盒面板（src/components/ExecutionTraceDrawer.tsx）
 * 【信息架构（3 层低噪音层次，彻底消灭重复卡片）】
 *   1. 顶部能力点亮条 + 可折叠单行环境信息：
 *      - 一眼看清哪些能力（MCP / Skill / 规则）已点亮触发、哪些仍在待命，以及是否有报错；
 *      - 模型、思考强度与配置入口收拢进 32px 单行可折叠「环境」微条，绝不重复罗列清单。
 *   2. 主体两级竖线时间轴（Timeline Spine）：
 *      - 第一层：按阶段 / 轮次分组（编号 + 一句话意图 + 步数/耗时，可单独折叠）；
 *      - 第二层：沿左侧 1px 引导线紧凑排列单行动作（状态图标 + 短来源色标 + 人话动作 + 同类 ×N + 耗时），
 *        点击直达主聊天流对应位置并高亮。
 *   3. 底部可折叠「涉及文件」单行条：点击任意文件胶囊直接在右侧预览。
 * ============================================================
 */
import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  FileText,
  Globe,
  Loader2,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import type {
  LiveToolExecution,
  PiAgentMessage,
  PiEnvironmentSnapshot,
  PiSessionState,
  PiTreeNode,
} from '../types/pi';
import {
  buildExecutionTrace,
  type CapabilityCheckItem,
  type TracePhaseGroup,
  type TraceSourceCategory,
  type TraceStepItem,
} from '../utils/traceAnalyzer';

export interface ExecutionTraceDrawerProps {
  /** 面板是否展开 */
  isOpen: boolean;
  /** 右侧面板宽度（像素，支持左右拖拽调宽） */
  width?: number;
  /** 已落盘对话消息 */
  messages: PiAgentMessage[];
  /** 流式生成中的助手消息 */
  streamingMessage: PiAgentMessage | null;
  /** 实时执行中的工具表 */
  liveTools: Record<string, LiveToolExecution>;
  /** 原生树结构 */
  tree: PiTreeNode[];
  /** 当前会话运行状态（模型/思考等级等） */
  sessionState: PiSessionState | null;
  /** 开局环境快照（规则、Skills、MCP） */
  envSnapshot: PiEnvironmentSnapshot | null;
  /** 收起抽屉 */
  onClose: () => void;
  /** 刷新快照与树数据 */
  onRefresh: () => void;
  /** 点击某条步骤定位主聊天区对应消息或工具卡 */
  onJumpToStep: (target: { messageIndex?: number; toolCallId?: string }) => void;
  /** 点击涉及文件在右侧直接预览 */
  onPreviewFile?: (filePath: string) => void;
  /** 快捷前往设置里的「扩展与习惯」页签 */
  onOpenExtensionsSettings: () => void;
}

type TraceFilter = 'all' | 'mcp' | 'pi_core' | 'skill' | 'error';

/** 格式化毫秒耗时 */
function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || ms <= 0) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 极简短来源标签配色（清爽克制，无重边框） */
function getOriginChipStyle(category: TraceSourceCategory, status: TraceStepItem['status']): string {
  if (status === 'error') return 'bg-red-50 text-red-700';
  switch (category) {
    case 'mcp':
      return 'bg-blue-50 text-blue-700';
    case 'skill':
      return 'bg-violet-50 text-violet-700';
    case 'rule':
      return 'bg-amber-50 text-amber-800';
    case 'extension':
      return 'bg-teal-50 text-teal-700';
    case 'system':
      return 'bg-zinc-100 text-zinc-500';
    case 'pi_core':
    default:
      return 'bg-zinc-100 text-zinc-600';
  }
}

/** 单枚精简能力点亮胶囊 */
const CapabilityDotPill: React.FC<{ item: CapabilityCheckItem }> = ({ item }) => {
  const isLit = item.status === 'hit';
  const isAssembled = item.status === 'assembled';
  const isDisabled = item.status === 'disabled';

  const icon =
    item.kind === 'mcp' ? (
      <Globe className="w-2.5 h-2.5 shrink-0" />
    ) : item.kind === 'skill' ? (
      <BookOpen className="w-2.5 h-2.5 shrink-0" />
    ) : (
      <FileText className="w-2.5 h-2.5 shrink-0" />
    );

  return (
    <span
      title={
        item.hint ||
        `${item.name} · ${isLit ? `已调用 ${item.hitCount} 次` : isAssembled ? '开局已装配' : isDisabled ? '已停用' : '待命未触发'}`
      }
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] transition-colors ${
        isLit
          ? 'bg-emerald-50 text-emerald-800 font-medium ring-1 ring-inset ring-emerald-200/80'
          : isAssembled
            ? 'bg-amber-50/70 text-amber-800 ring-1 ring-inset ring-amber-200/60'
            : isDisabled
              ? 'bg-zinc-100 text-zinc-400 line-through'
              : 'bg-zinc-100/80 text-zinc-500'
      }`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          isLit ? 'bg-emerald-500' : isAssembled ? 'bg-amber-500' : 'bg-zinc-300'
        }`}
      />
      {icon}
      <span className="truncate max-w-[116px]">{item.name}</span>
      {isLit && <span className="font-mono text-[10px] text-emerald-700">×{item.hitCount}</span>}
    </span>
  );
};

export const ExecutionTraceDrawer: React.FC<ExecutionTraceDrawerProps> = ({
  isOpen,
  width = 360,
  messages,
  streamingMessage,
  liveTools,
  tree,
  sessionState,
  envSnapshot,
  onClose,
  onRefresh,
  onJumpToStep,
  onPreviewFile,
  onOpenExtensionsSettings,
}) => {
  const [scope, setScope] = useState<'current_turn' | 'full_session'>('current_turn');
  const [filter, setFilter] = useState<TraceFilter>('all');
  const [showEnvDetail, setShowEnvDetail] = useState<boolean>(false);
  const [collapsedPhases, setCollapsedPhases] = useState<Record<string, boolean>>({});
  const [expandedErrorIds, setExpandedErrorIds] = useState<Record<string, boolean>>({});
  const [showFilesPanel, setShowFilesPanel] = useState<boolean>(false);

  const report = useMemo(
    () =>
      buildExecutionTrace({
        messages,
        streamingMessage,
        liveTools,
        tree,
        envSnapshot,
        scope,
      }),
    [messages, streamingMessage, liveTools, tree, envSnapshot, scope]
  );

  // 按筛选条件过滤分组与下属动作
  const visiblePhases = useMemo<TracePhaseGroup[]>(() => {
    if (filter === 'all') return report.phases;
    const result: TracePhaseGroup[] = [];
    for (const phase of report.phases) {
      const matched = phase.items.filter((item) => {
        if (filter === 'error') return item.status === 'error';
        if (filter === 'skill') return item.category === 'skill' || item.category === 'rule';
        return item.category === filter;
      });
      if (matched.length > 0) {
        result.push({ ...phase, items: matched });
      }
    }
    return result;
  }, [report.phases, filter]);

  if (!isOpen) return null;

  const activeModelLabel = sessionState?.model?.id || '未选模型';
  const thinkingLabel = sessionState?.thinkingLevel || 'off';
  const totalFiles = report.readFiles.length + report.modifiedFiles.length;

  // 排序：已点亮的能力优先排在前面，待命排在后面
  const sortedCapabilities = [...report.capabilities].sort((a, b) => {
    const score = (s: CapabilityCheckItem['status']) =>
      s === 'hit' ? 0 : s === 'assembled' ? 1 : s === 'standby' ? 2 : 3;
    return score(a.status) - score(b.status);
  });

  // 仅渲染有意义的轻量筛选页签
  const filterTabs: Array<{ id: TraceFilter; label: string; count?: number; danger?: boolean }> = [
    { id: 'all', label: '全部', count: report.counts.total },
    ...(report.counts.mcp > 0 ? [{ id: 'mcp' as const, label: 'MCP', count: report.counts.mcp }] : []),
    ...(report.counts.piCore > 0
      ? [{ id: 'pi_core' as const, label: '内置', count: report.counts.piCore }]
      : []),
    ...(report.counts.skill > 0
      ? [{ id: 'skill' as const, label: 'Skill', count: report.counts.skill }]
      : []),
    ...(report.counts.errors > 0
      ? [{ id: 'error' as const, label: '报错', count: report.counts.errors, danger: true }]
      : []),
  ];

  const togglePhase = (id: string) => {
    setCollapsedPhases((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full border-l border-[#ECECEE] bg-white flex flex-col select-none"
    >
      {/* ==================== 1. 极简顶栏 ==================== */}
      <div className="px-3.5 py-2.5 border-b border-[#ECECEE] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Activity className="w-3.5 h-3.5 text-zinc-700 shrink-0" />
          <h3 className="text-[12.5px] font-semibold text-zinc-900">执行轨迹</h3>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 text-[11px]">
            <button
              type="button"
              onClick={() => setScope('current_turn')}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                scope === 'current_turn'
                  ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              本轮
            </button>
            <button
              type="button"
              onClick={() => setScope('full_session')}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                scope === 'full_session'
                  ? 'bg-white text-zinc-900 font-medium shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-800'
              }`}
            >
              全会话
            </button>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            className="p-1 rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
            title="刷新轨迹与环境"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800 cursor-pointer"
            title="收起执行轨迹"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ==================== 2. 顶部能力点亮条 + 折叠环境微条（零重复） ==================== */}
      <div className="border-b border-[#ECECEE] bg-[#FAFAFA]/70 shrink-0">
        {/* 2a. 能力点亮胶囊行：亮绿=已调用，浅灰=待命 */}
        <div className="px-3.5 py-2 flex flex-wrap items-center gap-1.5">
          {sortedCapabilities.map((cap) => (
            <CapabilityDotPill key={cap.id} item={cap} />
          ))}

          {report.counts.piCore > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-600 text-[11px]">
              <span>Pi 内置</span>
              <span className="font-mono text-[10px]">×{report.counts.piCore}</span>
            </span>
          )}

          {report.counts.errors > 0 && (
            <button
              type="button"
              onClick={() => setFilter((cur) => (cur === 'error' ? 'all' : 'error'))}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-red-700 ring-1 ring-inset ring-red-200/80 text-[11px] font-medium cursor-pointer hover:bg-red-100/70"
              title="点击只看报错步骤"
            >
              <AlertCircle className="w-2.5 h-2.5" />
              <span>报错 {report.counts.errors}</span>
            </button>
          )}

          {sortedCapabilities.length === 0 && report.counts.piCore === 0 && (
            <span className="text-[11px] text-zinc-400">仅使用 Pi 原生内置能力</span>
          )}
        </div>

        {/* 2b. 单行折叠环境微条（默认收起仅占 28px，绝不重复刷屏） */}
        <div className="px-3.5 py-1.5 border-t border-[#F1F2F4] flex items-center justify-between gap-2 text-[11px] text-zinc-500">
          <button
            type="button"
            onClick={() => setShowEnvDetail((v) => !v)}
            className="flex items-center gap-1.5 min-w-0 hover:text-zinc-900 transition-colors cursor-pointer"
          >
            {showEnvDetail ? (
              <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
            )}
            <Cpu className="w-3 h-3 text-zinc-400 shrink-0" />
            <span className="font-mono truncate">{activeModelLabel}</span>
            <span className="text-zinc-300">·</span>
            <span className="shrink-0">{thinkingLabel}</span>
            {report.thinkingCount > 0 && (
              <>
                <span className="text-zinc-300">·</span>
                <span className="shrink-0">思考 {report.thinkingCount} 次</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenExtensionsSettings}
            className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-800 transition-colors shrink-0 cursor-pointer"
            title="管理 MCP 服务、Skills 与全局 AGENTS.md"
          >
            <Settings className="w-3 h-3" />
            <span>配置</span>
          </button>
        </div>

        {showEnvDetail && envSnapshot && (
          <div className="px-4 pb-2.5 pt-1 border-t border-[#F1F2F4] bg-white space-y-1.5 text-[11px] text-zinc-600">
            <div className="flex items-start justify-between gap-3">
              <span className="text-zinc-400 shrink-0">规则文件</span>
              <span className="text-right font-mono text-[10.5px] text-zinc-700 truncate">
                {envSnapshot.ruleFiles.length > 0
                  ? envSnapshot.ruleFiles.map((r) => r.label).join(', ')
                  : '无（可在配置中编写 AGENTS.md）'}
              </span>
            </div>
            <div className="flex items-start justify-between gap-3">
              <span className="text-zinc-400 shrink-0">MCP 策略</span>
              <span className="text-right font-mono text-[10.5px] text-zinc-700 truncate">
                {envSnapshot.mcpServers.length > 0
                  ? envSnapshot.mcpServers
                      .map((m) => `${m.name}(${m.enabled ? m.exposure : '停用'})`)
                      .join(', ')
                  : '无'}
              </span>
            </div>
            <div className="flex items-start justify-between gap-3">
              <span className="text-zinc-400 shrink-0">可用 Skill</span>
              <span className="text-right font-mono text-[10.5px] text-zinc-700 truncate">
                {envSnapshot.skills.length > 0
                  ? envSnapshot.skills.map((s) => s.name).join(', ')
                  : '无'}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* ==================== 3. 轻量筛选栏（仅多项时显示） ==================== */}
      {filterTabs.length > 1 && (
        <div className="px-3.5 border-b border-[#F1F2F4] flex items-center gap-3 shrink-0">
          {filterTabs.map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`py-2 text-[11.5px] border-b-2 transition-colors cursor-pointer ${
                  active
                    ? tab.danger
                      ? 'border-red-500 text-red-700 font-medium'
                      : 'border-zinc-900 text-zinc-900 font-medium'
                    : 'border-transparent text-zinc-400 hover:text-zinc-700'
                }`}
              >
                {tab.label}
                {typeof tab.count === 'number' && tab.count > 0 && (
                  <span className="ml-1 font-mono text-[10px] opacity-75">{tab.count}</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* ==================== 4. 主体：清晰两级竖线时间轴 ==================== */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3">
        {visiblePhases.length === 0 ? (
          <div className="py-12 text-center text-[12px] text-zinc-400">
            {report.steps.length === 0
              ? '本视角下模型尚未调用工具或扩展能力'
              : '该筛选条件下暂无记录'}
          </div>
        ) : (
          <div className="space-y-4">
            {visiblePhases.map((phase) => {
              const isCollapsed = Boolean(collapsedPhases[phase.id]);
              const phaseDur = formatDuration(phase.totalDurationMs);

              return (
                <div key={phase.id} className="space-y-1">
                  {/* 第一层：阶段标题行 */}
                  <button
                    type="button"
                    onClick={() => togglePhase(phase.id)}
                    className="w-full flex items-center justify-between gap-2 py-1 text-left group cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-4 h-4 rounded-full text-[9.5px] font-mono font-semibold flex items-center justify-center shrink-0 ${
                          phase.status === 'running'
                            ? 'bg-blue-100 text-blue-700'
                            : phase.status === 'error'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-zinc-100 text-zinc-600'
                        }`}
                      >
                        {phase.phaseNo}
                      </span>
                      <span className="text-[12px] font-medium text-zinc-800 group-hover:text-zinc-950 truncate">
                        {phase.title}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-400 shrink-0">
                      {phaseDur && <span className="font-mono">{phaseDur}</span>}
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </div>
                  </button>

                  {/* 第二层：沿左侧 1px 竖线缩进排列的单行紧凑动作 */}
                  {!isCollapsed && (
                    <div className="ml-2 pl-3 border-l border-zinc-200/80 space-y-0.5">
                      {phase.items.map((step) => {
                        const clickable =
                          Boolean(step.toolCallId) || typeof step.messageIndex === 'number';
                        const dur = formatDuration(step.durationMs);
                        const isErrOpen = Boolean(expandedErrorIds[step.id]);

                        return (
                          <div key={step.id} className="space-y-0.5">
                            <button
                              type="button"
                              disabled={!clickable}
                              onClick={() => {
                                if (!clickable) return;
                                onJumpToStep({
                                  messageIndex: step.messageIndex,
                                  toolCallId: step.toolCallId,
                                });
                              }}
                              title={
                                step.detail
                                  ? `${step.sourceLabel} · ${step.detail}\n点击定位到对话位置`
                                  : `${step.sourceLabel}\n点击定位到对话位置`
                              }
                              className={`w-full px-2 py-1.5 rounded-lg flex items-center gap-1.5 text-left transition-colors ${
                                clickable
                                  ? 'hover:bg-zinc-100/80 cursor-pointer'
                                  : 'cursor-default'
                              }`}
                            >
                              {/* 状态图标 */}
                              {step.status === 'running' ? (
                                <Loader2 className="w-3 h-3 text-blue-500 animate-spin shrink-0" />
                              ) : step.status === 'error' ? (
                                <AlertCircle className="w-3 h-3 text-red-500 shrink-0" />
                              ) : step.status === 'done' ? (
                                <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                              ) : (
                                <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 mx-[3px] shrink-0" />
                              )}

                              {/* 短来源色标 */}
                              <span
                                className={`px-1.5 py-[1px] rounded text-[10px] font-medium shrink-0 ${getOriginChipStyle(
                                  step.category,
                                  step.status
                                )}`}
                              >
                                {step.originTag}
                              </span>

                              {/* 单行人话动作摘要 */}
                              <span
                                className={`text-[11.5px] truncate flex-1 ${
                                  step.status === 'error' ? 'text-red-700' : 'text-zinc-700'
                                }`}
                              >
                                {step.summary}
                              </span>

                              {/* 同类连续折叠计数 */}
                              {step.repeatCount > 1 && (
                                <span className="px-1 rounded bg-zinc-200/70 text-[10px] font-mono text-zinc-700 shrink-0">
                                  ×{step.repeatCount}
                                </span>
                              )}

                              {/* 右对齐耗时 */}
                              {dur && (
                                <span className="text-[10px] font-mono text-zinc-400 shrink-0 tabular-nums">
                                  {dur}
                                </span>
                              )}
                            </button>

                            {/* 报错精简展开条（默认单行截断，点击展开完整原因） */}
                            {step.errorSnippet && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedErrorIds((prev) => ({
                                    ...prev,
                                    [step.id]: !prev[step.id],
                                  }))
                                }
                                className="ml-6 mr-1 px-2 py-1 rounded bg-red-50/75 border-l-2 border-red-400 text-left text-[10.5px] font-mono text-red-700/90 hover:bg-red-50 block max-w-[calc(100%-28px)] cursor-pointer"
                                title="点击展开/收起报错详情"
                              >
                                <span className={isErrOpen ? 'whitespace-pre-wrap break-all' : 'block truncate'}>
                                  {step.errorSnippet}
                                </span>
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
          </div>
        )}
      </div>

      {/* ==================== 5. 底部单行折叠「涉及文件」条 ==================== */}
      {totalFiles > 0 && (
        <div className="border-t border-[#ECECEE] bg-[#FAFAFA] shrink-0">
          <button
            type="button"
            onClick={() => setShowFilesPanel((v) => !v)}
            className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-[11.5px] text-zinc-700 hover:bg-zinc-100/70 transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1.5 font-medium">
              <FileCode2 className="w-3.5 h-3.5 text-zinc-500" />
              <span>涉及文件 ({totalFiles})</span>
            </span>
            <span className="flex items-center gap-1.5 text-[10.5px] text-zinc-400">
              <span>
                改 {report.modifiedFiles.length} · 读 {report.readFiles.length}
              </span>
              {showFilesPanel ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </span>
          </button>

          {showFilesPanel && (
            <div className="px-3.5 pb-2.5 pt-1 max-h-36 overflow-y-auto flex flex-wrap gap-1.5 bg-white border-t border-[#F1F2F4]">
              {report.modifiedFiles.map((f) => (
                <button
                  key={`mod-${f.path}`}
                  type="button"
                  data-file-path={f.path}
                  onClick={() => onPreviewFile?.(f.path)}
                  title={`点击在右侧预览\n${f.path}`}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50/70 border border-amber-200/70 text-[10.5px] font-mono text-zinc-800 hover:border-amber-300 cursor-pointer"
                >
                  <span className="truncate max-w-[140px]">{f.basename}</span>
                  <span className="text-[9.5px] text-amber-700 font-sans">
                    {f.action === 'write' ? '写' : '改'}
                  </span>
                </button>
              ))}
              {report.readFiles.map((f) => (
                <button
                  key={`read-${f.path}`}
                  type="button"
                  data-file-path={f.path}
                  onClick={() => onPreviewFile?.(f.path)}
                  title={`点击在右侧预览\n${f.path}`}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-50 border border-zinc-200/80 text-[10.5px] font-mono text-zinc-600 hover:border-zinc-300 hover:text-zinc-900 cursor-pointer"
                >
                  <span className="truncate max-w-[140px]">{f.basename}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
