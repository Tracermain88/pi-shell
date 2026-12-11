/**
 * ============================================================
 * 【模块说明】原生底部输入与运行中插话排队区（Composer）
 * 【核心原生能力】
 *   1. 支持普通发送（prompt），也支持粘贴/选择本地图片按 Pi 原生 ImageContent 透传。
 *   2. 输入 `/` 自动弹出 Pi 原生命令与已安装 Skills 菜单（来自 get_commands）。
 *   3. 运行中不锁死：
 *      - 一键发「Steer 纠偏」（当前工具结束立即改方向）
 *      - 一键发「FollowUp 排队」（本轮干完再执行）
 *      - 实时展示来自 `queue_update` 的待处理队列，并支持优雅停止（clear_queue + abort）
 *   4. 原生承接扩展通过 `setWidget` 挂载在输入框上方或下方的提示块。
 * ============================================================
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  Send,
  Square,
  ImagePlus,
  CornerDownRight,
  Clock,
  X,
  Trash2,
  Slash,
} from 'lucide-react';
import type { PiImageContent, PiSlashCommand } from '../types/pi';

interface ComposerProps {
  /** 输入框文本（由父组件受控，方便扩展通过 set_editor_text 预填内容） */
  value: string;
  onChange: (next: string) => void;
  /** Pi 当前是否正在流式运行 */
  isStreaming: boolean;
  /** 进程是否已连接 */
  connected: boolean;
  /** Pi 原生可发现命令与 Skills（来自 get_commands） */
  commands: PiSlashCommand[];
  /** 来自 queue_update 的当前待执行排队消息 */
  steeringQueue: string[];
  followUpQueue: string[];
  /** 来自扩展 setWidget 的上方/下方提示块 */
  aboveWidgets: Array<{ key: string; lines: string[] }>;
  belowWidgets: Array<{ key: string; lines: string[] }>;
  /** 普通发送 */
  onSendPrompt: (message: string, images: PiImageContent[]) => void;
  /** 运行中插话纠偏 */
  onSendSteer: (message: string, images: PiImageContent[]) => void;
  /** 运行中排队后续任务 */
  onSendFollowUp: (message: string, images: PiImageContent[]) => void;
  /** 停止当前运行（先 clear_queue 恢复排队文字，再 abort） */
  onAbort: () => void;
  /** 清空排队 */
  onClearQueue: () => void;
}

export const Composer: React.FC<ComposerProps> = ({
  value,
  onChange,
  isStreaming,
  connected,
  commands,
  steeringQueue,
  followUpQueue,
  aboveWidgets,
  belowWidgets,
  onSendPrompt,
  onSendSteer,
  onSendFollowUp,
  onAbort,
  onClearQueue,
}) => {
  // 待随本条消息一起发送的本地图片附件列表
  const [images, setImages] = useState<PiImageContent[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 当输入框以 `/` 开头且没有换行时，匹配 Pi 原生命令与 Skills 候选列表
  const slashMatches = useMemo(() => {
    if (!value.startsWith('/') || value.includes('\n') || value.includes(' ')) {
      return [];
    }
    const query = value.slice(1).toLowerCase();
    return commands.filter((c) => c.name.toLowerCase().includes(query)).slice(0, 8);
  }, [value, commands]);

  /** 读取图片 File 转为 Pi 原生要求的纯 base64 ImageContent */
  const appendImageFiles = (files: FileList | File[]) => {
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') return;
        const commaIdx = reader.result.indexOf(',');
        const base64 = commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result;
        setImages((prev) => [...prev, { type: 'image', data: base64, mimeType: file.type }]);
      };
      reader.readAsDataURL(file);
    });
  };

  // 支持直接 Ctrl+V 粘贴截图到输入框
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedImages: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) pastedImages.push(f);
      }
    }
    if (pastedImages.length > 0) {
      appendImageFiles(pastedImages);
    }
  };

  // 提交辅助函数
  const dispatchMessage = (mode: 'prompt' | 'steer' | 'followUp') => {
    const text = value.trim();
    if (!text && images.length === 0) return;

    const attached = [...images];
    onChange('');
    setImages([]);

    if (mode === 'steer') {
      onSendSteer(text, attached);
    } else if (mode === 'followUp') {
      onSendFollowUp(text, attached);
    } else {
      onSendPrompt(text, attached);
    }
  };

  // 回车发送（空闲发 prompt，运行中直接按 Enter 默认走 Steer 纠偏；Shift+Enter 换行）
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      dispatchMessage(isStreaming ? 'steer' : 'prompt');
    } else if (e.key === 'Escape' && isStreaming) {
      e.preventDefault();
      onAbort();
    }
  };

  const hasQueue = steeringQueue.length > 0 || followUpQueue.length > 0;

  return (
    <div className="shrink-0 px-6 pb-4 pt-2 bg-white">
      <div className="max-w-3xl mx-auto space-y-2 relative">
        {/* 1. 扩展挂载在输入框上方的 Widget（aboveEditor） */}
        {aboveWidgets.map((w) => (
          <div
            key={w.key}
            className="px-3 py-2 rounded-lg bg-[#F7F7F5] border border-[#E5E5E3] font-mono text-[11px] text-[#57606A] whitespace-pre-wrap"
          >
            {w.lines.join('\n')}
          </div>
        ))}

        {/* 2. 当前运行中的 Steer / FollowUp 待执行队列展示 */}
        {hasQueue && (
          <div className="px-3 py-2 rounded-xl bg-[#FBFbfa] border border-[#E5E5E3] space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-[11px] text-[#787774]">
              <span>等待送达 Pi 的消息队列</span>
              <button
                type="button"
                onClick={onClearQueue}
                className="inline-flex items-center gap-1 hover:text-red-600 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                清空队列
              </button>
            </div>
            {steeringQueue.map((q, i) => (
              <div key={`s-${i}`} className="flex items-center gap-1.5 text-[#1F2328]">
                <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[10px] font-medium shrink-0">
                  Steer 纠偏
                </span>
                <span className="truncate">{q}</span>
              </div>
            ))}
            {followUpQueue.map((q, i) => (
              <div key={`f-${i}`} className="flex items-center gap-1.5 text-[#1F2328]">
                <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] font-medium shrink-0">
                  FollowUp 排队
                </span>
                <span className="truncate">{q}</span>
              </div>
            ))}
          </div>
        )}

        {/* 3. `/` 原生命令与 Skills 候选弹层 */}
        {slashMatches.length > 0 && (
          <div className="absolute bottom-full left-0 right-0 mb-2 rounded-xl bg-white border border-[#E5E5E3] shadow-lg overflow-hidden z-30">
            <div className="px-3 py-1.5 border-b border-[#EFEFED] bg-[#FBFbfa] text-[10px] text-[#787774] flex items-center gap-1">
              <Slash className="w-3 h-3" />
              Pi 原生命令 / Skills / 扩展指令
            </div>
            <div className="max-h-48 overflow-y-auto divide-y divide-[#F3F3F0]">
              {slashMatches.map((cmd) => (
                <button
                  key={cmd.name}
                  type="button"
                  onClick={() => onChange(`/${cmd.name} `)}
                  className="w-full px-3 py-2 text-left hover:bg-[#F7F7F5] flex items-center justify-between gap-3 cursor-pointer"
                >
                  <span className="font-mono text-xs font-medium text-[#1F2328]">
                    /{cmd.name}
                  </span>
                  <span className="text-[11px] text-[#787774] truncate">
                    {cmd.description || cmd.source || ''}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 4. 主输入卡片容器 */}
        <div
          className={`rounded-2xl border bg-white transition-colors ${
            isStreaming
              ? 'border-blue-300 shadow-xs'
              : 'border-[#D8D8D4] focus-within:border-[#1F2328] shadow-2xs'
          }`}
        >
          {/* 已粘贴/选择的图片预览条 */}
          {images.length > 0 && (
            <div className="px-3.5 pt-3 flex flex-wrap gap-2">
              {images.map((img, idx) => (
                <div
                  key={idx}
                  className="relative group w-16 h-16 rounded-lg border border-[#E5E5E3] overflow-hidden bg-[#F7F7F5]"
                >
                  <img
                    src={`data:${img.mimeType};base64,${img.data}`}
                    alt="待发送图片"
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                    className="absolute top-0.5 right-0.5 p-0.5 rounded-full bg-black/65 text-white opacity-0 group-hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* 多行文本输入区 */}
          <textarea
            rows={2}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isStreaming
                ? 'Pi 正在干活中… 输入新指令可随时按 Steer 纠偏或 FollowUp 排队（Esc 停止）'
                : '向 Pi 发指令（输入 / 呼出原生命令，Ctrl+V 粘贴图片，Enter 发送，Shift+Enter 换行）'
            }
            className="w-full px-4 pt-3 pb-2 text-[13.5px] leading-relaxed text-[#1F2328] placeholder:text-[#9B9A97] bg-transparent resize-none focus:outline-none max-h-44"
          />

          {/* 底部工具与发送按钮条 */}
          <div className="px-3 pb-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="p-1.5 rounded-lg text-[#6B6F76] hover:bg-[#F3F3F0] hover:text-[#1F2328] cursor-pointer"
                title="附加本地图片（支持直接 Ctrl+V 粘贴截图）"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) appendImageFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </div>

            {/* 根据运行状态切换：空闲=发送；运行中=Steer 纠偏 + FollowUp 排队 + 停止 */}
            <div className="flex items-center gap-1.5">
              {isStreaming ? (
                <>
                  <button
                    type="button"
                    disabled={!connected || (!value.trim() && images.length === 0)}
                    onClick={() => dispatchMessage('steer')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-40 cursor-pointer"
                    title="Steer：等当前工具跑完立即纠正方向"
                  >
                    <CornerDownRight className="w-3.5 h-3.5" />
                    Steer 纠偏
                  </button>
                  <button
                    type="button"
                    disabled={!connected || (!value.trim() && images.length === 0)}
                    onClick={() => dispatchMessage('followUp')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#D0D7DE] bg-white text-xs font-medium text-[#1F2328] hover:bg-[#F3F3F0] disabled:opacity-40 cursor-pointer"
                    title="FollowUp：等本轮任务彻底完成后自动接着做"
                  >
                    <Clock className="w-3.5 h-3.5" />
                    FollowUp 排队
                  </button>
                  <button
                    type="button"
                    onClick={onAbort}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700 cursor-pointer"
                    title="中止当前运行（Esc）"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    停止
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!connected || (!value.trim() && images.length === 0)}
                  onClick={() => dispatchMessage('prompt')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#1F2328] text-white text-xs font-medium hover:bg-[#32383F] disabled:opacity-35 transition-colors cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  发送
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 5. 扩展挂载在输入框下方的 Widget（belowEditor） */}
        {belowWidgets.map((w) => (
          <div
            key={w.key}
            className="px-3 py-2 rounded-lg bg-[#F7F7F5] border border-[#E5E5E3] font-mono text-[11px] text-[#57606A] whitespace-pre-wrap"
          >
            {w.lines.join('\n')}
          </div>
        ))}
      </div>
    </div>
  );
};
