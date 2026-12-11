/**
 * ============================================================
 * 【模块说明】Pi 原生 Extension UI 宿主组件（ExtensionUiHost）
 * 【核心职责】
 *   严格按照官方 docs/rpc-extension-ui.md 实现双向子协议：
 *   1. 阻塞式交互弹窗（select / confirm / input / editor）：
 *      当用户安装的 Pi 扩展（如权限确认、分支选择、配置输入）发出 extension_ui_request 时，
 *      弹出干净的桌面模态窗，提交后回传 extension_ui_response 唤醒扩展继续执行。
 *   2. 轻量通知气泡（notify）：支持 info / warning / error 三种样式展示。
 * ============================================================
 */
import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { PiExtensionUiRequest } from '../types/pi';

export interface NotifyToast {
  id: string;
  message: string;
  notifyType: 'info' | 'warning' | 'error';
}

interface ExtensionUiHostProps {
  /** 待响应的阻塞型扩展交互弹窗（一次展示队首那一个） */
  activeDialog: PiExtensionUiRequest | null;
  /** 回复扩展弹窗 */
  onRespond: (payload: {
    id: string;
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
  }) => void;
  /** 非阻塞通知列表 */
  toasts: NotifyToast[];
  onDismissToast: (id: string) => void;
}

export const ExtensionUiHost: React.FC<ExtensionUiHostProps> = ({
  activeDialog,
  onRespond,
  toasts,
  onDismissToast,
}) => {
  // input / editor 弹窗的输入内容
  const [textValue, setTextValue] = useState('');

  // 每当弹出一个新的输入/编辑弹窗，初始化默认值，并支持按 Esc 优雅取消
  useEffect(() => {
    if (!activeDialog) return;
    setTextValue(activeDialog.prefill || '');
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onRespond({ id: activeDialog.id, cancelled: true });
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [activeDialog, onRespond]);

  return (
    <>
      {/* 1. 右上角轻量扩展通知气泡栈（位于 40px 顶栏正下方，绝不遮挡顶栏与系统窗口按钮） */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed top-12 right-4 z-50 space-y-2 max-w-sm">
          {toasts.map((t) => {
            const style =
              t.notifyType === 'error'
                ? 'bg-red-50 border-red-200 text-red-900'
                : t.notifyType === 'warning'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-white border-[#E5E5E3] text-[#1F2328]';
            const icon =
              t.notifyType === 'error' ? (
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              ) : t.notifyType === 'warning' ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ) : (
                <Info className="w-4 h-4 text-blue-600 shrink-0" />
              );

            return (
              <div
                key={t.id}
                className={`pointer-events-auto px-3.5 py-2.5 rounded-xl border shadow-md flex items-start gap-2.5 text-xs ${style}`}
              >
                {icon}
                <span className="flex-1 leading-relaxed">{t.message}</span>
                <button
                  type="button"
                  onClick={() => onDismissToast(t.id)}
                  className="opacity-60 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 2. 阻塞型扩展交互弹窗（select / confirm / input / editor） */}
      {activeDialog && (
        <div className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-[#E5E5E3] shadow-2xl overflow-hidden">
            {/* 弹窗头部 */}
            <div className="px-5 py-4 border-b border-[#EFEFED] flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase tracking-wider text-[#9B9A97] font-medium">
                  Pi Extension · {activeDialog.method}
                </span>
                <h3 className="text-sm font-semibold text-[#1F2328] mt-0.5">
                  {activeDialog.title || '扩展交互请求'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => onRespond({ id: activeDialog.id, cancelled: true })}
                className="p-1 rounded-md text-[#787774] hover:bg-[#F7F7F5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 弹窗内容区：按 method 渲染对应原生控件 */}
            <div className="p-5 space-y-4">
              {activeDialog.message && (
                <p className="text-xs leading-relaxed text-[#57606A] whitespace-pre-wrap">
                  {activeDialog.message}
                </p>
              )}

              {/* select：选项按钮列表 */}
              {activeDialog.method === 'select' && (
                <div className="space-y-1.5 max-h-64 overflow-y-auto">
                  {(activeDialog.options || []).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => onRespond({ id: activeDialog.id, value: opt })}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-[#E5E5E3] bg-[#FBFbfa] hover:border-[#1F2328] hover:bg-white text-left text-xs font-medium text-[#1F2328] transition-colors cursor-pointer"
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}

              {/* confirm：是/否确认 */}
              {activeDialog.method === 'confirm' && (
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onRespond({ id: activeDialog.id, confirmed: false })}
                    className="px-3.5 py-2 rounded-lg border border-[#E5E5E3] text-xs text-[#57606A] hover:bg-[#F7F7F5] cursor-pointer"
                  >
                    拒绝 / 取消
                  </button>
                  <button
                    type="button"
                    onClick={() => onRespond({ id: activeDialog.id, confirmed: true })}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1F2328] text-white text-xs font-medium hover:bg-[#32383F] cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    确认执行
                  </button>
                </div>
              )}

              {/* input：单行文本输入 */}
              {activeDialog.method === 'input' && (
                <div className="space-y-3">
                  <input
                    type="text"
                    autoFocus
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        onRespond({ id: activeDialog.id, value: textValue });
                      }
                    }}
                    placeholder={activeDialog.placeholder || '请输入内容...'}
                    className="w-full px-3 py-2 rounded-lg border border-[#D0D7DE] text-xs text-[#1F2328] focus:border-[#1F2328] focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onRespond({ id: activeDialog.id, cancelled: true })}
                      className="px-3 py-1.5 rounded-lg border border-[#E5E5E3] text-xs text-[#57606A] hover:bg-[#F7F7F5] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => onRespond({ id: activeDialog.id, value: textValue })}
                      className="px-4 py-1.5 rounded-lg bg-[#1F2328] text-white text-xs font-medium hover:bg-[#32383F] cursor-pointer"
                    >
                      提交
                    </button>
                  </div>
                </div>
              )}

              {/* editor：多行文本编辑 */}
              {activeDialog.method === 'editor' && (
                <div className="space-y-3">
                  <textarea
                    rows={8}
                    autoFocus
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    className="w-full p-3 rounded-lg border border-[#D0D7DE] font-mono text-xs text-[#1F2328] focus:border-[#1F2328] focus:outline-none resize-y"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onRespond({ id: activeDialog.id, cancelled: true })}
                      className="px-3 py-1.5 rounded-lg border border-[#E5E5E3] text-xs text-[#57606A] hover:bg-[#F7F7F5] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => onRespond({ id: activeDialog.id, value: textValue })}
                      className="px-4 py-1.5 rounded-lg bg-[#1F2328] text-white text-xs font-medium hover:bg-[#32383F] cursor-pointer"
                    >
                      保存并返回
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
