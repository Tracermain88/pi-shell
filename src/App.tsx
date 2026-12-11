/**
 * ============================================================
 * 【模块说明】Pi Shell 桌面客户端主界面总控（src/App.tsx）
 * 【核心职责】
 *   1. 原生桥接与同步：连接 Electron 主进程的 PiRpcBridge（`pi --mode rpc`），
 *      同步拉取 get_state、get_messages、get_available_models、get_commands、
 *      get_session_stats、get_tree 与磁盘原生 .jsonl 会话列表。
 *   2. 严格按官方 docs/json.md 协议处理所有实时流式事件：
 *      - message_start / message_update（delta 增量重构）/ message_end（权威落盘）
 *      - tool_execution_start / tool_execution_update / tool_execution_end
 *      - queue_update / session_info_changed / thinking_level_changed / agent_settled
 *   3. 完整承接 docs/rpc-extension-ui.md 的 9 类扩展 UI 请求（阻塞弹窗 + 通知 + 状态胶囊 + 编辑器挂件）。
 *   4. 现代极简桌面总装：统一编排可折叠左侧会话栏（SessionSidebar）、极简顶栏（TopHeader）、
 *      流式消息画布（MessageList）、多维附件输入框（Composer）、32px 状态底栏（StatusFooter）、
 *      右侧原生分支树抽屉（TreeDrawer）以及品牌小卡片设置中心（SettingsModal）。
 * ============================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SessionSidebar } from './components/SessionSidebar';
import { TopHeader } from './components/TopHeader';
import { MessageList } from './components/MessageList';
import { Composer } from './components/Composer';
import { StatusFooter } from './components/StatusFooter';
import { TreeDrawer } from './components/TreeDrawer';
import { SettingsModal } from './components/SettingsModal';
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
  PiUpdateStatus,
} from './types/pi';

/** 在流式吐字过程中按 contentIndex 暂存各内容块 */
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
  const [updateStatus, setUpdateStatus] = useState<PiUpdateStatus | null>(null);

  // 界面工作台面板与设置弹窗状态
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [isTreeOpen, setIsTreeOpen] = useState<boolean>(false);
  const [settingsModal, setSettingsModal] = useState<{
    isOpen: boolean;
    tab: 'providers' | 'updater' | 'about';
  }>({
    isOpen: false,
    tab: 'providers',
  });

  // 磁盘原生会话列表 & 树状分支数据
  const [sessions, setSessions] = useState<NativeSessionSummary[]>([]);
  const [showAllWorkspaces, setShowAllWorkspaces] = useState<boolean>(false);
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

  /** 打开设置中心并精准定位到指定标签页 */
  const handleOpenSettings = useCallback(
    (tab: 'providers' | 'updater' | 'about' = 'providers') => {
      setSettingsModal({ isOpen: true, tab });
    },
    []
  );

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

  /** 后台静默检查一次 Pi 最新版本状态 */
  const refreshUpdateStatus = useCallback(async () => {
    if (!api?.checkPiUpdate) return;
    try {
      const res = await api.checkPiUpdate();
      setUpdateStatus(res);
    } catch {
      // 离线环境下静默忽略
    }
  }, [api]);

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

  // 支持桌面端常用快捷键 Ctrl+, 快速呼出设置中心
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        handleOpenSettings('providers');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleOpenSettings]);

  // ========== 2. 启动桥接并订阅 Pi 实时流式事件 ==========
  useEffect(() => {
    if (!api) return;

    const unsubRuntime = api.onRuntimeChange((info) => {
      setRuntime(info);
    });

    const unsubEvent = api.onEvent((event) => {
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
        } else if (req.method === 'setTitle' && typeof req.title === 'string') {
          document.title = req.title ? `${req.title} — Pi Shell` : 'Pi Shell';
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
        const partial = event.partialResult as {
          content?: Array<{ type: string; text?: string }>;
        };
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
        const res = event.result as
          | { content?: Array<{ type: string; text?: string }> }
          | undefined;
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

    // 首次启动拉起默认工作区下的 Pi RPC 进程，并在后台静默检测一次更新状态
    api
      .startBridge()
      .then((info) => {
        setRuntime(info);
        void refreshUpdateStatus();
        return syncFullSessionFromPi(info.cwd);
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : '启动 Pi RPC 失败', 'error');
      });

    return () => {
      unsubEvent();
      unsubRuntime();
    };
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
      pushToast('已从该节点创建原生分叉，原提问已填入输入框方便修改重发');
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

  /** 热重连 Pi 进程（用于刚在设置中心保存完 API Key / OAuth 登录 / 升级 Pi 内核后无感刷新模型清单） */
  const handleReconnectAndRefreshProviders = useCallback(async () => {
    if (!api) return;
    try {
      // 若当前正在流式输出中，仅同步最新模型与状态而不重启子进程，保护进行中的任务不中断
      if (sessionState?.isStreaming) {
        await syncFullSessionFromPi(runtime.cwd);
        void refreshUpdateStatus();
        return;
      }
      const info = await api.startBridge(runtime.cwd, sessionState?.sessionFile);
      setRuntime(info);
      await syncFullSessionFromPi(info.cwd);
      void refreshUpdateStatus();
      pushToast('已同步最新模型凭证与内核状态');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '重连刷新失败', 'error');
    }
  }, [
    api,
    runtime.cwd,
    sessionState?.isStreaming,
    sessionState?.sessionFile,
    syncFullSessionFromPi,
    refreshUpdateStatus,
    pushToast,
  ]);

  /** 计算顶栏展示的当前会话标题 */
  const activeSessionTitle = useMemo(() => {
    if (sessionState?.sessionName?.trim()) {
      return sessionState.sessionName.trim();
    }
    const hit = sessions.find((s) => s.sessionId === sessionState?.sessionId);
    if (hit?.title) return hit.title;

    const firstUser = messages.find((m) => m.role === 'user');
    if (firstUser) {
      const raw =
        typeof firstUser.content === 'string'
          ? firstUser.content
          : Array.isArray(firstUser.content)
            ? firstUser.content
                .map((b) => (b.type === 'text' ? b.text : ''))
                .join(' ')
            : '';
      const clean = raw
        .replace(/^Attached files in workspace \(read as needed\):[\s\S]*?\n\n/, '')
        .trim();
      if (clean) return clean.slice(0, 38);
    }
    return '新对话';
  }, [sessionState?.sessionName, sessionState?.sessionId, sessions, messages]);

  const allWidgets = Object.values(widgets);
  const aboveWidgets = allWidgets.filter((w) => w.placement === 'aboveEditor');
  const belowWidgets = allWidgets.filter((w) => w.placement === 'belowEditor');

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-white text-[#18181B]">
      {/* 1. 左侧可折叠原生工作区与磁盘 .jsonl 会话导航栏 */}
      <SessionSidebar
        runtime={runtime}
        sessions={sessions}
        activeSessionId={sessionState?.sessionId}
        activeSessionName={sessionState?.sessionName}
        modelCount={models.length}
        collapsed={isSidebarCollapsed}
        showAllWorkspaces={showAllWorkspaces}
        onToggleShowAll={(all) => {
          setShowAllWorkspaces(all);
          void refreshNativeSessions(runtime.cwd, all);
        }}
        onPickWorkspace={() => void handlePickWorkspace()}
        onNewSession={() => void handleNewSession()}
        onSelectSession={(s) => void handleSelectSession(s)}
        onRefreshSessions={() => void refreshNativeSessions()}
        onCloneSession={() => void handleCloneSession()}
        onRenameSession={(name) => void handleRenameSession(name)}
        onOpenSettings={handleOpenSettings}
      />

      {/* 2. 右侧主工作台：极简顶栏 + 对话画布/分支树 + 32px 状态底栏 */}
      <div className="flex-1 min-w-0 h-full flex flex-col bg-white">
        {/* 2.1 极简桌面顶栏 */}
        <TopHeader
          runtime={runtime}
          sessionTitle={activeSessionTitle}
          isSidebarCollapsed={isSidebarCollapsed}
          isTreeOpen={isTreeOpen}
          hasModels={models.length > 0}
          updateStatus={updateStatus}
          onToggleSidebar={() => setIsSidebarCollapsed((v) => !v)}
          onPickWorkspace={() => void handlePickWorkspace()}
          onToggleTree={() => {
            const next = !isTreeOpen;
            setIsTreeOpen(next);
            if (next) void syncFullSessionFromPi();
          }}
          onOpenSettings={handleOpenSettings}
        />

        {/* 2.2 中间核心对话区 + 右侧可展开原生分支树 */}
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
              onForkEntry={(entryId) => void handleForkEntry(entryId)}
              onOpenSettings={handleOpenSettings}
              onRefreshModels={() => void handleReconnectAndRefreshProviders()}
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
              onSendPrompt={(msg, imgs) => void handleSendPrompt(msg, imgs)}
              onSendSteer={(msg, imgs) => void handleSendSteer(msg, imgs)}
              onSendFollowUp={(msg, imgs) => void handleSendFollowUp(msg, imgs)}
              onAbort={() => void handleAbort()}
              onClearQueue={() => void handleClearQueue()}
            />
          </main>

          {/* 右侧按需展开的原生树状会话分支抽屉 */}
          <TreeDrawer
            isOpen={isTreeOpen}
            tree={treeData.tree}
            leafId={treeData.leafId}
            onClose={() => setIsTreeOpen(false)}
            onRefresh={() => void syncFullSessionFromPi()}
            onForkEntry={(entryId) => void handleForkEntry(entryId)}
          />
        </div>

        {/* 2.3 底部 32px 极简原生状态栏 */}
        <StatusFooter
          runtime={runtime}
          state={sessionState}
          stats={sessionStats}
          models={models}
          thinkingLevels={thinkingLevels}
          extensionStatuses={extensionStatuses}
          onSelectModel={(p, m) => void handleSelectModel(p, m)}
          onSelectThinking={(lv) => void handleSelectThinking(lv)}
          onCompact={() => void handleCompact()}
          onExportHtml={() => void handleExportHtml()}
          onReconnect={() => void handleReconnectAndRefreshProviders()}
          onOpenModelSettings={() => handleOpenSettings('providers')}
        />
      </div>

      {/* 3. 高审美可视化设置中心（模型与账号小卡片 / Pi 内核一键更新 / 原生存储架构） */}
      <SettingsModal
        isOpen={settingsModal.isOpen}
        initialTab={settingsModal.tab}
        onClose={() => setSettingsModal((prev) => ({ ...prev, isOpen: false }))}
        runtime={runtime}
        onProvidersChanged={() => void handleReconnectAndRefreshProviders()}
      />

      {/* 4. 全局原生 Extension UI 弹窗与轻量通知宿主 */}
      <ExtensionUiHost
        activeDialog={dialogQueue[0] || null}
        onRespond={(payload) => void handleRespondDialog(payload)}
        toasts={toasts}
        onDismissToast={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

export default App;
