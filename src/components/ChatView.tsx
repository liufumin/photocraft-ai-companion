import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Marked } from 'marked';
import type {
  ChatMessage,
  ChatThread,
  PhotoCraftState,
  ToolCallItem,
} from '../types';
import { AntigravityIcon, CodexIcon } from './AgentsModal';

interface ChatViewProps {
  pcState: PhotoCraftState;
  activeDocKey: string;
  activeThread: ChatThread | null;
  threads: Record<string, ChatThread>;
  onSelectDoc: (index: number) => Promise<void> | void;
  onQuickPrompt: (prompt: string) => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const safeMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html(token) {
      return escapeHtml(token.text);
    },
    link(token) {
      const href = token.href || '';
      const label = this.parser.parseInline(token.tokens);
      if (!/^https?:\/\//i.test(href) && !/^mailto:/i.test(href)) {
        return label;
      }
      const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
    },
    image(token) {
      const href = token.href || '';
      const alt = escapeHtml(token.text || 'image');
      if (!/^https?:\/\//i.test(href)) {
        return `<span>[${alt}]</span>`;
      }
      return `<img src="${escapeHtml(href)}" alt="${alt}" style="max-width:100%;border-radius:8px;" />`;
    },
  },
});

function renderSafeMarkdown(text: string): string {
  try {
    return safeMarked.parse(text, { async: false });
  } catch {
    return `<p>${escapeHtml(text)}</p>`;
  }
}

function normalizeToolStatus(status: string): 'running' | 'completed' | 'failed' {
  const s = (status || '').toLowerCase();
  if (s.includes('fail') || s.includes('error') || s.includes('cancel')) return 'failed';
  if (s.includes('comp') || s.includes('done') || s.includes('ok') || s.includes('succ')) return 'completed';
  return 'running';
}

function toolStatusLabel(status: string): string {
  const norm = normalizeToolStatus(status);
  if (norm === 'completed') return '已完成';
  if (norm === 'failed') return '失败';
  return '执行中';
}

function formatJsonPreview(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const STARTER_PROMPTS = [
  {
    title: '查看当前图层与画布信息',
    desc: '检查尺寸、色彩模式与所有图层结构',
    prompt: '请查看当前打开的 PhotoCraft 文档信息，列出画布尺寸、色彩模式、选中状态以及所有图层结构。',
  },
  {
    title: '自动调色提亮画面',
    desc: '优化曝光、对比度与整体通透感',
    prompt: '请先检查当前画布，然后通过非破坏性方式自动调色并适度提亮画面，提升层次和通透感。',
  },
  {
    title: '新建非破坏性曲线调整层',
    desc: '添加可随时微调的 S 型电影感曲线',
    prompt: '请在当前文档顶部新建一个非破坏性曲线调整层，做一个自然的轻微 S 型对比增强曲线。',
  },
  {
    title: '给当前图片修整洁背景',
    desc: '清理杂乱背景并保持主体干净自然',
    prompt: '请分析当前图片并保留主体，帮我清理或柔化杂乱背景，使画面更整洁聚焦。',
  },
];

const ToolCallCard: React.FC<{ item: ToolCallItem }> = ({ item }) => {
  const [expanded, setExpanded] = useState(false);
  const norm = normalizeToolStatus(item.status);
  const inputText = useMemo(() => formatJsonPreview(item.rawInput), [item.rawInput]);
  const outputText = useMemo(() => formatJsonPreview(item.rawOutput), [item.rawOutput]);
  const hasDetail = Boolean(inputText || outputText);

  return (
    <div className="tool-call-card">
      <button
        type="button"
        className="tool-call-summary"
        onClick={() => hasDetail && setExpanded((v) => !v)}
        style={{ cursor: hasDetail ? 'pointer' : 'default' }}
      >
        <span className="tool-call-left">
          {norm === 'running' ? (
            <svg className="spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" strokeWidth="2.2">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            </svg>
          ) : norm === 'completed' ? (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#f87171" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          )}
          <span className="tool-call-title" title={item.title}>
            {item.title}
          </span>
          {item.kind && <span className="meta-chip">{item.kind}</span>}
        </span>

        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span className={`tool-status-badge ${norm}`}>{toolStatusLabel(item.status)}</span>
          {hasDetail && (
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              style={{
                color: '#7e7e7e',
                transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: 'transform 120ms',
              }}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          )}
        </span>
      </button>

      {expanded && hasDetail && (
        <div className="tool-call-detail">
          {inputText && (
            <div>
              <div className="tool-call-io-label">输入参数</div>
              <pre className="tool-call-pre">{inputText}</pre>
            </div>
          )}
          {outputText && (
            <div>
              <div className="tool-call-io-label">返回结果</div>
              <pre className="tool-call-pre">{outputText}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const AssistantMessageView: React.FC<{
  msg: ChatMessage;
}> = ({ msg }) => {
  const renderedHtml = useMemo(
    () => (msg.text ? renderSafeMarkdown(msg.text) : ''),
    [msg.text]
  );

  const agentLabel = msg.agentId === 'antigravity' ? 'Google Antigravity' : 'Codex';

  return (
    <div className="msg-assistant-wrap">
      <div className="msg-assistant-meta">
        {msg.agentId === 'antigravity' ? (
          <AntigravityIcon size={13} />
        ) : (
          <CodexIcon size={13} />
        )}
        <span className="msg-assistant-agent-name">{agentLabel}</span>
        {msg.model && <span className="msg-model-tag">{msg.model}</span>}
        {msg.streaming && <span className="pulse-dot" title="生成中" />}
      </div>

      {msg.thinking && msg.thinking.trim().length > 0 && (
        <details className="thinking-details" open={Boolean(msg.streaming && !msg.text)}>
          <summary>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3l1.9 4.5L18.5 9.4l-4.6 1.9L12 15.8l-1.9-4.5L5.5 9.4l4.6-1.9L12 3z" />
            </svg>
            <span>{msg.streaming && !msg.text ? '正在思考...' : '思考过程'}</span>
          </summary>
          <div className="thinking-body">{msg.thinking}</div>
        </details>
      )}

      {msg.toolCalls && msg.toolCalls.length > 0 && (
        <div className="tool-calls-stack">
          {msg.toolCalls.map((tc) => (
            <ToolCallCard key={tc.toolCallId} item={tc} />
          ))}
        </div>
      )}

      {renderedHtml ? (
        <div
          className="markdown-body"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      ) : msg.streaming && !msg.thinking && (!msg.toolCalls || msg.toolCalls.length === 0) ? (
        <div className="streaming-placeholder">
          <svg className="spin" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          </svg>
          <span>智能体正在思考与准备操作...</span>
        </div>
      ) : null}

      {msg.error && (
        <div className="msg-error-banner" role="alert">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f87171" strokeWidth="2" style={{ flexShrink: 0, marginTop: 1 }}>
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span>{msg.error}</span>
        </div>
      )}
    </div>
  );
};

export const ChatView: React.FC<ChatViewProps> = ({
  pcState,
  activeDocKey,
  activeThread,
  threads,
  onSelectDoc,
  onQuickPrompt,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null);

  const messages = activeThread?.messages ?? [];

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distance < 80;
  };

  useEffect(() => {
    stickToBottomRef.current = true;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeDocKey]);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const activeDoc = pcState.activeDoc;

  const findMessageCount = (docPath: string | null, docName: string): number => {
    const candidates = [
      docPath ? docPath.trim() : '',
      docPath ? docPath.trim().toLowerCase() : '',
      `untitled:${docName}`,
      docName,
    ].filter(Boolean);

    for (const key of candidates) {
      if (threads[key]) return threads[key].messages.length;
    }
    return 0;
  };

  return (
    <main className="chat-view">
      {pcState.documents.length > 1 && (
        <div className="thread-tabs-strip" role="tablist" aria-label="已打开文档对话">
          {pcState.documents.map((doc) => {
            const isActive = doc.index === pcState.activeIndex;
            const msgCount = findMessageCount(doc.path, doc.name);
            return (
              <button
                key={`${doc.index}-${doc.name}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`thread-tab-pill ${isActive ? 'active' : ''}`}
                onClick={() => void onSelectDoc(doc.index)}
                title={doc.path || doc.name}
              >
                <span>{doc.name}</span>
                {msgCount > 0 && <span className="thread-tab-count">{msgCount}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
        {messages.length === 0 ? (
          <div className="chat-empty-state">
            <div className="empty-hero-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="M21 15l-5-5L5 21" />
              </svg>
            </div>

            <div>
              <h1 className="empty-hero-title">
                {activeDoc ? activeDoc.name : 'PhotoCraft 智能修图助手'}
              </h1>
              <p className="empty-hero-sub">
                {activeDoc
                  ? `${activeDoc.width}×${activeDoc.height} · ${activeDoc.layers.length} 个图层 · ${activeDoc.mode} ${activeDoc.depth}bit`
                  : pcState.connected
                    ? '请在 PhotoCraft 中打开或新建一个文档，或直接向智能体提问。'
                    : '未检测到运行中的 PhotoCraft 实例，启动后将自动同步画布状态。'}
              </p>
            </div>

            <div className="starter-grid">
              {STARTER_PROMPTS.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  className="starter-chip"
                  onClick={() => onQuickPrompt(item.prompt)}
                >
                  <span className="starter-chip-title">{item.title}</span>
                  <span className="starter-chip-desc">{item.desc}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className={`msg-row ${msg.role}`}>
              {msg.role === 'user' ? (
                <div className="msg-user-bubble">
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="msg-attachments">
                      {msg.attachments.map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          className="msg-attachment-thumb"
                          title={att.name}
                          onClick={() =>
                            att.previewDataUrl &&
                            setLightboxImage({ src: att.previewDataUrl, name: att.name })
                          }
                        >
                          {att.previewDataUrl ? (
                            <img src={att.previewDataUrl} alt={att.name} />
                          ) : (
                            <span className="msg-attachment-fallback">{att.name}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  {msg.text && <div>{msg.text}</div>}
                </div>
              ) : (
                <AssistantMessageView msg={msg} />
              )}
            </div>
          ))
        )}
      </div>

      {lightboxImage && (
        <div className="modal-backdrop" onClick={() => setLightboxImage(null)}>
          <div className="preview-modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="preview-modal-header">
              <span style={{ fontWeight: 600, fontSize: 13 }}>{lightboxImage.name}</span>
              <button
                type="button"
                className="btn-icon-close"
                onClick={() => setLightboxImage(null)}
                aria-label="关闭大图"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
            <div className="preview-modal-body">
              <div className="preview-checkerboard">
                <img src={lightboxImage.src} alt={lightboxImage.name} />
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
