import React, { useEffect, useState } from 'react';
import type { AgentId, AgentInfo, UsageWindow } from '../types';

interface AgentsModalProps {
  open: boolean;
  agents: Record<AgentId, AgentInfo>;
  onClose: () => void;
  onRefreshAgents: (fresh?: boolean) => Promise<void>;
  onToggleAgent: (agentId: AgentId, enabled: boolean) => Promise<void>;
  onProbeModels: (agentId: AgentId) => Promise<void>;
  onLoginAgent: (agentId: AgentId) => Promise<void>;
  onToggleExtraMcp: (agentId: AgentId, mcpName: string) => Promise<void>;
}

export const CodexIcon: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M12 2.75c2.2 0 4.1 1.15 5.15 2.9 2.02.36 3.55 2.13 3.55 4.25 0 1.48-.74 2.8-1.88 3.58.13.48.2.98.2 1.52 0 2.76-2.24 5-5 5-.96 0-1.86-.27-2.62-.74A4.98 4.98 0 0 1 7.6 20.5c-2.65 0-4.8-2.15-4.8-4.8 0-1.15.4-2.2 1.08-3.03A4.35 4.35 0 0 1 3.3 10.5c0-2.36 1.88-4.28 4.22-4.35C8.56 4.12 10.14 2.75 12 2.75Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M9.5 9.8L12 8.3l2.5 1.5v2.9L12 14.2l-2.5-1.5V9.8Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M12 8.3V5.6M14.5 9.8l2.3-1.3M14.5 12.7l2.3 1.3M12 14.2v2.7M9.5 12.7l-2.3 1.3M9.5 9.8L7.2 8.5"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
  </svg>
);

export const AntigravityIcon: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M12 3.5L19.2 19.2c.35.75-.45 1.48-1.18 1.08l-4.55-2.5a3.05 3.05 0 0 0-2.94 0l-4.55 2.5c-.73.4-1.53-.33-1.18-1.08L12 3.5Z"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinejoin="round"
    />
    <path
      d="M8.6 13.4c1.9-1.1 4.9-1.1 6.8 0"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  </svg>
);

function formatWindowLabel(w: UsageWindow): string {
  const pct = Math.max(0, Math.min(100, Math.round(w.remainingPercent)));
  if (w.kind === 'five_hour') return `5小时剩余 ${pct}%`;
  if (w.kind === 'seven_day') return `7天剩余 ${pct}%`;
  if (w.minutes && w.minutes >= 1440) {
    const days = Math.round(w.minutes / 1440);
    return `${days}天剩余 ${pct}%`;
  }
  if (w.minutes && w.minutes >= 60) {
    const hours = Math.round(w.minutes / 60);
    return `${hours}小时剩余 ${pct}%`;
  }
  return `当前周期剩余 ${pct}%`;
}

function formatResetTime(resetsAt: number | null): string {
  if (!resetsAt) return '';
  const ms = resetsAt > 1e12 ? resetsAt : resetsAt * 1000;
  const diffMs = ms - Date.now();
  if (diffMs <= 0) return '即将重置';
  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin < 60) return `${totalMin}分钟后重置`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) {
    return mins > 0 ? `${hours}小时${mins}分后重置` : `${hours}小时后重置`;
  }
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm} 重置`;
}

function quotaTier(remainingPercent: number): 'high' | 'mid' | 'low' {
  if (remainingPercent > 30) return 'high';
  if (remainingPercent >= 15) return 'mid';
  return 'low';
}

const PLANNED_AGENTS = [
  {
    name: 'Claude Code',
    desc: 'Anthropic 官方编码与多步工具智能体',
  },
  {
    name: 'DeepSeek Harness',
    desc: '高性价比推理与自定义工作流智能体',
  },
  {
    name: '自有密钥',
    desc: '使用自定义 OpenAI / Gemini / Anthropic API Key',
  },
];

export const AgentsModal: React.FC<AgentsModalProps> = ({
  open,
  agents,
  onClose,
  onRefreshAgents,
  onToggleAgent,
  onProbeModels,
  onLoginAgent,
  onToggleExtraMcp,
}) => {
  const [refreshing, setRefreshing] = useState(false);
  const [probingId, setProbingId] = useState<AgentId | null>(null);
  const [loggingInId, setLoggingInId] = useState<AgentId | null>(null);
  const [expandedMcp, setExpandedMcp] = useState<Record<AgentId, boolean>>({
    codex: false,
    antigravity: false,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshAgents(true);
    } finally {
      setRefreshing(false);
    }
  };

  const handleProbe = async (agentId: AgentId) => {
    setProbingId(agentId);
    try {
      await onProbeModels(agentId);
    } finally {
      setProbingId(null);
    }
  };

  const handleLogin = async (agentId: AgentId) => {
    setLoggingInId(agentId);
    try {
      await onLoginAgent(agentId);
    } finally {
      setLoggingInId(null);
    }
  };

  const agentOrder: AgentId[] = ['codex', 'antigravity'];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="agents-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="agents-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="agents-modal-header">
          <div>
            <h2 id="agents-modal-title" className="agents-modal-title">
              智能体
            </h2>
            <p className="agents-modal-subtitle">
              选择对话中可用的智能体，并管理各自的账号、模型和 MCP。
            </p>
          </div>
          <div className="agents-modal-header-actions">
            <button
              type="button"
              className="btn-refresh-check"
              disabled={refreshing}
              onClick={handleRefresh}
            >
              <svg
                className={refreshing ? 'spin' : ''}
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
              <span>{refreshing ? '检查中...' : '刷新检查'}</span>
            </button>
            <button
              type="button"
              className="btn-icon-close"
              onClick={onClose}
              aria-label="关闭弹窗"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        <div className="agents-modal-body">
          <section>
            <div className="agents-section-label">你的智能体</div>
            <div className="agents-list">
              {agentOrder.map((agentId) => {
                const agent = agents[agentId];
                if (!agent) return null;

                const isConnected = agent.installed && agent.signedIn;
                const statusText = !agent.installed
                  ? '未安装'
                  : agent.signedIn
                    ? '已连接'
                    : '未连接';
                const statusDotClass = isConnected ? 'connected' : 'muted';

                const allowedSet = new Set(agent.allowedExtraMcps || []);
                const userMcps = agent.userMcps || [];
                const activeExtraCount = userMcps.filter((m) => allowedSet.has(m.name)).length;
                const mcpExpanded = expandedMcp[agentId];

                const accountDisplay =
                  agent.usage?.account?.email
                    ? `${agent.usage.account.email}${agent.usage.account.plan || agent.usage.plan ? ` · ${agent.usage.account.plan || agent.usage.plan}` : ''}`
                    : agent.accountLabel || (agentId === 'codex' ? 'ChatGPT 账号' : 'Google 账号');

                return (
                  <div
                    key={agentId}
                    className={`agent-card ${agent.enabled ? 'is-enabled' : ''}`}
                  >
                    <div className="agent-card-top">
                      <div className="agent-card-identity">
                        <div className="agent-icon-box">
                          {agentId === 'codex' ? (
                            <CodexIcon size={19} />
                          ) : (
                            <AntigravityIcon size={19} />
                          )}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="agent-title-line">
                            <span className="agent-name">
                              {agentId === 'codex' ? 'Codex' : 'Google Antigravity'}
                            </span>
                            {(agent.recommended || agentId === 'codex') && (
                              <span className="badge-recommended">推荐</span>
                            )}
                            <span className={`agent-status-badge ${isConnected ? 'connected' : ''}`}>
                              <span className={`status-dot ${statusDotClass}`} />
                              <span>{statusText}</span>
                            </span>
                          </div>

                          <div className="agent-subline">
                            <span>{accountDisplay}</span>
                            {agent.version && <span className="meta-chip">v{agent.version}</span>}
                            <span className="meta-chip">{agent.models.length} 个模型</span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={agent.enabled}
                        aria-label={`启用 ${agent.name}`}
                        className={`toggle-switch ${agent.enabled ? 'checked' : ''}`}
                        onClick={() => void onToggleAgent(agentId, !agent.enabled)}
                      >
                        <span className="toggle-switch-thumb" />
                      </button>
                    </div>

                    {/* Usage / Quota section (especially Codex, and any agent reporting usage windows) */}
                    {(agent.usageLoading || (agent.usage && agent.usage.windows.length > 0)) && (
                      <div className="quota-block">
                        {agent.usageLoading ? (
                          <div className="quota-loading-row">
                            <svg className="spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                            </svg>
                            <span>正在读取剩余额度...</span>
                          </div>
                        ) : (
                          agent.usage?.windows.map((win, idx) => {
                            const pct = Math.max(0, Math.min(100, Math.round(win.remainingPercent)));
                            const resetLabel = formatResetTime(win.resetsAt);
                            return (
                              <div key={`${win.kind}-${idx}`} className="quota-row">
                                <div className="quota-row-header">
                                  <span className="quota-label">{formatWindowLabel(win)}</span>
                                  {resetLabel && <span className="quota-reset">{resetLabel}</span>}
                                </div>
                                <div className="quota-track">
                                  <div
                                    className={`quota-fill ${quotaTier(pct)}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}

                    {/* Action buttons */}
                    <div className="agent-card-actions">
                      <button
                        type="button"
                        className="btn-subtle"
                        disabled={loggingInId === agentId || !agent.installed}
                        onClick={() => void handleLogin(agentId)}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
                          <polyline points="10 17 15 12 10 7" />
                          <line x1="15" y1="12" x2="3" y2="12" />
                        </svg>
                        <span>
                          {loggingInId === agentId ? '正在打开登录...' : '登录 / 切换账号'}
                        </span>
                      </button>

                      <button
                        type="button"
                        className="btn-subtle"
                        disabled={probingId === agentId || !agent.installed}
                        onClick={() => void handleProbe(agentId)}
                      >
                        <svg
                          className={probingId === agentId ? 'spin' : ''}
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                        >
                          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                          <polyline points="21 3 21 9 15 9" />
                        </svg>
                        <span>{probingId === agentId ? '正在读取模型...' : '拉取模型列表'}</span>
                      </button>
                    </div>

                    {agent.error && <div className="agent-error-note">{agent.error}</div>}

                    {/* MCP Services Selector */}
                    <div className="mcp-summary-row">
                      <span>
                        你的 MCP 服务：{userMcps.length} 个，其中 {activeExtraCount} 个在 PhotoCraft 里使用
                      </span>
                      <button
                        type="button"
                        className="mcp-toggle-link"
                        onClick={() =>
                          setExpandedMcp((prev) => ({
                            ...prev,
                            [agentId]: !prev[agentId],
                          }))
                        }
                      >
                        {mcpExpanded ? '收起' : '选择'}
                      </button>
                    </div>

                    {mcpExpanded && (
                      <div className="mcp-panel">
                        <div className="mcp-builtin-note">
                          <span className="status-dot connected" />
                          <span>
                            <strong>photocraft</strong> MCP 始终保持启用，用于读写画布、图层与导出。
                          </span>
                        </div>

                        {userMcps.length === 0 ? (
                          <div style={{ fontSize: 11.5, color: '#7a7a7a', padding: '4px 2px' }}>
                            未检测到其他用户配置的 MCP 服务。
                          </div>
                        ) : (
                          userMcps.map((mcp) => {
                            const checked = allowedSet.has(mcp.name);
                            return (
                              <label key={mcp.name} className="mcp-item-label">
                                <span className="mcp-item-left">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => void onToggleExtraMcp(agentId, mcp.name)}
                                  />
                                  <span className="mcp-item-name">{mcp.name}</span>
                                  <span className="meta-chip">{mcp.transport}</span>
                                </span>
                                <span className="mcp-item-target" title={mcp.target}>
                                  {mcp.target}
                                </span>
                              </label>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <p className="agents-footer-note">
              只有打开的智能体会显示在对话中。修改外部登录状态后点击「刷新检查」即可重连。
            </p>
          </section>

          <section>
            <div className="agents-section-label">还可以接入的智能体</div>
            <div className="planned-agents-grid">
              {PLANNED_AGENTS.map((item) => (
                <div key={item.name} className="planned-agent-card">
                  <div className="planned-agent-top">
                    <span className="planned-agent-name">{item.name}</span>
                    <span className="badge-planned">规划扩展</span>
                  </div>
                  <div className="planned-agent-desc">{item.desc}</div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
