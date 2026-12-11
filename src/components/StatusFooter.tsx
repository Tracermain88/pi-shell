/**
 * ============================================================
 * 【模块说明】底部 32px 极简原生状态栏（src/components/StatusFooter.tsx）
 * 【设计布局】
 *   固定 32px（h-8）纤薄高度，信息清晰克制、绝不喧宾夺主：
 *   1. 左侧：Pi RPC 管道实时连接绿点 + 扩展动态写入的 `setStatus` 状态胶囊；
 *   2. 中间：快捷模型下拉切换器（紧邻一枚精致小齿轮按钮，可秒开模型小卡片设置中心）+ 思考强度切换器；
 *   3. 右侧：可视化上下文 Token 占用进度条 + 一键手动 `/compact` 压缩 + 原生 HTML 导出。
 * ============================================================
 */
import React from 'react';
import {
  Brain,
  Cpu,
  FileCode2,
  Minimize2,
  RefreshCw,
  Settings,
} from 'lucide-react';
import type {
  BridgeRuntimeInfo,
  PiModel,
  PiSessionState,
  PiSessionStats,
  PiThinkingLevel,
} from '../types/pi';

export interface StatusFooterProps {
  runtime: BridgeRuntimeInfo;
  state: PiSessionState | null;
  stats: PiSessionStats | null;
  models: PiModel[];
  thinkingLevels: PiThinkingLevel[];
  extensionStatuses: Record<string, string>;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: PiThinkingLevel) => void;
  onCompact: () => void;
  onExportHtml: () => void;
  onReconnect: () => void;
  /** 秒开模型与账号卡片设置页 */
  onOpenModelSettings: () => void;
}

export const StatusFooter: React.FC<StatusFooterProps> = ({
  runtime,
  state,
  stats,
  models,
  thinkingLevels,
  extensionStatuses,
  onSelectModel,
  onSelectThinking,
  onCompact,
  onExportHtml,
  onReconnect,
  onOpenModelSettings,
}) => {
  const currentModelKey =
    state?.model && state.model.id !== 'unknown'
      ? `${state.model.provider}::${state.model.id}`
      : '';

  const rawPercent = stats?.contextUsage?.percent;
  const clampedPercent =
    typeof rawPercent === 'number' && !Number.isNaN(rawPercent)
      ? Math.min(Math.max(Math.round(rawPercent), 0), 100)
      : 0;

  // 根据上下文占用水位切换进度条颜色（健康翠绿 -> 提醒琥珀 -> 高水位珊瑚红）
  const progressBarColor =
    clampedPercent >= 85
      ? 'bg-rose-500'
      : clampedPercent >= 65
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  const statusEntries = Object.entries(extensionStatuses);
  const cleanVersion = runtime.piVersion.startsWith('v')
    ? runtime.piVersion
    : `v${runtime.piVersion}`;

  return (
    <footer className="h-8 shrink-0 px-3.5 border-t border-[#EAEAE6] bg-[#F8F8F6] flex items-center justify-between gap-3 text-[11px] text-[#57585A] select-none">
      {/* ========== 左侧：内核连接状态 + 扩展 setStatus 胶囊 ========== */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onReconnect}
          className="inline-flex items-center gap-1.5 hover:text-[#18181B] transition-colors cursor-pointer shrink-0"
          title={
            runtime.connected
              ? `Pi ${cleanVersion} RPC 管道在线（点击重新同步状态）`
              : '未连接后台 Pi 进程（点击尝试重连）'
          }
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              runtime.connected ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          <span className="font-mono text-[10.5px] font-medium">
            {runtime.connected ? `RPC 在线` : `预览 / 待连接`}
          </span>
          {!runtime.connected && <RefreshCw className="w-2.5 h-2.5 opacity-75" />}
        </button>

        {statusEntries.map(([key, text]) => (
          <span
            key={key}
            className="px-1.5 py-0.5 rounded-md bg-white border border-[#E6E6E2] text-[10px] text-[#57585A] truncate max-w-[170px]"
            title={`${key}: ${text}`}
          >
            {text}
          </span>
        ))}
      </div>

      {/* ========== 中间：快捷模型切换（附小齿轮秒开设置）+ 思考等级切换 ========== */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div className="inline-flex items-center h-6 bg-white border border-[#E6E6E2] rounded-md pl-2 pr-1 gap-1 shadow-2xs">
          <Cpu className="w-3 h-3 text-[#787774] shrink-0" />
          <select
            value={currentModelKey}
            disabled={models.length === 0}
            onChange={(e) => {
              const [provider, ...rest] = e.target.value.split('::');
              const modelId = rest.join('::');
              if (provider && modelId) onSelectModel(provider, modelId);
            }}
            className="bg-transparent text-[11px] text-[#18181B] focus:outline-none max-w-[195px] cursor-pointer disabled:text-[#8E8E93]"
            title="快速切换当前会话使用的模型（原生 set_model）"
          >
            {models.length === 0 ? (
              <option value="">未配置模型（点右侧齿轮添加）</option>
            ) : (
              models.map((m) => (
                <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                  {m.provider} / {m.id}
                </option>
              ))
            )}
          </select>

          {/* 紧邻模型下拉框的小齿轮：秒开模型卡片设置中心 */}
          <button
            type="button"
            onClick={onOpenModelSettings}
            className="p-1 rounded hover:bg-[#F2F2EE] text-[#787774] hover:text-[#18181B] transition-colors cursor-pointer shrink-0"
            title="打开模型与账号小卡片设置"
          >
            <Settings className="w-3 h-3" />
          </button>
        </div>

        <label
          className="inline-flex items-center h-6 gap-1 bg-white border border-[#E6E6E2] rounded-md px-2 shadow-2xs"
          title="切换 Pi 原生思考深度等级（set_thinking_level）"
        >
          <Brain className="w-3 h-3 text-[#787774] shrink-0" />
          <select
            value={state?.thinkingLevel || 'off'}
            onChange={(e) => onSelectThinking(e.target.value as PiThinkingLevel)}
            className="bg-transparent text-[11px] text-[#18181B] focus:outline-none cursor-pointer"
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

      {/* ========== 右侧：上下文 Token 进度条 + 手动压缩 + HTML 导出 ========== */}
      <div className="flex items-center gap-2 shrink-0">
        <div
          className="hidden md:inline-flex items-center gap-1.5 px-2 h-6 rounded-md bg-white border border-[#E6E6E2] tabular-nums shadow-2xs"
          title={`上下文窗口占用：${clampedPercent}%｜累计消耗 Token：${stats?.tokens.total ?? 0}｜预估费用：$${(stats?.cost ?? 0).toFixed(4)}`}
        >
          <span className="text-[10.5px] text-[#787774]">上下文</span>
          <div className="w-12 h-1.5 rounded-full bg-[#ECECE8] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${progressBarColor}`}
              style={{ width: `${Math.max(clampedPercent, stats?.tokens.total ? 3 : 0)}%` }}
            />
          </div>
          <span className="text-[10.5px] font-mono text-[#18181B]">{clampedPercent}%</span>
        </div>

        <button
          type="button"
          onClick={onCompact}
          disabled={!runtime.connected || state?.isCompacting}
          className="inline-flex items-center gap-1 h-6 px-2 rounded-md hover:bg-[#EAEAE6] hover:text-[#18181B] disabled:opacity-40 transition-colors cursor-pointer"
          title="执行 Pi 原生 /compact 手动压缩上下文"
        >
          <Minimize2 className="w-3 h-3" />
          <span>{state?.isCompacting ? '压缩中' : '压缩'}</span>
        </button>

        <button
          type="button"
          onClick={onExportHtml}
          disabled={!runtime.connected}
          className="inline-flex items-center gap-1 h-6 px-2 rounded-md hover:bg-[#EAEAE6] hover:text-[#18181B] disabled:opacity-40 transition-colors cursor-pointer"
          title="调用 Pi 原生 export_html 导出当前会话独立网页档案"
        >
          <FileCode2 className="w-3 h-3" />
          <span>导出</span>
        </button>
      </div>
    </footer>
  );
};
