/**
 * ============================================================
 * 【模块说明】主画布宽屏全景工作台（src/components/trace/TracePanoramaView.tsx）
 * 【布局架构】
 *   - 左侧主列（独立滚动）：第 0 层开局装备底座 → 第 1 层总账与交互式彩色耗时占比条 → 第 2 层轮次故事线；
 *   - 中间边界：复用原生 ResizeHandle 支持丝滑左右拖拽调宽（双击恢复 42% 自适应默认比例）；
 *   - 右侧分栏：第 3 层 TraceInspectorPanel（默认宽度自适应容器 42%，拖拽范围 340px~660px，
 *     兼顾 1280×820、大屏及右侧同时展开 FilePreviewDrawer 时的自适应夹紧，绝不爆框）。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type {
  SessionTraceModel,
  TraceJumpAnchor,
  TraceNodeRecord,
  TraceTimeCategory,
} from '../../types/trace';
import { ResizeHandle } from '../ResizeHandle';
import { TraceLoadoutBar } from './TraceLoadoutBar';
import { TraceSummaryHeader } from './TraceSummaryHeader';
import { TraceStorylineList } from './TraceStorylineList';
import { TraceInspectorPanel } from './TraceInspectorPanel';

const MIN_INSPECTOR_WIDTH = 340;
const MAX_INSPECTOR_WIDTH = 660;
const MIN_LEFT_COLUMN_WIDTH = 380;

export interface TracePanoramaViewProps {
  /** 统一 4 层轨迹模型（由 App.tsx 双层 useMemo 计算，与简版抽屉共享单源） */
  model: SessionTraceModel;
  /** 本轮 / 全会话（跨视图共享状态） */
  scope: 'current_turn' | 'full_session';
  /** 切换本轮 / 全会话 */
  onScopeChange: (scope: 'current_turn' | 'full_session') => void;
  /** 当前选中的节点 ID（跨视图共享状态） */
  selectedNodeId: string | null;
  /** 更新选中节点 ID */
  onSelectNode: (nodeId: string | null) => void;
  /** 检查器当前页签（跨视图共享状态） */
  inspectorTab: 'plain' | 'json';
  /** 切换检查器页签 */
  onInspectorTabChange: (tab: 'plain' | 'json') => void;
  /** 来自外部（如简版抽屉 [详情 ↗]）的初始滚动定位请求 */
  externalScrollRequest?: { nodeId: string; nonce: number } | null;
  /** 刷新会话轨迹与环境快照 */
  onRefresh?: () => void;
  /** 点击「定位到对话」立即切回聊天并定位高亮 */
  onJumpToChat?: (anchor: TraceJumpAnchor) => void;
  /** 点击「预览文件」在右侧 FilePreviewDrawer 打开 */
  onPreviewFile?: (filePath: string) => void;
  /** 快捷打开设置中心「扩展与习惯」 */
  onOpenExtensionsSettings?: () => void;
  /** 点击分叉点徽章打开原生分支树抽屉 */
  onOpenTreeDrawer?: () => void;
}

export const TracePanoramaView: React.FC<TracePanoramaViewProps> = ({
  model,
  scope,
  onScopeChange,
  selectedNodeId,
  onSelectNode,
  inspectorTab,
  onInspectorTabChange,
  externalScrollRequest = null,
  onRefresh,
  onJumpToChat,
  onPreviewFile,
  onOpenExtensionsSettings,
  onOpenTreeDrawer,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1020);
  // null 表示跟随默认自适应 42%；用户手动拖拽后锁定为自定义像素值
  const [customInspectorWidth, setCustomInspectorWidth] = useState<number | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [activeTimeCategory, setActiveTimeCategory] = useState<TraceTimeCategory | null>(null);
  const [internalScrollReq, setInternalScrollReq] = useState<{
    nodeId: string;
    nonce: number;
  } | null>(null);

  // 监听主画布宽度变化，兼容窗口缩放、侧栏折展与右侧 FilePreviewDrawer 同开场景
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
    };
    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateWidth);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  // 合并外部与内部滚动请求（取 nonce 较新者）
  const effectiveScrollRequest = useMemo(() => {
    if (!externalScrollRequest) return internalScrollReq;
    if (!internalScrollReq) return externalScrollRequest;
    return externalScrollRequest.nonce >= internalScrollReq.nonce
      ? externalScrollRequest
      : internalScrollReq;
  }, [externalScrollRequest, internalScrollReq]);

  // 计算当前有效右侧检查器宽度（默认自适应 42%，并严格夹紧在 340~660px 且保证左列可读）
  const effectiveInspectorWidth = useMemo(() => {
    const dynamicMax = Math.max(
      280,
      Math.min(MAX_INSPECTOR_WIDTH, containerWidth - MIN_LEFT_COLUMN_WIDTH)
    );
    const dynamicMin = Math.min(MIN_INSPECTOR_WIDTH, dynamicMax);
    const desired =
      customInspectorWidth !== null ? customInspectorWidth : Math.round(containerWidth * 0.42);
    return Math.min(dynamicMax, Math.max(dynamicMin, desired));
  }, [containerWidth, customInspectorWidth]);

  const handleResizeInspector = useCallback(
    (dx: number) => {
      const dynamicMax = Math.max(
        280,
        Math.min(MAX_INSPECTOR_WIDTH, containerWidth - MIN_LEFT_COLUMN_WIDTH)
      );
      const dynamicMin = Math.min(MIN_INSPECTOR_WIDTH, dynamicMax);
      setCustomInspectorWidth((prev) => {
        const current = prev !== null ? prev : Math.round(containerWidth * 0.42);
        return Math.min(dynamicMax, Math.max(dynamicMin, Math.round(current - dx)));
      });
    },
    [containerWidth]
  );

  // 当前检查器展示的权威节点（若所选 ID 在切换会话后失效，自动平滑回退到默认推荐节点）
  const activeNode: TraceNodeRecord | null = useMemo(() => {
    if (selectedNodeId && model.nodeMap[selectedNodeId]) {
      return model.nodeMap[selectedNodeId];
    }
    if (model.defaultSelectedNodeId && model.nodeMap[model.defaultSelectedNodeId]) {
      return model.nodeMap[model.defaultSelectedNodeId];
    }
    return null;
  }, [selectedNodeId, model.nodeMap, model.defaultSelectedNodeId]);

  const effectiveSelectedId = activeNode?.id ?? null;

  /** 点击第 1 层耗时条或第 0 层热变更时：选中节点并驱动第 2 层平滑滚动到位 */
  const handleSelectAndScroll = useCallback(
    (nodeId: string) => {
      onSelectNode(nodeId);
      setInternalScrollReq({ nodeId, nonce: Date.now() });
    },
    [onSelectNode]
  );

  return (
    <div
      ref={containerRef}
      className="relative flex-1 min-w-0 h-full flex overflow-hidden bg-white border-t border-[#ECECEE]"
    >
      {/* 拖拽检查器分栏时的顶部微尺寸提示 */}
      {isDraggingSplit && (
        <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-40 px-2.5 py-1 rounded-full bg-zinc-900/85 text-white text-[11px] font-mono shadow-sm">
          详情检查器 {effectiveInspectorWidth} px
        </div>
      )}

      {/* ==================== 左列：第 0 层 + 第 1 层 + 第 2 层独立滚动 ==================== */}
      <div className="flex-1 min-w-0 h-full overflow-y-auto bg-[#F8F9FA]/45">
        <div className="max-w-[920px] mx-auto px-4 py-3.5 space-y-3">
          {/* 轻巧顶部元信息微条（来源模式、分叉提示与手动刷新） */}
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400 px-0.5">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span className="font-medium text-zinc-600">全量分层轨迹</span>
              <span>·</span>
              <span>
                {model.sourceMode === 'entries'
                  ? `原生树活跃路径 ${model.activePathLength} / 共 ${model.entryCount} 条目`
                  : model.sourceMode === 'fallback_messages'
                    ? '兼容消息视图'
                    : '空会话就绪态'}
              </span>
              {model.branchPointCount > 0 && (
                <>
                  <span>·</span>
                  <span>含 {model.branchPointCount} 处分叉点</span>
                </>
              )}
              {model.isLiveStreaming && (
                <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                  实时追踪中
                </span>
              )}
            </div>

            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-white border border-transparent hover:border-[#ECECEE] transition-colors cursor-pointer shrink-0"
                title="重新拉取全量原生轨迹与环境快照"
              >
                <RefreshCw className="w-3 h-3" />
                <span>刷新</span>
              </button>
            )}
          </div>

          {/* 第 0 层：开局装备与系统提示词底座 */}
          <TraceLoadoutBar
            loadout={model.loadout}
            selectedNodeId={effectiveSelectedId}
            onSelectNode={handleSelectAndScroll}
            onPreviewFile={onPreviewFile}
            onOpenExtensionsSettings={onOpenExtensionsSettings}
          />

          {/* 第 1 层：一句话总账与交互式彩色耗时占比条 */}
          <TraceSummaryHeader
            summary={model.summary}
            selectedNodeId={effectiveSelectedId}
            activeTimeCategory={activeTimeCategory}
            onToggleTimeCategory={setActiveTimeCategory}
            onSelectTimeSegment={handleSelectAndScroll}
            onPreviewFile={onPreviewFile}
          />

          {/* 第 2 层：按轮次故事线 + 压缩归档夹 + 里程碑横幅 */}
          <TraceStorylineList
            model={model}
            scope={scope}
            onScopeChange={onScopeChange}
            selectedNodeId={effectiveSelectedId}
            onSelectNode={onSelectNode}
            activeTimeCategory={activeTimeCategory}
            onClearTimeCategory={() => setActiveTimeCategory(null)}
            scrollToNodeRequest={effectiveScrollRequest}
            onJumpToChat={onJumpToChat}
            onOpenTreeDrawer={onOpenTreeDrawer}
          />
        </div>
      </div>

      {/* ==================== 中间可拖拽分栏把手 ==================== */}
      <ResizeHandle
        className="-ml-[4px] -mr-[4px]"
        title="左右拖动调整检查器宽度（双击恢复默认 42%）"
        onDelta={handleResizeInspector}
        onDragStateChange={setIsDraggingSplit}
        onReset={() => setCustomInspectorWidth(null)}
      />

      {/* ==================== 右列：第 3 层右侧双页签详情检查器 ==================== */}
      <div
        style={{ width: `${effectiveInspectorWidth}px` }}
        className="shrink-0 h-full border-l border-[#ECECEE] bg-white overflow-hidden"
      >
        <TraceInspectorPanel
          node={activeNode}
          activeTab={inspectorTab}
          onTabChange={onInspectorTabChange}
          onSelectNode={handleSelectAndScroll}
          onJumpToChat={onJumpToChat}
          onPreviewFile={onPreviewFile}
        />
      </div>
    </div>
  );
};
