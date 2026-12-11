/**
 * ============================================================
 * 【模块说明】Pi Shell 桌面客户端主界面总控（src/App.tsx）
 * 【核心职责】
 *   1. 在应用打开时连接 Electron 主进程的 PiRpcBridge（`pi --mode rpc`），
 *      同步拉取 get_state、get_messages、get_available_models、get_commands、
 *      get_session_stats、get_tree 与磁盘原生 .jsonl 会话列表。
 *   2. 严格按官方 docs/json.md 协议处理所有流式事件：
 *      - message_start / message_update（delta 增量重构）/ message_end（权威替换）
 *      - tool_execution_start / tool_execution_update / tool_execution_end
 *      - queue_update / session_info_changed / thinking_level_changed / agent_settled
 *   3. 完整承接 docs/rpc-extension-ui.md 的 9 类扩展 UI 请求（弹窗 + 通知 + 状态 + 挂件）。
 * ============================================================
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SessionSidebar } from './components/SessionSidebar';
import { MessageList } from './components/MessageList';
import { Composer } from './components/Composer';
import { StatusFooter } from './components/StatusFooter';
import { TreeDrawer } from './components/TreeDrawer';
import { ExtensionUiHost, type NotifyToast } from './components/ExtensionUiHost';
import type {
  BridgeRuntimeInfo,
  LiveToolExecution,
  NativeSessionSummary,
  PiAgentMessage,
  PiExtensionUiRequest,
  PiForkMessageItem,
  PiImageContent,
  PiModel,
  PiSessionState,
  PiSessionStats,
  PiSlashCommand,
  PiTextContent,
  PiThinkingContent,
  PiThinkingLevel,
  PiToolCallContent,
  PiTreeNode,
} from './types/pi';

/** 用来在流式吐字过程中暂存每个 contentIndex 块的增量内容 */
type StreamingBlock = PiTextContent | PiThinkingContent | PiToolCallContent;

interface ExtensionWidget {
  key: string;
  lines: string[];
  placement: 'aboveEditor' | 'belowEditor';
}

/** 构造一条初始空的流式助手消息 */
function createEmptyStreamingAssistant(base?: Partial<PiAgentMessage>): PiAgentMessage {
  return {
    role: 'assistant',
    content: [],
    model: base?.model,
    provider: base?.provider,
    stopReason: 'pending',
    timestamp: Date.now(),
  };
}

export function App() {
  const api = window.piShell;
  const isBrowserPreview = !api;

  // ========== 1. 原生运行态与会话核心数据 ==========
  const [runtime, setRuntime] = useState<BridgeRuntimeInfo>({
    connected: false,
    cwd: 'D:\\aiwork',
    agentDir: 'D:\\aiwork\\piwork\\pi-agent',
    piVersion: 'v1.9.1',
  });
  const [sessionState, setSessionState] = useState<PiSessionState | null>(null);
  const [sessionStats, setSessionStats] = useState<PiSessionStats | null>(null);
  const [models, setModels] = useState<PiModel[]>([]);
  const [thinkingLevels, setThinkingLevels] = useState<PiThinkingLevel[]>(['off']);
  const [commands, setCommands] = useState<PiSlashCommand[]>([]);

  // 磁盘原生会话列表 & 树状分支数据
  const [sessions, setSessions] = useState<NativeSessionSummary[]>([]);
  const [showAllWorkspaces, setShowAllWorkspaces] = useState<boolean>(false);
  const [isTreeOpen, setIsTreeOpen] = useState<boolean>(false);
  const [treeData, setTreeData] = useState<{ tree: PiTreeNode[]; leafId: string | null }>({
    tree: [],
    leafId: null,
  });
  const [forkableMessages, setForkableMessages] = useState<PiForkMessageItem[]>([]);

  // 对话消息、流式重构缓冲与工具实时追踪
  const [messages, setMessages] = useState<PiAgentMessage[]>([]);
  const [streamingMessage, setStreamingMessage] = useState<PiAgentMessage | null>(null);
  const [liveTools, setLiveTools] = useState<Record<string, LiveToolExecution>>({});
  const streamingBlocksRef = useRef<StreamingBlock[]>([]);
  const toolArgBuffersRef = useRef<Record<number, string>>({});

  // 输入框内容 & 运行中排队队列
  const [editorText, setEditorText] = useState<string>('');
  const [steeringQueue, setSteeringQueue] = useState<string[]>([]);
  const [followUpQueue, setFollowUpQueue] = useState<string[]>([]);

  // 原生 Extension UI 宿主状态
  const [dialogQueue, setDialogQueue] = useState<PiExtensionUiRequest[]>([]);
  const [toasts, setToasts] = useState<NotifyToast[]>([]);
  const [extensionStatuses, setExtensionStatuses] = useState<Record<string, string>>({});
  const [widgets, setWidgets] = useState<Record<string, ExtensionWidget>>({});

  /** 弹出一条自动消失的轻量通知 */
  const pushToast = useCallback(
    (message: string, notifyType: 'info' | 'warning' | 'error' = 'info') => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, message, notifyType }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  /** 扫描磁盘原生 .jsonl 会话列表 */
  const refreshNativeSessions = useCallback(
    async (cwdOverride?: string, includeAllOverride?: boolean) => {
      if (!api) return;
      const includeAll = includeAllOverride ?? showAllWorkspaces;
      const filterCwd = includeAll ? undefined : cwdOverride ?? runtime.cwd;
      try {
        const list = await api.listNativeSessions(filterCwd);
        setSessions(list);
      } catch {
        // 忽略偶发磁盘读冲突
      }
    },
    [api, showAllWorkspaces, runtime.cwd]
  );

  /** 向 Pi 拉取全套最新会话状态、消息、模型、命令、统计与分支树 */
  const syncFullSessionFromPi = useCallback(
    async (cwdForScan?: string) => {
      if (!api) return;
      try {
        const [st, msgRes, modelRes, thinkRes, cmdRes, statsRes, forkRes, treeRes] =
          await Promise.all([
            api.sendCommand<PiSessionState>({ type: 'get_state' }),
            api.sendCommand<{ messages: PiAgentMessage[] }>({ type: 'get_messages' }),
            api.sendCommand<{ models: PiModel[] }>({ type: 'get_available_models' }),
            api.sendCommand<{ levels: PiThinkingLevel[] }>({
              type: 'get_available_thinking_levels',
            }),
            api.sendCommand<{ commands: PiSlashCommand[] }>({ type: 'get_commands' }),
            api.sendCommand<PiSessionStats>({ type: 'get_session_stats' }),
            api.sendCommand<{ messages: PiForkMessageItem[] }>({ type: 'get_fork_messages' }),
            api.sendCommand<{ tree: PiTreeNode[]; leafId: string | null }>({ type: 'get_tree' }),
          ]);

        setSessionState(st);
        setMessages(msgRes?.messages || []);
        setModels(modelRes?.models || []);
        setThinkingLevels(thinkRes?.levels || ['off']);
        setCommands(cmdRes?.commands || []);
        setSessionStats(statsRes || null);
        setForkableMessages(forkRes?.messages || []);
        setTreeData(treeRes || { tree: [], leafId: null });
        await refreshNativeSessions(cwdForScan);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '同步 Pi 状态失败', 'error');
      }
    },
    [api, pushToast, refreshNativeSessions]
  );

  // ========== 2. 启动桥接并订阅 Pi 实时流式事件 ==========
  useEffect(() => {
    if (!api) return;

    let unsubEvent: (() => void) | undefined;
    let unsubRuntime: (() => void) | undefined;

    unsubRuntime = api.onRuntimeChange((info) => {
      setRuntime(info);
    });

    unsubEvent = api.onEvent((event) => {
      const type = String(event.type || '');

      // ---------- A. 扩展 UI 子协议（9 种官方 method 全部承接） ----------
      if (type === 'extension_ui_request') {
        const req = event as unknown as PiExtensionUiRequest;
        if (
          req.method === 'select' ||
          req.method === 'confirm' ||
          req.method === 'input' ||
          req.method === 'editor'
        ) {
          setDialogQueue((prev) => [...prev, req]);
        } else if (req.method === 'notify' && req.message) {
          pushToast(req.message, req.notifyType || 'info');
        } else if (req.method === 'setStatus' && req.statusKey) {
          setExtensionStatuses((prev) => {
            const next = { ...prev };
            if (!req.statusText) {
              delete next[req.statusKey!];
            } else {
              next[req.statusKey!] = req.statusText;
            }
            return next;
          });
        } else if (req.method === 'setWidget' && req.widgetKey) {
          setWidgets((prev) => {
            const next = { ...prev };
            if (!req.widgetLines || req.widgetLines.length === 0) {
              delete next[req.widgetKey!];
            } else {
              next[req.widgetKey!] = {
                key: req.widgetKey!,
                lines: req.widgetLines,
                placement: req.widgetPlacement || 'aboveEditor',
              };
            }
            return next;
          });
        } else if (req.method === 'set_editor_text' && typeof req.text === 'string') {
          setEditorText(req.text);
        }
        return;
      }

      // ---------- B. 运行生命周期与排队状态 ----------
      if (type === 'agent_start') {
        setSessionState((prev) => (prev ? { ...prev, isStreaming: true } : prev));
        return;
      }

      if (type === 'agent_settled') {
        setStreamingMessage(null);
        streamingBlocksRef.current = [];
        toolArgBuffersRef.current = {};
        setSessionState((prev) => (prev ? { ...prev, isStreaming: false } : prev));
        // 回合彻底稳定后，同步一次权威消息、统计、分支树与磁盘会话
        void syncFullSessionFromPi();
        return;
      }

      if (type === 'queue_update') {
        setSteeringQueue(Array.isArray(event.steering) ? (event.steering as string[]) : []);
        setFollowUpQueue(Array.isArray(event.followUp) ? (event.followUp as string[]) : []);
        return;
      }

      if (type === 'thinking_level_changed' && typeof event.level === 'string') {
        setSessionState((prev) =>
          prev ? { ...prev, thinkingLevel: event.level as PiThinkingLevel } : prev
        );
        return;
      }

      if (type === 'session_info_changed') {
        const nextName = typeof event.name === 'string' ? event.name : undefined;
        setSessionState((prev) => (prev ? { ...prev, sessionName: nextName } : prev));
        void refreshNativeSessions();
        return;
      }

      if (type === 'compaction_start') {
        setSessionState((prev) => (prev ? { ...prev, isCompacting: true } : prev));
        pushToast('正在执行上下文压缩...', 'info');
        return;
      }

      if (type === 'compaction_end') {
        setSessionState((prev) => (prev ? { ...prev, isCompacting: false } : prev));
        pushToast('上下文压缩已完成', 'info');
        void syncFullSessionFromPi();
        return;
      }

      if (type === 'auto_retry_start') {
        pushToast(
          `模型临时波动，正在自动重试 (${String(event.attempt)}/${String(event.maxAttempts)})...`,
          'warning'
        );
        return;
      }

      if (type === 'extension_error') {
        pushToast(`扩展报错：${String(event.error || '')}`, 'error');
        return;
      }

      // ---------- C. 流式消息增量重构（严格按 docs/json.md 规范） ----------
      if (type === 'message_start') {
        const msg = event.message as PiAgentMessage | undefined;
        if (msg?.role === 'assistant') {
          streamingBlocksRef.current = [];
          toolArgBuffersRef.current = {};
          setStreamingMessage(createEmptyStreamingAssistant(msg));
        }
        return;
      }

      if (type === 'message_update') {
        const ame = event.assistantMessageEvent as Record<string, unknown> | undefined;
        if (!ame) return;
        const idx = typeof ame.contentIndex === 'number' ? ame.contentIndex : 0;
        const blocks = [...streamingBlocksRef.current];

        if (ame.type === 'text_start') {
          blocks[idx] = { type: 'text', text: '' };
        } else if (ame.type === 'text_delta') {
          const cur = (blocks[idx] as PiTextContent | undefined) || { type: 'text', text: '' };
          blocks[idx] = { type: 'text', text: cur.text + String(ame.delta || '') };
        } else if (ame.type === 'text_end') {
          blocks[idx] = { type: 'text', text: String(ame.content || '') };
        } else if (ame.type === 'thinking_start') {
          blocks[idx] = { type: 'thinking', thinking: '' };
        } else if (ame.type === 'thinking_delta') {
          const cur = (blocks[idx] as PiThinkingContent | undefined) || {
            type: 'thinking',
            thinking: '',
          };
          blocks[idx] = { type: 'thinking', thinking: cur.thinking + String(ame.delta || '') };
        } else if (ame.type === 'thinking_end') {
          blocks[idx] = { type: 'thinking', thinking: String(ame.content || '') };
        } else if (ame.type === 'toolcall_start') {
          toolArgBuffersRef.current[idx] = '';
          blocks[idx] = {
            type: 'toolCall',
            id: String(ame.id || `tc-${idx}`),
            name: String(ame.toolName || 'tool'),
            arguments: {},
          };
        } else if (ame.type === 'toolcall_delta') {
          toolArgBuffersRef.current[idx] =
            (toolArgBuffersRef.current[idx] || '') + String(ame.delta || '');
        } else if (ame.type === 'toolcall_end' && ame.toolCall) {
          blocks[idx] = ame.toolCall as PiToolCallContent;
        }

        streamingBlocksRef.current = blocks;
        setStreamingMessage((prev) => ({
          ...(prev || createEmptyStreamingAssistant()),
          content: blocks.filter(Boolean),
        }));
        return;
      }

      if (type === 'message_end') {
        const finalMsg = event.message as PiAgentMessage | undefined;
        if (!finalMsg) return;
        if (finalMsg.role === 'assistant') {
          setStreamingMessage(null);
          streamingBlocksRef.current = [];
        }
        setMessages((prev) => [...prev, finalMsg]);
        return;
      }

      // ---------- D. 工具实时执行生命周期 ----------
      if (type === 'tool_execution_start') {
        const id = String(event.toolCallId || '');
        if (!id) return;
        setLiveTools((prev) => ({
          ...prev,
          [id]: {
            toolCallId: id,
            toolName: String(event.toolName || 'tool'),
            args: (event.args as Record<string, unknown>) || {},
            status: 'running',
            outputText: '',
          },
        }));
        return;
      }

      if (type === 'tool_execution_update') {
        const id = String(event.toolCallId || '');
        const partial = event.partialResult as { content?: Array<{ type: string; text?: string }> };
        const text = Array.isArray(partial?.content)
          ? partial.content.map((c) => c.text || '').join('\n')
          : '';
        setLiveTools((prev) => {
          const cur = prev[id];
          if (!cur) return prev;
          return { ...prev, [id]: { ...cur, outputText: text } };
        });
        return;
      }

      if (type === 'tool_execution_end') {
        const id = String(event.toolCallId || '');
        const res = event.result as { content?: Array<{ type: string; text?: string }> } | undefined;
        const text = Array.isArray(res?.content)
          ? res.content.map((c) => c.text || '').join('\n')
          : '';
        setLiveTools((prev) => ({
          ...prev,
          [id]: {
            toolCallId: id,
            toolName: String(event.toolName || prev[id]?.toolName || 'tool'),
            args: prev[id]?.args || {},
            status: event.isError ? 'error' : 'done',
            outputText: text,
            durationMs: typeof event.durationMs === 'number' ? event.durationMs : undefined,
          },
        }));
      }
    });

    // 首次启动拉起默认工作区下的 Pi RPC 进程
    api
      .startBridge()
      .then((info) => {
        setRuntime(info);
        return syncFullSessionFromPi(info.cwd);
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : '启动 Pi RPC 失败', 'error');
      });

    return () => {
      unsubEvent?.();
      unsubRuntime?.();
    };
    // 仅在应用启动时初始化一次连接与监听
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ========== 3. 用户交互动作处理（全部透传原生 RPC） ==========

  const handlePickWorkspace = async () => {
    if (!api) return;
    const chosen = await api.pickWorkspaceFolder();
    if (!chosen) return;
    setMessages([]);
    setStreamingMessage(null);
    setLiveTools({});
    const info = await api.startBridge(chosen);
    setRuntime(info);
    await syncFullSessionFromPi(info.cwd);
    pushToast(`已切换工作区至 ${chosen}`);
  };

  const handleNewSession = async () => {
    if (!api) return;
    try {
      const res = await api.sendCommand<{ cancelled?: boolean }>({ type: 'new_session' });
      if (res?.cancelled) {
        pushToast('新建会话被扩展取消', 'warning');
        return;
      }
      setLiveTools({});
      setStreamingMessage(null);
      await syncFullSessionFromPi();
      pushToast('已创建全新原生会话');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '新建会话失败', 'error');
    }
  };

  const handleSelectSession = async (session: NativeSessionSummary) => {
    if (!api) return;
    try {
      setLiveTools({});
      setStreamingMessage(null);
      // 若选中的会话属于另一个项目目录，自动把 Pi 工作区一起切过去重启加载，保证 cwd 一致
      if (session.cwd && session.cwd.toLowerCase() !== runtime.cwd.toLowerCase()) {
        const info = await api.startBridge(session.cwd, session.filePath);
        setRuntime(info);
      } else {
        await api.sendCommand({ type: 'switch_session', sessionPath: session.filePath });
      }
      await syncFullSessionFromPi(session.cwd || runtime.cwd);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换会话失败', 'error');
    }
  };

  const handleCloneSession = async () => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'clone' });
      await syncFullSessionFromPi();
      pushToast('已克隆当前活跃分支为新会话');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '克隆会话失败', 'error');
    }
  };

  const handleRenameSession = async (name: string) => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'set_session_name', name });
      setSessionState((prev) => (prev ? { ...prev, sessionName: name } : prev));
      await refreshNativeSessions();
      pushToast(`会话已重命名为「${name}」`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  const handleForkEntry = async (entryId: string) => {
    if (!api) return;
    try {
      const res = await api.sendCommand<{ text?: string; cancelled?: boolean }>({
        type: 'fork',
        entryId,
      });
      if (res?.cancelled) {
        pushToast('分叉操作被扩展取消', 'warning');
        return;
      }
      if (res?.text) {
        setEditorText(res.text);
      }
      setLiveTools({});
      await syncFullSessionFromPi();
      pushToast('已从该节点创建原生分叉，原提问已填入输入框方便你修改重发');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '分叉失败', 'error');
    }
  };

  const handleSendPrompt = async (message: string, images: PiImageContent[]) => {
    if (!api) return;
    try {
      const payload: Record<string, unknown> = { type: 'prompt', message };
      if (images.length > 0) payload.images = images;
      await api.sendCommand(payload);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送指令失败', 'error');
    }
  };

  const handleSendSteer = async (message: string, images: PiImageContent[]) => {
    if (!api) return;
    try {
      const payload: Record<string, unknown> = { type: 'steer', message };
      if (images.length > 0) payload.images = images;
      await api.sendCommand(payload);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送 Steer 纠偏失败', 'error');
    }
  };

  const handleSendFollowUp = async (message: string, images: PiImageContent[]) => {
    if (!api) return;
    try {
      const payload: Record<string, unknown> = { type: 'follow_up', message };
      if (images.length > 0) payload.images = images;
      await api.sendCommand(payload);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '发送 FollowUp 排队失败', 'error');
    }
  };

  // 按官方文档推荐的优雅停止顺序：先 clear_queue 取回排队内容填回输入框，再发 abort
  const handleAbort = async () => {
    if (!api) return;
    try {
      const queued = await api.sendCommand<{ steering?: string[]; followUp?: string[] }>({
        type: 'clear_queue',
      });
      const restored = [...(queued?.steering || []), ...(queued?.followUp || [])].join('\n');
      if (restored) {
        setEditorText((prev) => (prev ? `${prev}\n${restored}` : restored));
      }
      await api.sendCommand({ type: 'abort' });
      pushToast('已停止当前执行', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '中止失败', 'error');
    }
  };

  const handleClearQueue = async () => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'clear_queue' });
      setSteeringQueue([]);
      setFollowUpQueue([]);
    } catch {
      // 忽略
    }
  };

  const handleSelectModel = async (provider: string, modelId: string) => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'set_model', provider, modelId });
      await syncFullSessionFromPi();
      pushToast(`已切换模型：${provider}/${modelId}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换模型失败', 'error');
    }
  };

  const handleSelectThinking = async (level: PiThinkingLevel) => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'set_thinking_level', level });
      setSessionState((prev) => (prev ? { ...prev, thinkingLevel: level } : prev));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '设置思考强度失败', 'error');
    }
  };

  const handleCompact = async () => {
    if (!api) return;
    try {
      await api.sendCommand({ type: 'compact' });
      await syncFullSessionFromPi();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '手动压缩失败', 'error');
    }
  };

  const handleExportHtml = async () => {
    if (!api) return;
    try {
      const res = await api.sendCommand<{ path?: string }>({ type: 'export_html' });
      pushToast(`会话已导出为 HTML：${res?.path || '完成'}`);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导出 HTML 失败', 'error');
    }
  };

  const handleRespondDialog = async (payload: {
    id: string;
    value?: string;
    confirmed?: boolean;
    cancelled?: boolean;
  }) => {
    setDialogQueue((prev) => prev.filter((d) => d.id !== payload.id));
    if (api) {
      await api.sendExtensionUiResponse(payload);
    }
  };

  const handleReconnect = async () => {
    if (!api) return;
    const info = await api.startBridge(runtime.cwd);
    setRuntime(info);
    await syncFullSessionFromPi(info.cwd);
    pushToast('已重新连接 Pi 并刷新模型配置');
  };

  const allWidgets = Object.values(widgets);
  const aboveWidgets = allWidgets.filter((w) => w.placement === 'aboveEditor');
  const belowWidgets = allWidgets.filter((w) => w.placement === 'belowEditor');

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-white text-[#1F2328]">
      {/* 1. 左侧原生工作区与磁盘 .jsonl 会话栏 */}
      <SessionSidebar
        runtime={runtime}
        sessions={sessions}
        activeSessionId={sessionState?.sessionId}
        activeSessionName={sessionState?.sessionName}
        showAllWorkspaces={showAllWorkspaces}
        onToggleShowAll={(all) => {
          setShowAllWorkspaces(all);
          void refreshNativeSessions(runtime.cwd, all);
        }}
        onPickWorkspace={handlePickWorkspace}
        onNewSession={handleNewSession}
        onSelectSession={handleSelectSession}
        onRefreshSessions={() => void refreshNativeSessions()}
        onCloneSession={handleCloneSession}
        onRenameSession={handleRenameSession}
        onOpenAuthTerminal={() => void api?.openAuthTerminal()}
      />

      {/* 2. 中间主对话区 + 底部输入区 + 底部原生状态栏 */}
      <div className="flex-1 min-w-0 h-full flex flex-col">
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
            <MessageList
              runtime={runtime}
              messages={messages}
              streamingMessage={streamingMessage}
              liveTools={liveTools}
              models={models}
              forkableMessages={forkableMessages}
              isBrowserPreview={isBrowserPreview}
              onForkEntry={handleForkEntry}
              onOpenAuthTerminal={() => void api?.openAuthTerminal()}
              onRefreshModels={handleReconnect}
            />

            <Composer
              value={editorText}
              onChange={setEditorText}
              isStreaming={Boolean(sessionState?.isStreaming)}
              connected={runtime.connected}
              commands={commands}
              steeringQueue={steeringQueue}
              followUpQueue={followUpQueue}
              aboveWidgets={aboveWidgets}
              belowWidgets={belowWidgets}
              onSendPrompt={handleSendPrompt}
              onSendSteer={handleSendSteer}
              onSendFollowUp={handleSendFollowUp}
              onAbort={handleAbort}
              onClearQueue={handleClearQueue}
            />
          </main>

          {/* 3. 右侧可按需展开的原生树状会话分支视图 */}
          <TreeDrawer
            isOpen={isTreeOpen}
            tree={treeData.tree}
            leafId={treeData.leafId}
            onClose={() => setIsTreeOpen(false)}
            onRefresh={() => void syncFullSessionFromPi()}
            onForkEntry={handleForkEntry}
          />
        </div>

        {/* 4. 底部极简原生状态栏 */}
        <StatusFooter
          runtime={runtime}
          state={sessionState}
          stats={sessionStats}
          models={models}
          thinkingLevels={thinkingLevels}
          extensionStatuses={extensionStatuses}
          isTreeOpen={isTreeOpen}
          onSelectModel={handleSelectModel}
          onSelectThinking={handleSelectThinking}
          onCompact={handleCompact}
          onExportHtml={handleExportHtml}
          onToggleTree={() => {
            const next = !isTreeOpen;
            setIsTreeOpen(next);
            if (next) void syncFullSessionFromPi();
          }}
          onReconnect={handleReconnect}
        />
      </div>

      {/* 5. 全局原生 Extension UI 弹窗与通知宿主 */}
      <ExtensionUiHost
        activeDialog={dialogQueue[0] || null}
        onRespond={handleRespondDialog}
        toasts={toasts}
        onDismissToast={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

export default App;
