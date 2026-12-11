/**
 * ============================================================
 * 【模块说明】右上角可折叠「执行轨迹摘要」抽屉（src/components/ExecutionTraceDrawer.tsx）
 * 【核心价值】
 *   把模型的全链路思考、能力装配与工具调用彻底“白盒化”，方便直观排查与调优：
 *   1. 能力点亮体检卡：一眼对比开局装配了哪些 MCP / Skills / AGENTS.md 规则，
 *      哪些真的被点亮调用了、哪些处于灰色“待命未触发”；
 *   2. 第 0 步：开局环境快照（当前模型、思考强度、加载规则文件、可用 Skill 与 MCP）；
 *   3. 完整执行时间轴：按步骤编号展示来源标签（Pi 内置 / MCP / Skill / 扩展）、动作摘要、
 *      耗时与报错标红，点击任意步骤即可瞬间定位并高亮主聊天区的对应消息/工具卡；
 *   4. 文件读写汇总：快速复盘本轮或整场会话读了哪些文件、改了哪些文件。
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
  Layers,
  Loader2,
  RefreshCw,
  Settings,
  Sparkles,
  Wrench,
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
  /** 第 0 步：开局环境快照（规则、Skills、MCP） */
  envSnapshot: PiEnvironmentSnapshot | null;
  /** 收起抽屉 */
  onClose: () => void;
  /** 刷新快照与树数据 */
  onRefresh: () => void;
  /** 点击某条步骤定位主聊天区对应消息或工具卡 */
  onJumpToStep: (target: { messageIndex?: number; toolCallId?: string }) => void;
  /** 点击文件读写清单中的某条文件在右侧直接预览 */
  onPreviewFile?: (filePath: string) => void;
  /** 快捷前往设置里的“扩展与习惯（MCP / AGENTS.md）”页签 */
  onOpenExtensionsSettings: () => void;
}

type TraceFilter = 'all' | 'pi_core' | 'mcp' | 'skill' | 'error';

/** 格式化毫秒耗时 */
function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || ms < 0) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 根据来源类别返回克制清雅的徽标样式 */
function getBadgeStyle(category: TraceSourceCategory, status: TraceStepItem['status']): string {
  if (status === 'error') {
    return 'bg-red-50 text-red-700 border-red-200/80';
  }
  switch (category) {
    case 'mcp':
      return 'bg-blue-50 text-blue-700 border-blue-200/80';
    case 'skill':
      return 'bg-violet-50 text-violet-700 border-violet-200/80';
    case 'rule':
      return 'bg-amber-50 text-amber-800 border-amber-200/80';
    case 'extension':
      return 'bg-teal-50 text-teal-700 border-teal-200/80';
    case 'system':
      return 'bg-zinc-100 text-zinc-600 border-zinc-200/80';
    case 'pi_core':
    default:
      return 'bg-zinc-100/90 text-zinc-700 border-zinc-200/70';
  }
}

/** 渲染能力点亮胶囊 */
const CapabilityPill: React.FC<{ item: CapabilityCheckItem }> = ({ item }) => {
  const icon =
    item.kind === 'mcp' ? (
      <Globe className="w-3 h-3 shrink-0" />
    ) : item.kind === 'skill' ? (
      <BookOpen className="w-3 h-3 shrink-0" />
    ) : (
      <FileText className="w-3 h-3 shrink-0" />
    );

  const kindPrefix = item.kind === 'mcp' ? 'MCP' : item.kind === 'skill' ? 'Skill' : '规则';

  if (item.status === 'hit') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-emerald-800 text-[11px] font-medium"
        title={item.hint || `${kindPrefix} · ${item.name}（已触发 ${item.hitCount} 次）`}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
        {icon}
        <span className="truncate max-w-[140px]">{item.name}</span>
        <span className="text-[10px] text-emerald-700/90 font-mono">×{item.hitCount}</span>
      </span>
    );
  }

  if (item.status === 'assembled') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50/70 border border-amber-200/70 text-amber-800 text-[11px]"
        title={item.hint || 'Pi 启动本工作区时已自动装配进初始上下文'}
      >
        {icon}
        <span className="truncate max-w-[140px]">{item.name}</span>
        <span className="text-[10px] text-amber-700/80">已装配</span>
      </span>
    );
  }

  if (item.status === 'disabled') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100/70 border border-zinc-200/60 text-zinc-400 text-[11px] line-through"
        title={item.hint || '已在配置中停用'}
      >
        {icon}
        <span className="truncate max-w-[140px]">{item.name}</span>
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-zinc-200/80 text-zinc-500 text-[11px]"
      title={`${item.hint || item.name}\n状态：已就绪待命，但本视角下尚未被模型调用`}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 shrink-0" />
      {icon}
      <span className="truncate max-w-[140px]">{item.name}</span>
      <span className="text-[10px] text-zinc-400">待命</span>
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
  const [showStepZero, setShowStepZero] = useState<boolean>(false);
  const [showFilesBox, setShowFilesBox] = useState<boolean>(true);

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

  const filteredSteps = useMemo(() => {
    if (filter === 'all') return report.steps;
    if (filter === 'error') return report.steps.filter((s) => s.status === 'error');
    if (filter === 'skill') {
      return report.steps.filter((s) => s.category === 'skill' || s.category === 'rule');
    }
    return report.steps.filter((s) => s.category === filter);
  }, [report.steps, filter]);

  if (!isOpen) return null;

  const totalFilesTouched = report.readFiles.length + report.modifiedFiles.length;
  const activeModelLabel = sessionState?.model?.id || '未选择模型';
  const thinkingLabel = sessionState?.thinkingLevel || 'off';

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full border-l border-[#ECECEE] bg-[#FBFBFB] flex flex-col select-none"
    >
      {/* 1. 顶部标题栏：视角切换（本轮 / 全会话）+ 刷新与收起 */}
      <div className="px-3.5 py-2.5 border-b border-[#ECECEE] bg-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Activity className="w-3.5 h-3.5 text-zinc-700 shrink-0" />
          <h3 className="text-[12.5px] font-semibold text-zinc-900 truncate">执行轨迹</h3>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* 本轮 / 全会话切换 */}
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
            className="p-1 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            title="刷新环境快照与轨迹"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 cursor-pointer"
            title="收起执行轨迹"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 主体滚动区 */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
        {/* 2. 能力点亮体检卡（一眼看出装了啥、触发了啥） */}
        <section className="rounded-xl border border-[#ECECEE] bg-white p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-zinc-800 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-zinc-500" />
              能力调用概览
            </span>
            <button
              type="button"
              onClick={onOpenExtensionsSettings}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-800 transition-colors cursor-pointer"
              title="管理 MCP 服务与个人工作习惯（AGENTS.md）"
            >
              <Settings className="w-3 h-3" />
              <span>配置</span>
            </button>
          </div>

          {/* 来源计数条 */}
          <div className="grid grid-cols-4 gap-1.5 text-center">
            <div className="rounded-lg bg-[#F8F9FA] py-1.5 px-1">
              <div className="text-[13px] font-semibold font-mono text-zinc-900">
                {report.counts.piCore}
              </div>
              <div className="text-[10px] text-zinc-500">Pi 内置</div>
            </div>
            <div className="rounded-lg bg-[#F8F9FA] py-1.5 px-1">
              <div
                className={`text-[13px] font-semibold font-mono ${
                  report.counts.mcp > 0 ? 'text-blue-600' : 'text-zinc-900'
                }`}
              >
                {report.counts.mcp}
              </div>
              <div className="text-[10px] text-zinc-500">MCP</div>
            </div>
            <div className="rounded-lg bg-[#F8F9FA] py-1.5 px-1">
              <div
                className={`text-[13px] font-semibold font-mono ${
                  report.counts.skill > 0 ? 'text-violet-600' : 'text-zinc-900'
                }`}
              >
                {report.counts.skill}
              </div>
              <div className="text-[10px] text-zinc-500">Skill</div>
            </div>
            <div className="rounded-lg bg-[#F8F9FA] py-1.5 px-1">
              <div
                className={`text-[13px] font-semibold font-mono ${
                  report.counts.errors > 0 ? 'text-red-600' : 'text-zinc-400'
                }`}
              >
                {report.counts.errors}
              </div>
              <div className="text-[10px] text-zinc-500">报错</div>
            </div>
          </div>

          {/* 待命 vs 点亮胶囊墙 */}
          {report.capabilities.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {report.capabilities.map((cap) => (
                <CapabilityPill key={cap.id} item={cap} />
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-zinc-400">
              当前未检测到额外 MCP / Skill，仅使用 Pi 原生内置工具。
            </div>
          )}
        </section>

        {/* 3. 第 0 步：开局环境快照（可展开查看模型、规则与技能路径） */}
        <section className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
          <button
            type="button"
            onClick={() => setShowStepZero((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-zinc-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {showStepZero ? (
                <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              )}
              <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-[10px] font-mono text-zinc-600 shrink-0">
                00
              </span>
              <span className="text-[11.5px] font-medium text-zinc-800 truncate">
                开局环境快照
              </span>
            </div>
            <span className="text-[10.5px] text-zinc-400 font-mono truncate max-w-[130px]">
              {activeModelLabel}
            </span>
          </button>

          {showStepZero && (
            <div className="px-3 pb-3 pt-1 border-t border-[#F1F2F4] space-y-2 text-[11px] text-zinc-600">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400 flex items-center gap-1">
                  <Cpu className="w-3 h-3" />
                  模型 / 思考
                </span>
                <span className="font-mono text-zinc-800 truncate">
                  {activeModelLabel} · {thinkingLabel}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-400 flex items-center gap-1">
                  <Layers className="w-3 h-3" />
                  思考推理轮次
                </span>
                <span className="font-mono text-zinc-800">{report.thinkingCount} 次</span>
              </div>

              {envSnapshot && (
                <>
                  <div className="pt-1 border-t border-zinc-100 space-y-1">
                    <div className="text-[10.5px] text-zinc-400">
                      自动装配的规则文件 ({envSnapshot.ruleFiles.length})
                    </div>
                    {envSnapshot.ruleFiles.length === 0 ? (
                      <div className="text-[11px] text-zinc-400">无（可在设置中编写全局 AGENTS.md）</div>
                    ) : (
                      envSnapshot.ruleFiles.map((rf) => (
                        <div
                          key={rf.filePath}
                          className="font-mono text-[10.5px] text-zinc-700 truncate"
                          title={rf.filePath}
                        >
                          • {rf.label}
                        </div>
                      ))
                    )}
                  </div>

                  <div className="pt-1 border-t border-zinc-100 space-y-1">
                    <div className="text-[10.5px] text-zinc-400">
                      已发现的原生 Skills ({envSnapshot.skills.length})
                    </div>
                    {envSnapshot.skills.length === 0 ? (
                      <div className="text-[11px] text-zinc-400">暂无</div>
                    ) : (
                      envSnapshot.skills.map((sk) => (
                        <div
                          key={sk.filePath}
                          className="text-[10.5px] text-zinc-700 truncate"
                          title={`${sk.name}: ${sk.description}\n${sk.filePath}`}
                        >
                          • <span className="font-mono">{sk.name}</span>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="pt-1 border-t border-zinc-100 space-y-1">
                    <div className="text-[10.5px] text-zinc-400">
                      已配置的 MCP 服务 ({envSnapshot.mcpServers.length})
                    </div>
                    {envSnapshot.mcpServers.length === 0 ? (
                      <div className="text-[11px] text-zinc-400">暂无</div>
                    ) : (
                      envSnapshot.mcpServers.map((srv) => (
                        <div
                          key={srv.name}
                          className="flex items-center justify-between gap-2 text-[10.5px]"
                          title={srv.description || srv.target}
                        >
                          <span className="font-mono text-zinc-700 truncate">• {srv.name}</span>
                          <span className="text-[10px] text-zinc-400 shrink-0">
                            {srv.enabled ? srv.exposure : '已停用'}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </section>

        {/* 4. 执行时间轴（带来源快速筛选） */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-1 px-0.5">
            <span className="text-[11.5px] font-medium text-zinc-700 flex items-center gap-1.5">
              <Wrench className="w-3.5 h-3.5 text-zinc-400" />
              执行过程 ({filteredSteps.length})
            </span>

            {/* 来源筛选胶囊 */}
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'pi_core', label: '内置' },
                  { id: 'mcp', label: 'MCP' },
                  { id: 'skill', label: 'Skill' },
                  ...(report.counts.errors > 0 ? [{ id: 'error', label: '报错' }] : []),
                ] as Array<{ id: TraceFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-1.5 py-0.5 rounded text-[10.5px] transition-colors cursor-pointer ${
                    filter === tab.id
                      ? tab.id === 'error'
                        ? 'bg-red-100 text-red-700 font-medium'
                        : 'bg-zinc-900 text-white font-medium'
                      : 'text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredSteps.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-200 bg-white/70 py-8 px-4 text-center text-[11.5px] text-zinc-400">
              {report.steps.length === 0
                ? '当前视角下模型未调用外部工具（纯文本直接回复或尚未开始对话）'
                : '该筛选分类下暂无步骤记录'}
            </div>
          ) : (
            <div className="space-y-1.5">
              {filteredSteps.map((step) => {
                const clickable =
                  Boolean(step.toolCallId) || typeof step.messageIndex === 'number';
                const dur = formatDuration(step.durationMs);

                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={!clickable}
                    onClick={() => {
                      if (!clickable) return;
                      onJumpToStep({
                        messageIndex: step.messageIndex,
                        toolCallId: step.toolCallId,
                      });
                    }}
                    className={`w-full text-left rounded-xl border bg-white px-2.5 py-2 transition-all space-y-1 ${
                      step.status === 'error'
                        ? 'border-red-200/90 hover:border-red-300'
                        : 'border-[#ECECEE] hover:border-zinc-300'
                    } ${clickable ? 'cursor-pointer hover:shadow-2xs' : 'cursor-default'}`}
                    title={clickable ? '点击定位到主聊天流对应位置' : undefined}
                  >
                    {/* 第一行：步号 + 状态图标 + 动作徽标 + 来源标签 + 耗时 */}
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                        {String(step.stepNo).padStart(2, '0')}
                      </span>

                      {step.status === 'running' ? (
                        <Loader2 className="w-3 h-3 text-blue-500 animate-spin shrink-0" />
                      ) : step.status === 'error' ? (
                        <AlertCircle className="w-3 h-3 text-red-500 shrink-0" />
                      ) : step.status === 'done' ? (
                        <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-300 shrink-0" />
                      )}

                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-medium shrink-0 ${getBadgeStyle(
                          step.category,
                          step.status
                        )}`}
                      >
                        {step.actionBadge}
                      </span>

                      <span className="text-[10.5px] text-zinc-500 font-mono truncate flex-1">
                        {step.sourceLabel}
                      </span>

                      {dur && (
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                          {dur}
                        </span>
                      )}
                    </div>

                    {/* 第二行：人话动作摘要 */}
                    <div className="pl-5 text-[11.5px] text-zinc-800 leading-snug break-words">
                      {step.summary}
                    </div>

                    {/* 第三行（可选）：报错摘要或路径细节 */}
                    {step.errorSnippet ? (
                      <div className="ml-5 px-2 py-1 rounded-md bg-red-50/80 text-[10.5px] text-red-700 font-mono break-all">
                        {step.errorSnippet}
                      </div>
                    ) : step.detail && step.detail !== step.summary ? (
                      <div className="pl-5 text-[10.5px] font-mono text-zinc-400 truncate">
                        {step.detail}
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 5. 文件读写清单汇总 */}
        {totalFilesTouched > 0 && (
          <section className="rounded-xl border border-[#ECECEE] bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setShowFilesBox((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-zinc-50 transition-colors cursor-pointer"
            >
              <span className="text-[11.5px] font-medium text-zinc-800 flex items-center gap-1.5">
                {showFilesBox ? (
                  <ChevronDown className="w-3.5 h-3.5 text-zinc-400" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
                )}
                <FileCode2 className="w-3.5 h-3.5 text-zinc-500" />
                文件读写清单 ({totalFilesTouched})
              </span>
              <span className="text-[10.5px] text-zinc-400">
                读 {report.readFiles.length} · 改 {report.modifiedFiles.length}
              </span>
            </button>

            {showFilesBox && (
              <div className="px-3 pb-2.5 pt-1 border-t border-[#F1F2F4] space-y-2 text-[11px]">
                {report.modifiedFiles.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-medium text-zinc-400">
                      新增 / 修改 ({report.modifiedFiles.length})
                    </div>
                    {report.modifiedFiles.map((f) => (
                      <button
                        key={`mod-${f.path}`}
                        type="button"
                        data-file-path={f.path}
                        onClick={() => onPreviewFile?.(f.path)}
                        className="w-full flex items-center justify-between gap-2 font-mono text-[10.5px] px-1.5 py-1 -mx-1.5 rounded hover:bg-zinc-100/80 transition-colors cursor-pointer text-left"
                        title={`点击在右侧预览\n${f.path}`}
                      >
                        <span className="truncate text-zinc-800">{f.basename}</span>
                        <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 text-[9.5px] shrink-0">
                          {f.action === 'write' ? '写入' : '修改'}
                          {f.count > 1 ? ` ×${f.count}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {report.readFiles.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-medium text-zinc-400">
                      读取 ({report.readFiles.length})
                    </div>
                    {report.readFiles.map((f) => (
                      <button
                        key={`read-${f.path}`}
                        type="button"
                        data-file-path={f.path}
                        onClick={() => onPreviewFile?.(f.path)}
                        className="w-full flex items-center justify-between gap-2 font-mono text-[10.5px] px-1.5 py-1 -mx-1.5 rounded hover:bg-zinc-100/80 transition-colors cursor-pointer text-left"
                        title={`点击在右侧预览\n${f.path}`}
                      >
                        <span className="truncate text-zinc-600">{f.basename}</span>
                        {f.count > 1 && (
                          <span className="text-[10px] text-zinc-400 shrink-0">×{f.count}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  );
};
