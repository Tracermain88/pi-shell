/**
 * ============================================================
 * 【模块说明】底部极简原生状态栏（StatusFooter）
 * 【核心职责】
 *   以极低的视觉占用展示所有与 Pi 原生内核实时同步的关键状态：
 *   1. 连接状态绿点 + Pi 版本号 + 扩展动态写入的 setStatus 胶囊
 *   2. 原生模型下拉切换（set_model）+ 思考强度下拉切换（set_thinking_level）
 *   3. 上下文窗口占用百分比与 Token 统计（get_session_stats）
 *   4. 一键手动上下文压缩（compact）、导出原生 HTML（export_html）、开关会话树面板
 * ============================================================
 */
import React from 'react';
import {
  GitBranch,
  Minimize2,
  FileCode2,
  Cpu,
  Brain,
  RefreshCw,
} from 'lucide-react';
import type {
  BridgeRuntimeInfo,
  PiModel,
  PiSessionState,
  PiSessionStats,
  PiThinkingLevel,
} from '../types/pi';

interface StatusFooterProps {
  runtime: BridgeRuntimeInfo;
  state: PiSessionState | null;
  stats: PiSessionStats | null;
  models: PiModel[];
  thinkingLevels: PiThinkingLevel[];
  extensionStatuses: Record<string, string>;
  isTreeOpen: boolean;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: PiThinkingLevel) => void;
  onCompact: () => void;
  onExportHtml: () => void;
  onToggleTree: () => void;
  onReconnect: () => void;
}

export const StatusFooter: React.FC<StatusFooterProps> = ({
  runtime,
  state,
  stats,
  models,
  thinkingLevels,
  extensionStatuses,
  isTreeOpen,
  onSelectModel,
  onSelectThinking,
  onCompact,
  onExportHtml,
  onToggleTree,
  onReconnect,
}) => {
  const currentModelKey =
    state?.model && state.model.id !== 'unknown'
      ? `${state.model.provider}::${state.model.id}`
      : '';

  const contextPercent = stats?.contextUsage?.percent;
  const statusEntries = Object.entries(extensionStatuses);

  return (
    <footer className="h-9 shrink-0 px-3.5 border-t border-[#E5E5E3] bg-[#F7F7F5] flex items-center justify-between gap-3 text-[11px] text-[#57606A] select-none">
      {/* 左侧：内核连接态 + 扩展状态胶囊 */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onReconnect}
          className="inline-flex items-center gap-1.5 hover:text-[#1F2328] cursor-pointer shrink-0"
          title={runtime.connected ? 'Pi RPC 管道已连通（点击刷新连接）' : '未连接，点击重连'}
        >
          <span
            className={`w-2 h-2 rounded-full ${
              runtime.connected ? 'bg-emerald-500' : 'bg-red-500'
            }`}
          />
          <span className="font-mono font-medium">pi {runtime.piVersion}</span>
          {!runtime.connected && <RefreshCw className="w-3 h-3" />}
        </button>

        {/* 展示 Pi 扩展通过 ctx.ui.setStatus() 推送的状态文本 */}
        {statusEntries.map(([key, text]) => (
          <span
            key={key}
            className="px-1.5 py-0.5 rounded bg-white border border-[#E5E5E3] text-[10px] text-[#57606A] truncate max-w-[180px]"
            title={`${key}: ${text}`}
          >
            {text}
          </span>
        ))}
      </div>

      {/* 中间：模型切换 & 思考强度 */}
      <div className="flex items-center gap-2 shrink-0">
        <label className="inline-flex items-center gap-1 bg-white border border-[#E5E5E3] rounded-md px-2 py-0.5">
          <Cpu className="w-3 h-3 text-[#787774]" />
          <select
            value={currentModelKey}
            disabled={models.length === 0}
            onChange={(e) => {
              const [provider, ...rest] = e.target.value.split('::');
              const modelId = rest.join('::');
              if (provider && modelId) onSelectModel(provider, modelId);
            }}
            className="bg-transparent text-[11px] text-[#1F2328] focus:outline-none max-w-[200px] cursor-pointer disabled:text-[#9B9A97]"
          >
            {models.length === 0 ? (
              <option value="">未配置模型（请先 pi auth）</option>
            ) : (
              models.map((m) => (
                <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                  {m.provider} / {m.id}
                </option>
              ))
            )}
          </select>
        </label>

        <label className="inline-flex items-center gap-1 bg-white border border-[#E5E5E3] rounded-md px-2 py-0.5">
          <Brain className="w-3 h-3 text-[#787774]" />
          <select
            value={state?.thinkingLevel || 'off'}
            onChange={(e) => onSelectThinking(e.target.value as PiThinkingLevel)}
            className="bg-transparent text-[11px] text-[#1F2328] focus:outline-none cursor-pointer"
            title="Pi 思考深度等级（thinkingLevel）"
          >
            {(thinkingLevels.length > 0 ? thinkingLevels : (['off'] as PiThinkingLevel[])).map(
              (lv) => (
                <option key={lv} value={lv}>
                  思考: {lv}
                </option>
              )
            )}
          </select>
        </label>
      </div>

      {/* 右侧：上下文占用 + 压缩 + HTML导出 + 会话树 */}
      <div className="flex items-center gap-2 shrink-0">
        {typeof contextPercent === 'number' && (
          <span
            className="hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white border border-[#E5E5E3] tabular-nums"
            title={`总消耗 Token：${stats?.tokens.total ?? 0}，估算费用：$${(stats?.cost ?? 0).toFixed(4)}`}
          >
            上下文 {Math.round(contextPercent)}%
          </span>
        )}

        <button
          type="button"
          onClick={onCompact}
          disabled={!runtime.connected || state?.isCompacting}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#EAEAE6] hover:text-[#1F2328] disabled:opacity-40 cursor-pointer"
          title="执行 Pi 原生 /compact 手动压缩上下文"
        >
          <Minimize2 className="w-3 h-3" />
          {state?.isCompacting ? '压缩中' : '压缩'}
        </button>

        <button
          type="button"
          onClick={onExportHtml}
          disabled={!runtime.connected}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-[#EAEAE6] hover:text-[#1F2328] disabled:opacity-40 cursor-pointer"
          title="调用 Pi 原生 export_html 导出当前会话网页档案"
        >
          <FileCode2 className="w-3 h-3" />
          导出
        </button>

        <button
          type="button"
          onClick={onToggleTree}
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded transition-colors cursor-pointer ${
            isTreeOpen
              ? 'bg-[#1F2328] text-white'
              : 'hover:bg-[#EAEAE6] hover:text-[#1F2328]'
          }`}
          title="展开或收起原生树状会话分支视图"
        >
          <GitBranch className="w-3 h-3" />
          分支树
        </button>
      </div>
    </footer>
  );
};
