import React, { useEffect, useRef, useState } from 'react';
import type { AgentId, AgentInfo, AppSettings, ChatAttachment } from '../types';
import { AntigravityIcon, CodexIcon } from './AgentsModal';

interface ComposerBarProps {
  agents: Record<AgentId, AgentInfo>;
  settings: AppSettings;
  isStreaming: boolean;
  hasMessages: boolean;
  onSend: (text: string, attachments: ChatAttachment[]) => Promise<void>;
  onCancel: () => Promise<void>;
  onClearThread: () => Promise<void>;
  onPickImage: () => Promise<ChatAttachment | null>;
  onStageAttachment: (payload: {
    name: string;
    dataUrl?: string;
    filePath?: string;
  }) => Promise<ChatAttachment>;
  onSelectAgentModel: (agentId: AgentId, modelId: string | null) => Promise<void>;
  onSelectReasoning: (agentId: AgentId, reasoning: string | null) => Promise<void>;
  onProbeModels: (agentId: AgentId) => Promise<void>;
  onOpenAgents: () => void;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片内容'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}

export const ComposerBar: React.FC<ComposerBarProps> = ({
  agents,
  settings,
  isStreaming,
  hasMessages,
  onSend,
  onCancel,
  onClearThread,
  onPickImage,
  onStageAttachment,
  onSelectAgentModel,
  onSelectReasoning,
  onProbeModels,
  onOpenAgents,
}) => {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [staging, setStaging] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [probingAgent, setProbingAgent] = useState<AgentId | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const dragDepthRef = useRef(0);

  const enabledAgents = (['codex', 'antigravity'] as AgentId[])
    .map((id) => agents[id])
    .filter((a): a is AgentInfo => Boolean(a && a.enabled));

  const activeAgent: AgentInfo | null =
    (agents[settings.selectedAgent]?.enabled ? agents[settings.selectedAgent] : null) ??
    enabledAgents[0] ??
    null;

  const activeAgentId: AgentId | null = activeAgent?.id ?? null;

  const currentModelId = activeAgent
    ? settings.selectedModelByAgent[activeAgent.id] ??
      activeAgent.currentModelId ??
      activeAgent.models[0]?.id ??
      null
    : null;

  const currentModelObj = activeAgent?.models.find((m) => m.id === currentModelId) ?? null;

  const currentReasoningId = activeAgent
    ? settings.selectedReasoningByAgent[activeAgent.id] ?? activeAgent.currentReasoning ?? null
    : null;

  const currentReasoningObj =
    activeAgent?.reasoningOptions.find((r) => r.id === currentReasoningId) ?? null;

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [text]);

  // Close model popover on outside click / Esc
  useEffect(() => {
    if (!popoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [popoverOpen]);

  const stageFiles = async (files: File[]) => {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    setStaging(true);
    try {
      const stagedList: ChatAttachment[] = [];
      for (const file of imageFiles) {
        const dataUrl = await readFileAsDataUrl(file);
        const ext = file.type.split('/')[1] || 'png';
        const name = file.name && file.name.trim() ? file.name : `pasted-${Date.now()}.${ext}`;
        const maybePath = (file as File & { path?: string }).path;
        const staged = await onStageAttachment({
          name,
          dataUrl,
          filePath: maybePath || undefined,
        });
        stagedList.push({
          ...staged,
          previewDataUrl: staged.previewDataUrl || dataUrl,
        });
      }
      setAttachments((prev) => [...prev, ...stagedList]);
    } finally {
      setStaging(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imageFiles.push(f);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void stageFiles(imageFiles);
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) {
      void stageFiles(files);
    }
  };

  const handlePickClick = async () => {
    if (staging) return;
    setStaging(true);
    try {
      const picked = await onPickImage();
      if (picked) {
        setAttachments((prev) => [...prev, picked]);
      }
    } finally {
      setStaging(false);
    }
  };

  const canSend =
    !isStreaming &&
    Boolean(activeAgent) &&
    (text.trim().length > 0 || attachments.length > 0);

  const handleSubmit = async () => {
    if (!canSend) return;
    const prompt = text.trim();
    const pendingAttachments = [...attachments];
    setText('');
    setAttachments([]);
    await onSend(prompt, pendingAttachments);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleProbeInPopover = async (agentId: AgentId) => {
    setProbingAgent(agentId);
    try {
      await onProbeModels(agentId);
    } finally {
      setProbingAgent(null);
    }
  };

  const selectorPrimaryLabel = !activeAgent
    ? '选择智能体'
    : currentModelObj?.name || currentModelId || activeAgent.name;

  const reasoningLabel = currentReasoningObj?.name || currentReasoningId || null;

  return (
    <div className="composer-outer">
      <div
        className={`composer-box ${dragOver ? 'is-drag-over' : ''}`}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {dragOver && (
          <div className="composer-drop-overlay">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <path d="M21 15l-5-5L5 21" />
            </svg>
            <span>松开以添加参考图片</span>
          </div>
        )}

        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((att) => (
              <div key={att.id} className="attachment-chip" title={att.name}>
                {att.previewDataUrl ? (
                  <img
                    className="attachment-chip-thumb"
                    src={att.previewDataUrl}
                    alt={att.name}
                  />
                ) : (
                  <span
                    className="attachment-chip-thumb"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 10,
                      color: '#888',
                    }}
                  >
                    IMG
                  </span>
                )}
                <span className="attachment-chip-name">{att.name}</span>
                <button
                  type="button"
                  className="attachment-chip-remove"
                  aria-label={`移除 ${att.name}`}
                  onClick={() =>
                    setAttachments((prev) => prev.filter((item) => item.id !== att.id))
                  }
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer-textarea"
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          placeholder="描述你想在 PhotoCraft 中进行的编辑…（支持 Ctrl+V 粘贴或拖入参考图）"
        />

        <div className="composer-toolbar">
          <div className="composer-toolbar-left">
            <button
              type="button"
              className="composer-icon-btn"
              disabled={staging}
              onClick={() => void handlePickClick()}
              title="上传参考图片"
              aria-label="上传参考图片"
            >
              {staging ? (
                <svg className="spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              )}
            </button>

            <button
              type="button"
              className="composer-icon-btn"
              disabled={!hasMessages || isStreaming}
              onClick={() => void onClearThread()}
              title="清空当前文档对话"
              aria-label="清空当前对话"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </svg>
            </button>

            <button
              type="button"
              className="composer-icon-btn"
              onClick={onOpenAgents}
              title="智能体设置"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span>智能体</span>
            </button>
          </div>

          <div className="composer-toolbar-right" ref={popoverRef}>
            <button
              type="button"
              className="model-selector-trigger"
              onClick={() => setPopoverOpen((v) => !v)}
              title="切换智能体、模型与推理强度"
            >
              {activeAgentId === 'antigravity' ? (
                <AntigravityIcon size={14} />
              ) : (
                <CodexIcon size={14} />
              )}
              <span className="model-selector-label">{selectorPrimaryLabel}</span>
              {reasoningLabel && (
                <span className="model-reasoning-badge">· {reasoningLabel}</span>
              )}
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                style={{
                  flexShrink: 0,
                  color: '#8a8a8a',
                  transform: popoverOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 120ms',
                }}
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {popoverOpen && (
              <div className="model-popover" role="dialog" aria-label="选择智能体与模型">
                {enabledAgents.length === 0 ? (
                  <div className="popover-empty-cta">
                    <span>暂无启用的智能体</span>
                    <button
                      type="button"
                      className="btn-subtle"
                      onClick={() => {
                        setPopoverOpen(false);
                        onOpenAgents();
                      }}
                    >
                      打开智能体管理
                    </button>
                  </div>
                ) : (
                  enabledAgents.map((agent) => {
                    const isSelectedAgent = activeAgentId === agent.id;
                    const selectedModelForAgent =
                      settings.selectedModelByAgent[agent.id] ??
                      agent.currentModelId ??
                      agent.models[0]?.id ??
                      null;
                    const selectedReasoningForAgent =
                      settings.selectedReasoningByAgent[agent.id] ??
                      agent.currentReasoning ??
                      null;

                    return (
                      <div key={agent.id} className="popover-agent-group">
                        <div className="popover-agent-header">
                          <span className="popover-agent-header-left">
                            {agent.id === 'codex' ? (
                              <CodexIcon size={13} />
                            ) : (
                              <AntigravityIcon size={13} />
                            )}
                            <span>
                              {agent.id === 'codex' ? 'Codex' : 'Google Antigravity'}
                            </span>
                            <span
                              className={`status-dot ${agent.installed && agent.signedIn ? 'connected' : 'muted'}`}
                            />
                          </span>

                          <button
                            type="button"
                            className="mcp-toggle-link"
                            style={{ fontSize: 10.5, padding: '1px 6px' }}
                            disabled={probingAgent === agent.id}
                            onClick={() => void handleProbeInPopover(agent.id)}
                          >
                            {probingAgent === agent.id ? '刷新中...' : '刷新模型'}
                          </button>
                        </div>

                        <div className="popover-model-list">
                          {agent.models.length > 0 ? (
                            agent.models.map((m) => {
                              const isPicked =
                                isSelectedAgent && selectedModelForAgent === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  className={`popover-model-item ${isPicked ? 'selected' : ''}`}
                                  onClick={() => {
                                    void onSelectAgentModel(agent.id, m.id);
                                    if (agent.reasoningOptions.length === 0) {
                                      setPopoverOpen(false);
                                    }
                                  }}
                                >
                                  <div style={{ minWidth: 0 }}>
                                    <div className="popover-model-name">{m.name}</div>
                                    {m.description && (
                                      <div className="popover-model-desc">
                                        {m.description}
                                      </div>
                                    )}
                                  </div>
                                  {isPicked && (
                                    <svg
                                      width="14"
                                      height="14"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="#ffffff"
                                      strokeWidth="2.4"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      style={{ flexShrink: 0 }}
                                    >
                                      <polyline points="20 6 9 17 4 12" />
                                    </svg>
                                  )}
                                </button>
                              );
                            })
                          ) : (
                            <button
                              type="button"
                              className={`popover-model-item ${isSelectedAgent ? 'selected' : ''}`}
                              onClick={() => {
                                void onSelectAgentModel(agent.id, null);
                                setPopoverOpen(false);
                              }}
                            >
                              <div>
                                <div className="popover-model-name">
                                  {agent.name} 默认模型
                                </div>
                                <div className="popover-model-desc">
                                  {agent.signedIn
                                    ? '点击上方「刷新模型」以读取动态模型列表'
                                    : '请先在智能体管理中登录账号'}
                                </div>
                              </div>
                              {isSelectedAgent && (
                                <svg
                                  width="14"
                                  height="14"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="#ffffff"
                                  strokeWidth="2.4"
                                >
                                  <polyline points="20 6 9 17 4 12" />
                                </svg>
                              )}
                            </button>
                          )}
                        </div>

                        {agent.reasoningOptions.length > 0 && (
                          <div className="popover-reasoning-section">
                            <div className="popover-reasoning-label">推理强度</div>
                            <div className="reasoning-pills">
                              {agent.reasoningOptions.map((opt) => {
                                const isActiveOpt =
                                  isSelectedAgent && selectedReasoningForAgent === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    className={`reasoning-pill ${isActiveOpt ? 'active' : ''}`}
                                    onClick={() => {
                                      if (!isSelectedAgent) {
                                        void onSelectAgentModel(agent.id, selectedModelForAgent);
                                      }
                                      void onSelectReasoning(agent.id, opt.id);
                                    }}
                                  >
                                    {opt.name}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {isStreaming ? (
              <button
                type="button"
                className="send-circle-btn is-stop"
                onClick={() => void onCancel()}
                title="停止生成"
                aria-label="停止生成"
              >
                <svg width="11" height="11" viewBox="0 0 12 12" fill="currentColor">
                  <rect x="1.5" y="1.5" width="9" height="9" rx="1.8" />
                </svg>
              </button>
            ) : (
              <button
                type="button"
                className="send-circle-btn"
                disabled={!canSend}
                onClick={() => void handleSubmit()}
                title={activeAgent ? '发送 (Enter)' : '请先启用至少一个智能体'}
                aria-label="发送消息"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
