import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentId,
  AgentInfo,
  AppSettings,
  ChatAttachment,
  ChatMessage,
  ChatThread,
  DockMode,
  PhotoCraftState,
  StreamEvent,
} from './types';
import { DocHeader } from './components/DocHeader';
import { AgentsModal } from './components/AgentsModal';
import { ChatView } from './components/ChatView';
import { ComposerBar } from './components/ComposerBar';

const DEFAULT_PC_STATE: PhotoCraftState = {
  connected: false,
  documents: [],
  activeIndex: null,
  activeDoc: null,
};

const DEFAULT_AGENTS: Record<AgentId, AgentInfo> = {
  codex: {
    id: 'codex',
    name: 'Codex',
    recommended: true,
    installed: false,
    cliPath: null,
    version: null,
    signedIn: false,
    accountLabel: 'ChatGPT 账号',
    enabled: true,
    usage: null,
    models: [],
    currentModelId: null,
    reasoningConfigId: null,
    reasoningOptions: [],
    currentReasoning: null,
    userMcps: [],
    allowedExtraMcps: [],
  },
  antigravity: {
    id: 'antigravity',
    name: 'Google Antigravity',
    installed: false,
    cliPath: null,
    version: null,
    signedIn: false,
    accountLabel: 'Google 账号',
    enabled: true,
    usage: null,
    models: [],
    currentModelId: null,
    reasoningConfigId: null,
    reasoningOptions: [],
    currentReasoning: null,
    userMcps: [],
    allowedExtraMcps: [],
  },
};

const DEFAULT_SETTINGS: AppSettings = {
  enabledAgents: { codex: true, antigravity: true },
  selectedAgent: 'codex',
  selectedModelByAgent: {},
  selectedReasoningByAgent: {},
  allowedExtraMcps: { codex: [], antigravity: [] },
  dockMode: 'right',
};

function resolveDocKey(
  pcState: PhotoCraftState,
  threads: Record<string, ChatThread>
): { docKey: string; docTitle: string; docPath: string | null } {
  const doc = pcState.activeDoc;
  if (!doc) {
    return { docKey: 'global', docTitle: 'PhotoCraft 对话', docPath: null };
  }
  const trimmedPath = doc.path?.trim() || null;
  if (trimmedPath) {
    if (threads[trimmedPath]) {
      return { docKey: trimmedPath, docTitle: doc.name, docPath: trimmedPath };
    }
    const lower = trimmedPath.toLowerCase();
    const matchedKey = Object.keys(threads).find((k) => k.toLowerCase() === lower);
    if (matchedKey) {
      return { docKey: matchedKey, docTitle: doc.name, docPath: trimmedPath };
    }
    return { docKey: trimmedPath, docTitle: doc.name, docPath: trimmedPath };
  }
  const untitledKey = `untitled:${doc.name}`;
  if (threads[doc.name] && !threads[untitledKey]) {
    return { docKey: doc.name, docTitle: doc.name, docPath: null };
  }
  return { docKey: untitledKey, docTitle: doc.name, docPath: null };
}

interface ToastState {
  kind: 'info' | 'success' | 'error';
  text: string;
}

export const App: React.FC = () => {
  const [pcState, setPcState] = useState<PhotoCraftState>(DEFAULT_PC_STATE);
  const [agents, setAgents] = useState<Record<AgentId, AgentInfo>>(DEFAULT_AGENTS);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [threads, setThreads] = useState<Record<string, ChatThread>>({});
  const [agentsModalOpen, setAgentsModalOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const pendingMetaRef = useRef<Record<string, { agentId: AgentId; model?: string }>>({});

  const showToast = useCallback((text: string, kind: ToastState['kind'] = 'info') => {
    setToast({ text, kind });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const applyStreamEvent = useCallback((ev: StreamEvent) => {
    setThreads((prev) => {
      const existingThread = prev[ev.docKey] ?? {
        docKey: ev.docKey,
        title: ev.docKey,
        docPath: null,
        updatedAt: Date.now(),
        messages: [],
      };

      const msgs = [...existingThread.messages];
      let idx = msgs.findIndex((m) => m.id === ev.messageId);
      const pendingMeta = pendingMetaRef.current[ev.docKey];

      if (idx === -1) {
        const newAssistantMsg: ChatMessage = {
          id: ev.messageId,
          role: 'assistant',
          text: '',
          thinking: '',
          toolCalls: [],
          agentId: pendingMeta?.agentId,
          model: pendingMeta?.model,
          timestamp: Date.now(),
          streaming: ev.type !== 'done' && ev.type !== 'error',
        };
        msgs.push(newAssistantMsg);
        idx = msgs.length - 1;
      }

      const target = { ...msgs[idx] };

      switch (ev.type) {
        case 'text_delta': {
          target.text = (target.text || '') + (ev.text || '');
          target.streaming = true;
          break;
        }
        case 'thought_delta': {
          target.thinking = (target.thinking || '') + (ev.text || '');
          target.streaming = true;
          break;
        }
        case 'tool_call': {
          if (ev.toolCall) {
            const list = [...(target.toolCalls || [])];
            const existingTcIdx = list.findIndex(
              (t) => t.toolCallId === ev.toolCall!.toolCallId
            );
            if (existingTcIdx >= 0) {
              list[existingTcIdx] = { ...list[existingTcIdx], ...ev.toolCall };
            } else {
              list.push(ev.toolCall);
            }
            target.toolCalls = list;
          }
          target.streaming = true;
          break;
        }
        case 'tool_call_update': {
          if (ev.toolCall) {
            const list = [...(target.toolCalls || [])];
            const existingTcIdx = list.findIndex(
              (t) => t.toolCallId === ev.toolCall!.toolCallId
            );
            if (existingTcIdx >= 0) {
              const prevTc = list[existingTcIdx];
              list[existingTcIdx] = {
                ...prevTc,
                title: ev.toolCall.title || prevTc.title,
                kind: ev.toolCall.kind ?? prevTc.kind,
                status: ev.toolCall.status || prevTc.status,
                rawInput:
                  ev.toolCall.rawInput !== undefined
                    ? ev.toolCall.rawInput
                    : prevTc.rawInput,
                rawOutput:
                  ev.toolCall.rawOutput !== undefined
                    ? ev.toolCall.rawOutput
                    : prevTc.rawOutput,
              };
            } else {
              list.push(ev.toolCall);
            }
            target.toolCalls = list;
          }
          target.streaming = true;
          break;
        }
        case 'done': {
          target.streaming = false;
          break;
        }
        case 'error': {
          target.streaming = false;
          target.error = ev.error || '智能体执行出错';
          break;
        }
      }

      msgs[idx] = target;

      return {
        ...prev,
        [ev.docKey]: {
          ...existingThread,
          updatedAt: Date.now(),
          messages: msgs,
        },
      };
    });

    if (ev.type === 'done' && window.pcCompanion) {
      void window.pcCompanion
        .refreshPhotoCraft()
        .then((nextState) => setPcState(nextState))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    const api = window.pcCompanion;
    if (!api) return;

    let mounted = true;

    void api
      .getInitialData()
      .then((data) => {
        if (!mounted) return;
        setPcState(data.pcState);
        setAgents(data.agents);
        setSettings(data.settings);
        setThreads(data.threads || {});
      })
      .catch((err) => {
        if (!mounted) return;
        showToast(err instanceof Error ? err.message : '初始化失败', 'error');
      });

    const unsubPc = api.onPhotoCraftState((next) => setPcState(next));
    const unsubAgents = api.onAgentsUpdated((next) => setAgents(next));
    const unsubStream = api.onStreamEvent((ev) => applyStreamEvent(ev));

    return () => {
      mounted = false;
      unsubPc();
      unsubAgents();
      unsubStream();
    };
  }, [applyStreamEvent, showToast]);

  const { docKey, docTitle, docPath } = useMemo(
    () => resolveDocKey(pcState, threads),
    [pcState, threads]
  );

  const activeThread = threads[docKey] ?? null;

  const isStreaming = useMemo(
    () => Boolean(activeThread?.messages.some((m) => m.streaming)),
    [activeThread]
  );

  const enabledAgentCount = useMemo(
    () =>
      (['codex', 'antigravity'] as AgentId[]).filter((id) => agents[id]?.enabled)
        .length,
    [agents]
  );

  const handleRefreshPhotoCraft = async () => {
    const api = window.pcCompanion;
    if (!api) return;
    const next = await api.refreshPhotoCraft();
    setPcState(next);
  };

  const handleSelectDoc = async (index: number) => {
    const api = window.pcCompanion;
    if (!api) return;
    const next = await api.selectPhotoCraftDoc(index);
    setPcState(next);
  };

  const handleUndo = async () => {
    const api = window.pcCompanion;
    if (!api) return;
    const next = await api.undoPhotoCraft();
    setPcState(next);
    showToast('已撤销上一步操作', 'success');
  };

  const handleExportDesktop = async () => {
    const api = window.pcCompanion;
    if (!api) return;
    const res = await api.exportToDesktop();
    if (res.ok) {
      showToast(res.path ? `已导出到桌面：${res.path}` : '已导出到桌面', 'success');
    } else {
      showToast(res.error || '导出失败', 'error');
    }
  };

  const handleRenderPreview = async () => {
    const api = window.pcCompanion;
    if (!api) return { ok: false, error: 'IPC 未就绪' };
    return api.renderPreview();
  };

  const handleChangeDockMode = async (mode: DockMode) => {
    const api = window.pcCompanion;
    setSettings((prev) => ({ ...prev, dockMode: mode }));
    if (!api) return;
    const actual = await api.setDockMode(mode);
    setSettings((prev) => ({ ...prev, dockMode: actual }));
  };

  const handleRefreshAgents = async (fresh = true) => {
    const api = window.pcCompanion;
    if (!api) return;
    const next = await api.refreshAgents({ fresh });
    setAgents(next);
  };

  const handleToggleAgent = async (agentId: AgentId, enabled: boolean) => {
    const api = window.pcCompanion;
    const nextEnabledMap: Record<AgentId, boolean> = {
      ...settings.enabledAgents,
      [agentId]: enabled,
    };

    let nextSelectedAgent = settings.selectedAgent;
    if (!enabled && settings.selectedAgent === agentId) {
      const fallback = (['codex', 'antigravity'] as AgentId[]).find(
        (id) => id !== agentId && nextEnabledMap[id]
      );
      if (fallback) nextSelectedAgent = fallback;
    } else if (enabled && !nextEnabledMap[settings.selectedAgent]) {
      nextSelectedAgent = agentId;
    }

    setAgents((prev) => ({
      ...prev,
      [agentId]: { ...prev[agentId], enabled },
    }));

    if (!api) {
      setSettings((prev) => ({
        ...prev,
        enabledAgents: nextEnabledMap,
        selectedAgent: nextSelectedAgent,
      }));
      return;
    }

    const updated = await api.updateSettings({
      enabledAgents: nextEnabledMap,
      selectedAgent: nextSelectedAgent,
    });
    setSettings(updated);
  };

  const handleProbeModels = async (agentId: AgentId) => {
    const api = window.pcCompanion;
    if (!api) return;
    try {
      const info = await api.probeAgentModels(agentId);
      setAgents((prev) => ({ ...prev, [agentId]: info }));
      showToast(`${info.name} 已更新 ${info.models.length} 个模型`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '拉取模型失败', 'error');
    }
  };

  const handleLoginAgent = async (agentId: AgentId) => {
    const api = window.pcCompanion;
    if (!api) return;
    const res = await api.loginAgent(agentId);
    if (res.ok) {
      showToast('已启动外部登录流程，完成后点击「刷新检查」', 'info');
    }
  };

  const handleToggleExtraMcp = async (agentId: AgentId, mcpName: string) => {
    const api = window.pcCompanion;
    const currentList = settings.allowedExtraMcps[agentId] || agents[agentId]?.allowedExtraMcps || [];
    const exists = currentList.includes(mcpName);
    const nextList = exists
      ? currentList.filter((name) => name !== mcpName)
      : [...currentList, mcpName];

    const nextMap: Record<AgentId, string[]> = {
      ...settings.allowedExtraMcps,
      [agentId]: nextList,
    };

    setAgents((prev) => ({
      ...prev,
      [agentId]: { ...prev[agentId], allowedExtraMcps: nextList },
    }));

    if (!api) {
      setSettings((prev) => ({ ...prev, allowedExtraMcps: nextMap }));
      return;
    }

    const updated = await api.updateSettings({ allowedExtraMcps: nextMap });
    setSettings(updated);
  };

  const handleSelectAgentModel = async (agentId: AgentId, modelId: string | null) => {
    const api = window.pcCompanion;
    const nextSelectedModelByAgent = {
      ...settings.selectedModelByAgent,
      ...(modelId ? { [agentId]: modelId } : {}),
    };

    if (!api) {
      setSettings((prev) => ({
        ...prev,
        selectedAgent: agentId,
        selectedModelByAgent: nextSelectedModelByAgent,
      }));
      return;
    }

    const updated = await api.updateSettings({
      selectedAgent: agentId,
      selectedModelByAgent: nextSelectedModelByAgent,
    });
    setSettings(updated);
  };

  const handleSelectReasoning = async (agentId: AgentId, reasoning: string | null) => {
    const api = window.pcCompanion;
    const nextReasoningMap = {
      ...settings.selectedReasoningByAgent,
      ...(reasoning ? { [agentId]: reasoning } : {}),
    };

    if (!api) {
      setSettings((prev) => ({
        ...prev,
        selectedReasoningByAgent: nextReasoningMap,
      }));
      return;
    }

    const updated = await api.updateSettings({
      selectedReasoningByAgent: nextReasoningMap,
    });
    setSettings(updated);
  };

  const handlePickImage = async (): Promise<ChatAttachment | null> => {
    const api = window.pcCompanion;
    if (!api) return null;
    return api.pickImageFile();
  };

  const handleStageAttachment = async (payload: {
    name: string;
    dataUrl?: string;
    filePath?: string;
  }): Promise<ChatAttachment> => {
    const api = window.pcCompanion;
    if (!api) {
      return {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: payload.name,
        absPath: payload.filePath || payload.name,
        relPath: payload.name,
        previewDataUrl: payload.dataUrl,
      };
    }
    return api.stageAttachment(payload);
  };

  const handleSend = async (text: string, attachments: ChatAttachment[]) => {
    const api = window.pcCompanion;

    const enabledList = (['codex', 'antigravity'] as AgentId[]).filter(
      (id) => agents[id]?.enabled
    );
    const chosenAgentId: AgentId | null = agents[settings.selectedAgent]?.enabled
      ? settings.selectedAgent
      : enabledList[0] ?? null;

    if (!chosenAgentId) {
      showToast('请先在「智能体」中启用至少一个智能体', 'error');
      setAgentsModalOpen(true);
      return;
    }

    const agent = agents[chosenAgentId];
    const modelId =
      settings.selectedModelByAgent[chosenAgentId] ??
      agent.currentModelId ??
      agent.models[0]?.id ??
      null;
    const reasoning =
      settings.selectedReasoningByAgent[chosenAgentId] ??
      agent.currentReasoning ??
      null;
    const modelDisplayName =
      agent.models.find((m) => m.id === modelId)?.name || modelId || undefined;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      text,
      attachments: attachments.length > 0 ? attachments : undefined,
      timestamp: Date.now(),
    };

    pendingMetaRef.current[docKey] = {
      agentId: chosenAgentId,
      model: modelDisplayName,
    };

    setThreads((prev) => {
      const curr = prev[docKey] ?? {
        docKey,
        title: docTitle,
        docPath,
        updatedAt: Date.now(),
        messages: [],
      };
      return {
        ...prev,
        [docKey]: {
          ...curr,
          title: docTitle,
          docPath,
          updatedAt: Date.now(),
          messages: [...curr.messages, userMsg],
        },
      };
    });

    if (!api) {
      showToast('Electron IPC 通道未连接', 'error');
      return;
    }

    try {
      const res = await api.sendMessage({
        docKey,
        docTitle,
        docPath,
        text,
        attachments,
        agentId: chosenAgentId,
        modelId,
        reasoning,
      });

      if (!res.ok) {
        const errMsg: ChatMessage = {
          id: res.messageId || `err-${Date.now()}`,
          role: 'assistant',
          text: '',
          agentId: chosenAgentId,
          model: modelDisplayName,
          timestamp: Date.now(),
          error: res.error || '发送请求失败',
          streaming: false,
        };
        setThreads((prev) => {
          const curr = prev[docKey];
          if (!curr) return prev;
          if (curr.messages.some((m) => m.id === errMsg.id)) return prev;
          return {
            ...prev,
            [docKey]: {
              ...curr,
              updatedAt: Date.now(),
              messages: [...curr.messages, errMsg],
            },
          };
        });
      } else if (res.messageId) {
        const assistantId = res.messageId;
        setThreads((prev) => {
          const curr = prev[docKey];
          if (!curr) return prev;
          if (curr.messages.some((m) => m.id === assistantId)) return prev;
          const placeholder: ChatMessage = {
            id: assistantId,
            role: 'assistant',
            text: '',
            thinking: '',
            toolCalls: [],
            agentId: chosenAgentId,
            model: modelDisplayName,
            timestamp: Date.now(),
            streaming: true,
          };
          return {
            ...prev,
            [docKey]: {
              ...curr,
              updatedAt: Date.now(),
              messages: [...curr.messages, placeholder],
            },
          };
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '发送消息异常';
      showToast(msg, 'error');
    }
  };

  const handleCancel = async () => {
    const api = window.pcCompanion;
    if (api) {
      await api.cancelGeneration(docKey);
    }
    setThreads((prev) => {
      const curr = prev[docKey];
      if (!curr) return prev;
      return {
        ...prev,
        [docKey]: {
          ...curr,
          messages: curr.messages.map((m) =>
            m.streaming ? { ...m, streaming: false } : m
          ),
        },
      };
    });
  };

  const handleClearThread = async () => {
    const api = window.pcCompanion;
    if (api) {
      await api.clearThread(docKey);
    }
    setThreads((prev) => {
      const next = { ...prev };
      delete next[docKey];
      return next;
    });
    showToast('已清空当前文档对话', 'info');
  };

  return (
    <div className="app-shell">
      <DocHeader
        pcState={pcState}
        dockMode={settings.dockMode}
        enabledAgentCount={enabledAgentCount}
        onRefreshPhotoCraft={handleRefreshPhotoCraft}
        onSelectDoc={handleSelectDoc}
        onUndo={handleUndo}
        onExportDesktop={handleExportDesktop}
        onRenderPreview={handleRenderPreview}
        onChangeDockMode={handleChangeDockMode}
        onOpenAgents={() => setAgentsModalOpen(true)}
      />

      <ChatView
        pcState={pcState}
        activeDocKey={docKey}
        activeThread={activeThread}
        threads={threads}
        onSelectDoc={handleSelectDoc}
        onQuickPrompt={(prompt) => void handleSend(prompt, [])}
      />

      <ComposerBar
        agents={agents}
        settings={settings}
        isStreaming={isStreaming}
        hasMessages={Boolean(activeThread && activeThread.messages.length > 0)}
        onSend={handleSend}
        onCancel={handleCancel}
        onClearThread={handleClearThread}
        onPickImage={handlePickImage}
        onStageAttachment={handleStageAttachment}
        onSelectAgentModel={handleSelectAgentModel}
        onSelectReasoning={handleSelectReasoning}
        onProbeModels={handleProbeModels}
        onOpenAgents={() => setAgentsModalOpen(true)}
      />

      <AgentsModal
        open={agentsModalOpen}
        agents={agents}
        onClose={() => setAgentsModalOpen(false)}
        onRefreshAgents={handleRefreshAgents}
        onToggleAgent={handleToggleAgent}
        onProbeModels={handleProbeModels}
        onLoginAgent={handleLoginAgent}
        onToggleExtraMcp={handleToggleExtraMcp}
      />

      {toast && (
        <div
          className={`toast-banner ${
            toast.kind === 'success'
              ? 'is-success'
              : toast.kind === 'error'
                ? 'is-error'
                : ''
          }`}
          role="status"
        >
          <span>{toast.text}</span>
        </div>
      )}
    </div>
  );
};
