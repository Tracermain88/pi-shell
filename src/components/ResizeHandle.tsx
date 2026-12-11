/**
 * ============================================================
 * 【模块说明】极简隐形水平拖拽调宽把手（src/components/ResizeHandle.tsx）
 * 【设计规范】
 *   - 平时几乎隐形，绝不破坏 Antigravity 2.0 极简画布留白；
 *   - 鼠标悬停到模块边界（8px 宽可命中热区）时柔和浮现 2px 精细竖线并切换为左右拉伸光标（col-resize）；
 *   - 拖拽期间自动锁定全局光标与禁用文本误选，松开瞬间还原；
 *   - 支持双击边界一键恢复默认宽度，兼顾自由度与顺手体验。
 * ============================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface ResizeHandleProps {
  /** 每次拖拽水平位移增量回调（单位 px；向右拖动为正，向左拖动为负） */
  onDelta: (deltaX: number) => void;
  /** 开始/结束拖拽通知（可用于在父级展示实时像素宽度徽标） */
  onDragStateChange?: (dragging: boolean) => void;
  /** 双击恢复默认宽度 */
  onReset?: () => void;
  /** 悬停提示文案 */
  title?: string;
  /** 附加定位或层级样式 */
  className?: string;
  /** 是否在悬停时额外展示柔和的中间小把手胶囊（适合中间对话内容区左右两侧边界） */
  showCenterPill?: boolean;
}

export const ResizeHandle: React.FC<ResizeHandleProps> = ({
  onDelta,
  onDragStateChange,
  onReset,
  title = '左右拖动调整宽度（双击重置）',
  className = '',
  showCenterPill = false,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const lastXRef = useRef<number>(0);
  const cleanupDragRef = useRef<(() => void) | null>(null);
  const onDeltaRef = useRef(onDelta);
  const onDragStateChangeRef = useRef(onDragStateChange);

  useEffect(() => {
    onDeltaRef.current = onDelta;
    onDragStateChangeRef.current = onDragStateChange;
  }, [onDelta, onDragStateChange]);

  // 组件意外卸载时兜底恢复全局光标与选中状态
  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
    };
  }, []);

  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // 仅响应鼠标左键
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    cleanupDragRef.current?.();
    lastXRef.current = e.clientX;
    setIsDragging(true);
    onDragStateChangeRef.current?.(true);

    // 拖拽期间统一锁定全局光标并避免文本意外选中
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvt: MouseEvent) => {
      const dx = moveEvt.clientX - lastXRef.current;
      if (dx !== 0) {
        lastXRef.current = moveEvt.clientX;
        onDeltaRef.current(dx);
      }
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      cleanupDragRef.current = null;
      setIsDragging(false);
      onDragStateChangeRef.current?.(false);
    };

    cleanupDragRef.current = cleanup;
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  }, []);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      onMouseDown={handleMouseDown}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onReset?.();
      }}
      title={title}
      className={`group/resize relative w-[8px] shrink-0 cursor-col-resize select-none z-20 flex items-center justify-center ${className}`}
    >
      {/* 精细 2px 视觉竖线：平时透明，悬停柔和显现，拖动时加浓 */}
      <div
        className={`w-[2px] h-full rounded-full transition-colors duration-150 ${
          isDragging
            ? 'bg-zinc-900/70'
            : 'bg-transparent group-hover/resize:bg-zinc-300/90'
        }`}
      />

      {/* 对话内容框左右边界可选微型居中握把提示 */}
      {showCenterPill && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 w-1 h-9 rounded-full transition-all duration-150 ${
            isDragging
              ? 'bg-zinc-800 opacity-100 scale-y-110'
              : 'bg-zinc-300 opacity-0 group-hover/resize:opacity-100'
          }`}
        />
      )}
    </div>
  );
};
