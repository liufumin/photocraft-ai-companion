import React, { useEffect, useRef, useState } from 'react';
import type { DockMode, PhotoCraftState } from '../types';

interface DocHeaderProps {
  pcState: PhotoCraftState;
  dockMode: DockMode;
  enabledAgentCount: number;
  onRefreshPhotoCraft: () => Promise<void> | void;
  onSelectDoc: (index: number) => Promise<void> | void;
  onUndo: () => Promise<void> | void;
  onExportDesktop: () => Promise<void> | void;
  onRenderPreview: () => Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  onChangeDockMode: (mode: DockMode) => Promise<void> | void;
  onOpenAgents: () => void;
}

export const DocHeader: React.FC<DocHeaderProps> = ({
  pcState,
  dockMode,
  enabledAgentCount,
  onRefreshPhotoCraft,
  onSelectDoc,
  onUndo,
  onExportDesktop,
  onRenderPreview,
  onChangeDockMode,
  onOpenAgents,
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, [dropdownOpen]);

  useEffect(() => {
    if (!previewOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreviewOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewOpen]);

  const activeDoc = pcState.activeDoc;
  const activeSummary =
    pcState.activeIndex !== null
      ? pcState.documents.find((d) => d.index === pcState.activeIndex) ?? null
      : null;

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefreshPhotoCraft();
    } finally {
      setRefreshing(false);
    }
  };

  const handleUndo = async () => {
    if (undoing) return;
    setUndoing(true);
    try {
      await onUndo();
    } finally {
      setUndoing(false);
    }
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      await onExportDesktop();
    } finally {
      setExporting(false);
    }
  };

  const loadPreview = async () => {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await onRenderPreview();
      if (res.ok && res.dataUrl) {
        setPreviewDataUrl(res.dataUrl);
      } else {
        setPreviewError(res.error || '无法生成当前画布预览');
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : '预览渲染失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleOpenPreview = () => {
    setPreviewOpen(true);
    void loadPreview();
  };

  const statusTooltip = pcState.connected
    ? `已连接 PhotoCraft${pcState.appVersion ? ` v${pcState.appVersion}` : ''}${pcState.port ? ` (:${pcState.port})` : ''} — 点击刷新`
    : pcState.error || '未连接到 PhotoCraft — 点击重试';

  return (
    <>
      <header className="doc-header">
        <div className="doc-header-top">
          <div className="brand-group">
            <span className="brand-logo" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <path d="M8.5 16.5V7.5h3.8a2.7 2.7 0 0 1 0 5.4H8.5" />
                <circle cx="16.5" cy="15.5" r="1.5" fill="currentColor" stroke="none" />
              </svg>
            </span>
            <span className="brand-title">PhotoCraft</span>
            <button
              type="button"
              className="status-pill-btn"
              onClick={handleRefresh}
              title={statusTooltip}
            >
              <span className={`status-dot ${pcState.connected ? 'connected' : 'disconnected'}`} />
              <span>{pcState.connected ? '已连接' : '未连接'}</span>
              {refreshing && (
                <svg className="spin" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                </svg>
              )}
            </button>
          </div>

          <div className="header-right-controls">
            <div className="dock-segment" role="group" aria-label="贴边模式">
              <button
                type="button"
                className={`dock-btn ${dockMode === 'left' ? 'active' : ''}`}
                onClick={() => onChangeDockMode('left')}
                title="左吸附"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <line x1="9" y1="4" x2="9" y2="20" />
                </svg>
                <span>左吸附</span>
              </button>
              <button
                type="button"
                className={`dock-btn ${dockMode === 'right' ? 'active' : ''}`}
                onClick={() => onChangeDockMode('right')}
                title="右吸附"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <line x1="15" y1="4" x2="15" y2="20" />
                </svg>
                <span>右吸附</span>
              </button>
              <button
                type="button"
                className={`dock-btn ${dockMode === 'float' ? 'active' : ''}`}
                onClick={() => onChangeDockMode('float')}
                title="浮动窗口"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="5" y="5" width="14" height="14" rx="2.5" />
                </svg>
                <span>浮动</span>
              </button>
            </div>

            <button
              type="button"
              className="header-agents-btn"
              onClick={onOpenAgents}
              title="管理智能体、账号、模型与 MCP"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.9 4.5L18.5 9.4l-4.6 1.9L12 15.8l-1.9-4.5L5.5 9.4l4.6-1.9L12 3z" />
                <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
              </svg>
              <span>智能体</span>
              {enabledAgentCount > 0 && <span className="status-dot connected" />}
            </button>
          </div>
        </div>

        <div className="doc-header-bar">
          <div className="doc-selector-area" ref={dropdownRef}>
            <button
              type="button"
              className="doc-dropdown-trigger"
              disabled={!pcState.connected || pcState.documents.length === 0}
              onClick={() => setDropdownOpen((v) => !v)}
              title={activeDoc?.path || activeDoc?.name || '当前打开的文档'}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: '#9a9a9a' }}>
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="M21 15l-5-5L5 21" />
              </svg>
              <span className="doc-name-text">
                {!pcState.connected
                  ? '等待 PhotoCraft 启动'
                  : activeDoc
                    ? activeDoc.name
                    : '暂无打开文档'}
              </span>
              {activeSummary?.dirty && <span className="doc-dirty-dot">*</span>}
              {pcState.documents.length > 0 && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, color: '#8a8a8a' }}>
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              )}
            </button>

            {activeDoc && (
              <span className="doc-meta-pill" title={`${activeDoc.mode} · ${activeDoc.depth}bit`}>
                {activeDoc.width}×{activeDoc.height} · {activeDoc.layers.length}图层
                {activeDoc.hasSelection ? ' · 选区' : ''}
              </span>
            )}

            {dropdownOpen && pcState.documents.length > 0 && (
              <div className="doc-dropdown-menu" role="listbox">
                {pcState.documents.map((doc) => {
                  const isActive = doc.index === pcState.activeIndex;
                  return (
                    <button
                      key={`${doc.index}-${doc.name}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`doc-dropdown-item ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        setDropdownOpen(false);
                        void onSelectDoc(doc.index);
                      }}
                    >
                      <span className="doc-dropdown-item-name">
                        {doc.name}
                        {doc.dirty ? ' *' : ''}
                      </span>
                      <span className="doc-dropdown-item-size">
                        {doc.width}×{doc.height}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="doc-actions-group">
            <button
              type="button"
              className="doc-action-btn"
              disabled={!pcState.connected || !activeDoc?.canUndo || undoing}
              onClick={handleUndo}
              title="撤销 PhotoCraft 上一步操作"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 14L4 9l5-5" />
                <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
              </svg>
              <span>撤销</span>
            </button>

            <button
              type="button"
              className="doc-action-btn"
              disabled={!pcState.connected || !activeDoc}
              onClick={handleOpenPreview}
              title="预览当前画布合成效果"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
              <span>预览</span>
            </button>

            <button
              type="button"
              className="doc-action-btn"
              disabled={!pcState.connected || !activeDoc || exporting}
              onClick={handleExport}
              title="导出当前文档到桌面"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>{exporting ? '导出中...' : '导出桌面'}</span>
            </button>
          </div>
        </div>
      </header>

      {previewOpen && (
        <div className="modal-backdrop" onClick={() => setPreviewOpen(false)}>
          <div className="preview-modal" onClick={(e) => e.stopPropagation()}>
            <div className="preview-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>
                  画布预览{activeDoc ? ` · ${activeDoc.name}` : ''}
                </span>
                {activeDoc && (
                  <span className="meta-chip">
                    {activeDoc.width}×{activeDoc.height}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="btn-subtle"
                  disabled={previewLoading}
                  onClick={() => void loadPreview()}
                >
                  <svg className={previewLoading ? 'spin' : ''} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                  <span>刷新预览</span>
                </button>
                <button
                  type="button"
                  className="btn-icon-close"
                  onClick={() => setPreviewOpen(false)}
                  aria-label="关闭预览"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="preview-modal-body">
              {previewLoading && (
                <div className="streaming-placeholder">
                  <svg className="spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  </svg>
                  <span>正在从 PhotoCraft 渲染预览...</span>
                </div>
              )}
              {!previewLoading && previewError && (
                <div className="msg-error-banner" style={{ maxWidth: 420 }}>
                  <span>{previewError}</span>
                </div>
              )}
              {!previewLoading && !previewError && previewDataUrl && (
                <div className="preview-checkerboard">
                  <img src={previewDataUrl} alt={activeDoc?.name || 'PhotoCraft 预览'} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
