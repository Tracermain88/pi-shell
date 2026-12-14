/**
 * ============================================================
 * 【模块说明】Pi 原生 Extension UI 宿主组件（src/components/ExtensionUiHost.tsx）
 * 【核心职责】
 *   严格按照官方 docs/rpc-extension-ui.md 实现双向子协议：
 *   1. 决策澄清选择题卡片（`__PI_SHELL_ASK_QUESTION__`）：支持单选/多选、自动高亮「推荐」项与自定义输入；
 *   2. 只读规划方案审批卡片（`__PI_SHELL_PLAN_APPROVAL__`）：展示实施步骤，一键「批准并开始执行」自动解锁写权限；
 *   3. 通用阻塞式交互弹窗（select / confirm / input / editor），含高危命令安全护栏确认框；
 *   4. 右上角轻量通知气泡（notify）：info / warning / error。
 * ============================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  HelpCircle,
  Info,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { PiExtensionUiRequest } from '../types/pi';

const ASK_QUESTION_MARKER = '__PI_SHELL_ASK_QUESTION__';
const PLAN_APPROVAL_MARKER = '__PI_SHELL_PLAN_APPROVAL__';

export interface NotifyToast {
  id: string;
  message: string;
  notifyType: 'info' | 'warning' | 'error';
}

interface AskQuestionItem {
  question: string;
  options: string[];
  multiSelect?: boolean;
}

interface PlanApprovalPayload {
  title: string;
  summary: string;
  steps: string[];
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

/** 剥离选项前部的 (推荐) / (Recommended) 标注，返回纯文案与是否推荐标记 */
function parseOptionLabel(raw: string): { label: string; recommended: boolean } {
  const recRe = /^\s*(?:\((?:推荐|Recommended)\)|（推荐）)\s*/i;
  if (recRe.test(raw)) {
    return { label: raw.replace(recRe, '').trim() || raw, recommended: true };
  }
  return { label: raw, recommended: false };
}

export const ExtensionUiHost: React.FC<ExtensionUiHostProps> = ({
  activeDialog,
  onRespond,
  toasts,
  onDismissToast,
}) => {
  // 通用 input / editor 输入内容
  const [textValue, setTextValue] = useState('');

  // ask_question 决策问答状态（按题号索引选中项与自定义补充说明）
  const [selectedByQ, setSelectedByQ] = useState<Record<number, string[]>>({});
  const [customByQ, setCustomByQ] = useState<Record<number, string>>({});

  // submit_plan 审批补充意见
  const [planFeedback, setPlanFeedback] = useState('');

  // 用 Ref 持有最新回调与审批意见，确保独立键盘监听不因父组件内联回调引用变化而误重置表单
  const onRespondRef = useRef(onRespond);
  onRespondRef.current = onRespond;
  const planFeedbackRef = useRef(planFeedback);
  planFeedbackRef.current = planFeedback;
  const activeDialogRef = useRef(activeDialog);
  activeDialogRef.current = activeDialog;

  // 解析专属富交互卡片载荷（ask_question 或 submit_plan）
  const askPayload = useMemo<{ questions: AskQuestionItem[] } | null>(() => {
    if (!activeDialog || activeDialog.method !== 'input' || activeDialog.title !== ASK_QUESTION_MARKER) {
      return null;
    }
    try {
      const parsed = JSON.parse(activeDialog.placeholder || '{}') as {
        questions?: AskQuestionItem[];
      };
      if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
        return { questions: parsed.questions };
      }
    } catch {
      // 回退普通输入框
    }
    return null;
  }, [activeDialog]);

  const planPayload = useMemo<PlanApprovalPayload | null>(() => {
    if (!activeDialog || activeDialog.method !== 'input' || activeDialog.title !== PLAN_APPROVAL_MARKER) {
      return null;
    }
    try {
      const parsed = JSON.parse(activeDialog.placeholder || '{}') as Partial<PlanApprovalPayload>;
      if (parsed.title || (Array.isArray(parsed.steps) && parsed.steps.length > 0)) {
        return {
          title: parsed.title || '实施方案审批',
          summary: parsed.summary || '',
          steps: Array.isArray(parsed.steps) ? parsed.steps : [],
        };
      }
    } catch {
      // 回退普通输入框
    }
    return null;
  }, [activeDialog]);

  // 仅在切换至全新弹窗（activeDialog.id 变化）时初始化表单状态，绝不被后台流式/Toast 重渲染清空
  useEffect(() => {
    const dialog = activeDialogRef.current;
    if (!dialog) return;
    setTextValue(dialog.prefill || '');
    setPlanFeedback('');
    if (askPayload) {
      // 若每道单选题首位带 (推荐)，默认轻选以减少点击成本（用户可再次点击取消或改选）
      const initSelected: Record<number, string[]> = {};
      askPayload.questions.forEach((q, idx) => {
        if (!q.multiSelect && q.options[0] && parseOptionLabel(q.options[0]).recommended) {
          initSelected[idx] = [q.options[0]];
        } else {
          initSelected[idx] = [];
        }
      });
      setSelectedByQ(initSelected);
      setCustomByQ({});
    } else {
      setSelectedByQ({});
      setCustomByQ({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDialog?.id]);

  // 独立处理按 Esc 关闭弹窗（submit_plan 保持与右上角 X / 继续调整方案一致以保留已填意见；上层有菜单/灯箱时不误杀）
  const activeDialogId = activeDialog?.id;
  const isPlanApprovalDialog = Boolean(planPayload);
  useEffect(() => {
    if (!activeDialogId) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (
        document.querySelector('[role="menu"]') ||
        document.querySelector('[data-trace-lightbox="true"]')
      ) {
        return;
      }
      e.preventDefault();
      if (isPlanApprovalDialog) {
        onRespondRef.current({
          id: activeDialogId,
          value: JSON.stringify({
            approved: false,
            feedback: planFeedbackRef.current.trim() || undefined,
          }),
        });
      } else {
        onRespondRef.current({ id: activeDialogId, cancelled: true });
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [activeDialogId, isPlanApprovalDialog]);

  const toggleQuestionOption = (qIdx: number, opt: string, multiSelect?: boolean) => {
    setSelectedByQ((prev) => {
      const cur = prev[qIdx] || [];
      const exists = cur.includes(opt);
      if (multiSelect) {
        return { ...prev, [qIdx]: exists ? cur.filter((x) => x !== opt) : [...cur, opt] };
      }
      // 单选支持再次点击取消选中，方便用户取消推荐项后仅填写自定义补充输入
      return { ...prev, [qIdx]: exists ? [] : [opt] };
    });
  };

  const handleSubmitAskQuestions = () => {
    if (!activeDialog || !askPayload) return;
    const answers = askPayload.questions.map((q, idx) => ({
      question: q.question,
      selected: selectedByQ[idx] || [],
      customText: (customByQ[idx] || '').trim() || undefined,
    }));
    onRespond({
      id: activeDialog.id,
      value: JSON.stringify({ skipped: false, answers }),
    });
  };

  const handleSubmitPlanDecision = (approved: boolean) => {
    if (!activeDialog) return;
    onRespond({
      id: activeDialog.id,
      value: JSON.stringify({
        approved,
        feedback: planFeedback.trim() || undefined,
      }),
    });
  };

  const isGuardConfirm =
    activeDialog?.method === 'confirm' &&
    Boolean(activeDialog.title && activeDialog.title.includes('安全护栏'));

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

      {/* 2A. 决策澄清选择题卡片（ask_question） */}
      {activeDialog && askPayload && (
        <div className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1.5px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-label="方案决策确认卡片"
            className="w-full max-w-[540px] max-h-[82vh] rounded-2xl bg-white border border-[#ECECEE] shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="px-5 py-3.5 border-b border-[#F1F2F4] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-6 h-6 rounded-lg bg-zinc-100 flex items-center justify-center text-zinc-700 shrink-0">
                  <HelpCircle className="w-3.5 h-3.5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-[13.5px] font-semibold text-[#18181B]">
                    确认你的偏好后再继续
                  </h3>
                  <p className="text-[11px] text-zinc-400">
                    共 {askPayload.questions.length} 项决策 · 点选后 AI 将按你的选择执行
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  onRespond({
                    id: activeDialog.id,
                    value: JSON.stringify({ skipped: true, answers: [] }),
                  })
                }
                className="p-1 rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
                title="跳过"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {askPayload.questions.map((q, qIdx) => {
                const pickedList = selectedByQ[qIdx] || [];
                return (
                  <div key={qIdx} className="space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-zinc-900 leading-snug">
                        {askPayload.questions.length > 1 ? `${qIdx + 1}. ` : ''}
                        {q.question}
                      </span>
                      {q.multiSelect && (
                        <span className="px-1.5 py-[1px] rounded bg-zinc-100 text-[10px] text-zinc-500 shrink-0">
                          可多选
                        </span>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      {q.options.map((opt) => {
                        const isPicked = pickedList.includes(opt);
                        const { label, recommended } = parseOptionLabel(opt);
                        return (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => toggleQuestionOption(qIdx, opt, q.multiSelect)}
                            className={`w-full px-3.5 py-2.5 rounded-xl border text-left transition-all flex items-center justify-between gap-2.5 cursor-pointer ${
                              isPicked
                                ? 'border-zinc-900 bg-zinc-900/[0.03] text-zinc-950'
                                : 'border-[#ECECEE] bg-white hover:border-zinc-300 hover:bg-[#FAFAFB] text-zinc-700'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <span
                                className={`w-4 h-4 shrink-0 flex items-center justify-center border transition-colors ${
                                  q.multiSelect ? 'rounded-[4px]' : 'rounded-full'
                                } ${
                                  isPicked
                                    ? 'bg-zinc-900 border-zinc-900 text-white'
                                    : 'bg-white border-zinc-300'
                                }`}
                              >
                                {isPicked && <Check className="w-2.5 h-2.5" />}
                              </span>
                              <span className="text-[12.5px] leading-snug">{label}</span>
                            </div>
                            {recommended && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[10.5px] font-medium shrink-0">
                                <Sparkles className="w-2.5 h-2.5" />
                                推荐
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <input
                      type="text"
                      value={customByQ[qIdx] || ''}
                      onChange={(e) =>
                        setCustomByQ((prev) => ({ ...prev, [qIdx]: e.target.value }))
                      }
                      placeholder="其他想法或补充要求（可选）…"
                      className="w-full h-8 px-3 rounded-lg border border-zinc-200/80 bg-[#FAFAFB] focus:bg-white focus:border-zinc-400 outline-none text-[12px] text-zinc-800 placeholder:text-zinc-400"
                    />
                  </div>
                );
              })}
            </div>

            <div className="px-5 py-3 border-t border-[#F1F2F4] bg-[#FAFAFB] flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  onRespond({
                    id: activeDialog.id,
                    value: JSON.stringify({ skipped: true, answers: [] }),
                  })
                }
                className="px-3 py-1.5 rounded-lg text-[12px] text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/50 transition-colors cursor-pointer"
              >
                跳过，按推荐默认处理
              </button>
              <button
                type="button"
                onClick={handleSubmitAskQuestions}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12.5px] font-medium transition-colors cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>提交回答</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2B. 只读规划方案审批卡片（submit_plan） */}
      {activeDialog && planPayload && (
        <div className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1.5px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-label="规划方案审批卡片"
            className="w-full max-w-[560px] max-h-[84vh] rounded-2xl bg-white border border-[#ECECEE] shadow-2xl overflow-hidden flex flex-col"
          >
            <div className="px-5 py-3.5 border-b border-[#F1F2F4] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-700 shrink-0">
                  <ClipboardCheck className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-[10.5px] font-medium text-amber-700">
                    只读规划已完成 · 等待你的批准
                  </div>
                  <h3 className="text-[14px] font-semibold text-[#18181B] truncate">
                    {planPayload.title}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleSubmitPlanDecision(false)}
                className="p-1 rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {planPayload.summary && (
                <div className="p-3 rounded-xl bg-[#FAFAFB] border border-[#ECECEE] text-[12.5px] leading-relaxed text-zinc-700 whitespace-pre-wrap">
                  {planPayload.summary}
                </div>
              )}

              {planPayload.steps.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-zinc-400">
                    拟执行步骤 ({planPayload.steps.length})
                  </div>
                  <ol className="space-y-1.5">
                    {planPayload.steps.map((step, i) => (
                      <li
                        key={i}
                        className="px-3 py-2 rounded-lg border border-[#F1F2F4] bg-white flex items-start gap-2.5 text-[12.5px] text-zinc-800 leading-snug"
                      >
                        <span className="w-4.5 h-4.5 rounded-full bg-zinc-100 text-zinc-600 text-[10.5px] font-mono font-medium flex items-center justify-center shrink-0 mt-0.5">
                          {i + 1}
                        </span>
                        <span className="flex-1">{step}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <textarea
                rows={2}
                value={planFeedback}
                onChange={(e) => setPlanFeedback(e.target.value)}
                placeholder="可选：补充修改意见或约束（批准或打回修改时都会一并转达给 AI）…"
                className="w-full p-2.5 rounded-xl border border-zinc-200/90 bg-[#FAFAFB] focus:bg-white focus:border-zinc-400 outline-none text-[12px] text-zinc-800 placeholder:text-zinc-400 resize-none"
              />
            </div>

            <div className="px-5 py-3 border-t border-[#F1F2F4] bg-[#FAFAFB] flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleSubmitPlanDecision(false)}
                className="px-3.5 py-1.5 rounded-lg border border-zinc-200 bg-white hover:bg-zinc-50 text-[12px] text-zinc-700 cursor-pointer transition-colors"
              >
                继续调整方案（保持只读）
              </button>
              <button
                type="button"
                onClick={() => handleSubmitPlanDecision(true)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#18181B] hover:bg-zinc-800 text-white text-[12.5px] font-medium cursor-pointer transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>批准并开始执行</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2C. 通用阻塞型扩展交互弹窗（select / confirm / input / editor，含安全护栏高危确认） */}
      {activeDialog && !askPayload && !planPayload && (
        <div className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div
            className={`w-full ${
              activeDialog.method === 'editor'
                ? 'max-w-2xl max-h-[84vh] flex flex-col'
                : 'max-w-md'
            } rounded-2xl bg-white border border-[#E5E5E3] shadow-2xl overflow-hidden`}
          >
            {/* 弹窗头部 */}
            <div className="px-5 py-4 border-b border-[#EFEFED] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                {isGuardConfirm && (
                  <div className="w-7 h-7 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
                    <ShieldAlert className="w-4 h-4" />
                  </div>
                )}
                <div className="min-w-0">
                  <span className="text-[10px] uppercase tracking-wider text-[#9B9A97] font-medium">
                    {isGuardConfirm ? '安全护栏拦截' : `Pi Extension · ${activeDialog.method}`}
                  </span>
                  <h3 className="text-sm font-semibold text-[#1F2328] mt-0.5 truncate">
                    {activeDialog.title || '扩展交互请求'}
                  </h3>
                </div>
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
            <div
              className={`p-5 space-y-4 ${
                activeDialog.method === 'editor' ? 'flex-1 min-h-0 overflow-y-auto' : ''
              }`}
            >
              {activeDialog.message && (
                <p
                  className={`text-xs leading-relaxed whitespace-pre-wrap break-all ${
                    isGuardConfirm
                      ? 'p-3 rounded-xl bg-zinc-50 border border-zinc-200/80 font-mono text-zinc-800'
                      : 'text-[#57606A]'
                  }`}
                >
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
                    autoFocus={isGuardConfirm}
                    onClick={() => onRespond({ id: activeDialog.id, confirmed: false })}
                    className="px-3.5 py-2 rounded-lg border border-[#E5E5E3] text-xs text-[#57606A] hover:bg-[#F7F7F5] cursor-pointer focus:outline-none focus:ring-2 focus:ring-zinc-400/60"
                  >
                    {isGuardConfirm ? '阻止执行' : '拒绝 / 取消'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRespond({ id: activeDialog.id, confirmed: true })}
                    className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-white text-xs font-medium cursor-pointer ${
                      isGuardConfirm
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-[#1F2328] hover:bg-[#32383F]'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {isGuardConfirm ? '确认放行' : '确认执行'}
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
                      if (
                        e.key === 'Enter' &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229
                      ) {
                        e.preventDefault();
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
                    rows={14}
                    autoFocus
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        (e.ctrlKey || e.metaKey) &&
                        e.key === 'Enter' &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229
                      ) {
                        e.preventDefault();
                        onRespond({ id: activeDialog.id, value: textValue });
                      }
                    }}
                    className="w-full max-h-[52vh] p-3 rounded-lg border border-[#D0D7DE] font-mono text-xs leading-relaxed text-[#1F2328] focus:border-[#1F2328] focus:outline-none resize-y"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[#9B9A97]">
                      可按 Ctrl+Enter 快捷确认提交
                    </span>
                    <div className="flex justify-end gap-2 shrink-0">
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
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
