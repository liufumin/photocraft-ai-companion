import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function getDefaultStorePath() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'photocraft-ai-companion', 'store.json');
}

function createDefaultSettings() {
  return {
    enabledAgents: { codex: true, antigravity: true },
    selectedAgent: 'codex',
    selectedModelByAgent: {},
    selectedReasoningByAgent: {},
    allowedExtraMcps: { codex: [], antigravity: [] },
    dockMode: 'right',
  };
}

function createDefaultData() {
  return {
    settings: createDefaultSettings(),
    threads: {},
  };
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function mergeSettings(base, patch) {
  const next = deepClone(base);
  if (!patch || typeof patch !== 'object') return next;

  if (patch.enabledAgents && typeof patch.enabledAgents === 'object') {
    next.enabledAgents = { ...next.enabledAgents, ...patch.enabledAgents };
  }
  if (typeof patch.selectedAgent === 'string' && patch.selectedAgent.trim()) {
    next.selectedAgent = patch.selectedAgent.trim();
  }
  if (patch.selectedModelByAgent && typeof patch.selectedModelByAgent === 'object') {
    next.selectedModelByAgent = {
      ...next.selectedModelByAgent,
      ...patch.selectedModelByAgent,
    };
  }
  if (patch.selectedReasoningByAgent && typeof patch.selectedReasoningByAgent === 'object') {
    next.selectedReasoningByAgent = {
      ...next.selectedReasoningByAgent,
      ...patch.selectedReasoningByAgent,
    };
  }
  if (patch.allowedExtraMcps && typeof patch.allowedExtraMcps === 'object') {
    const mergedMcps = { ...next.allowedExtraMcps };
    for (const [agentKey, list] of Object.entries(patch.allowedExtraMcps)) {
      if (Array.isArray(list)) {
        mergedMcps[agentKey] = [...list];
      }
    }
    next.allowedExtraMcps = mergedMcps;
  }
  if (patch.dockMode === 'left' || patch.dockMode === 'right' || patch.dockMode === 'float') {
    next.dockMode = patch.dockMode;
  }

  // Preserve any additional scalar/custom fields passed in patch
  for (const [key, value] of Object.entries(patch)) {
    if (
      key === 'enabledAgents' ||
      key === 'selectedAgent' ||
      key === 'selectedModelByAgent' ||
      key === 'selectedReasoningByAgent' ||
      key === 'allowedExtraMcps' ||
      key === 'dockMode'
    ) {
      continue;
    }
    if (value !== undefined) {
      next[key] = deepClone(value);
    }
  }

  return next;
}

function normalizeMessage(msg) {
  const normalized = {
    id: typeof msg?.id === 'string' && msg.id.trim() ? msg.id : randomUUID(),
    role: msg?.role === 'assistant' ? 'assistant' : 'user',
    text: typeof msg?.text === 'string' ? msg.text : '',
    timestamp: typeof msg?.timestamp === 'number' ? msg.timestamp : Date.now(),
  };

  if (msg?.thinking !== undefined) normalized.thinking = msg.thinking;
  if (msg?.attachments !== undefined) normalized.attachments = deepClone(msg.attachments);
  if (msg?.toolCalls !== undefined) normalized.toolCalls = deepClone(msg.toolCalls);
  if (msg?.agentId !== undefined) normalized.agentId = msg.agentId;
  if (msg?.model !== undefined) normalized.model = msg.model;
  if (msg?.error !== undefined) normalized.error = msg.error;

  return normalized;
}

export class ChatStore {
  constructor({ storePath } = {}) {
    this.storePath = storePath || getDefaultStorePath();
    this._data = this._load();
  }

  _load() {
    if (!fs.existsSync(this.storePath)) {
      return createDefaultData();
    }

    try {
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw);
      const settings = mergeSettings(createDefaultSettings(), parsed?.settings);
      const threads = {};

      if (parsed?.threads && typeof parsed.threads === 'object') {
        for (const [key, thread] of Object.entries(parsed.threads)) {
          if (!thread || typeof thread !== 'object') continue;
          const docKey = typeof thread.docKey === 'string' && thread.docKey ? thread.docKey : key;
          threads[docKey] = {
            docKey,
            title: typeof thread.title === 'string' ? thread.title : docKey,
            docPath: thread.docPath ?? null,
            updatedAt: typeof thread.updatedAt === 'number' ? thread.updatedAt : 0,
            messages: Array.isArray(thread.messages)
              ? thread.messages.map((m) => normalizeMessage(m))
              : [],
          };
        }
      }

      return { settings, threads };
    } catch {
      try {
        const backupPath = `${this.storePath}.corrupt.${Date.now()}`;
        fs.copyFileSync(this.storePath, backupPath);
      } catch {
        // Ignore backup failure
      }
      return createDefaultData();
    }
  }

  _save() {
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, { recursive: true });

    const tmpPath = `${this.storePath}.${process.pid}.${Date.now()}.${Math.random()
      .toString(36)
      .slice(2, 8)}.tmp`;
    const json = JSON.stringify(this._data, null, 2);

    fs.writeFileSync(tmpPath, json, 'utf8');

    try {
      fs.renameSync(tmpPath, this.storePath);
    } catch (err) {
      // On Windows, antivirus or indexer can briefly hold a handle on the target file
      try {
        fs.copyFileSync(tmpPath, this.storePath);
      } finally {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore temp cleanup error
        }
      }
      if (!fs.existsSync(this.storePath)) {
        throw err;
      }
    }
  }

  getSettings() {
    return deepClone(this._data.settings);
  }

  updateSettings(patch) {
    this._data.settings = mergeSettings(this._data.settings, patch);
    this._save();
    return this.getSettings();
  }

  listThreads() {
    return Object.values(this._data.threads)
      .map((thread) => {
        const lastMsg =
          thread.messages.length > 0 ? thread.messages[thread.messages.length - 1] : null;
        return {
          docKey: thread.docKey,
          title: thread.title,
          docPath: thread.docPath,
          updatedAt: thread.updatedAt,
          messageCount: thread.messages.length,
          lastMessagePreview: lastMsg ? String(lastMsg.text || '').slice(0, 120) : '',
        };
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  getThread(docKey) {
    const key = String(docKey || '');
    const existing = this._data.threads[key];
    if (!existing) {
      return {
        docKey: key,
        title: key,
        docPath: null,
        updatedAt: 0,
        messages: [],
      };
    }
    return deepClone(existing);
  }

  appendMessage(docKey, meta = {}, msg = {}) {
    const key = String(docKey || 'default');
    let thread = this._data.threads[key];

    if (!thread) {
      thread = {
        docKey: key,
        title: (meta && meta.title) || key,
        docPath: meta?.docPath ?? null,
        updatedAt: Date.now(),
        messages: [],
      };
      this._data.threads[key] = thread;
    } else {
      if (meta && typeof meta.title === 'string' && meta.title.trim()) {
        thread.title = meta.title.trim();
      }
      if (meta && meta.docPath !== undefined) {
        thread.docPath = meta.docPath;
      }
      thread.updatedAt = Date.now();
    }

    const normalized = normalizeMessage(msg);
    thread.messages.push(normalized);
    this._save();
    return deepClone(normalized);
  }

  updateMessage(docKey, msgId, patch) {
    const key = String(docKey || '');
    const thread = this._data.threads[key];
    if (!thread) return null;

    const index = thread.messages.findIndex((m) => m.id === msgId);
    if (index === -1) return null;

    const current = thread.messages[index];
    const resolvedPatch =
      typeof patch === 'function' ? patch(deepClone(current)) : patch;

    if (!resolvedPatch || typeof resolvedPatch !== 'object') {
      return deepClone(current);
    }

    const updated = {
      ...current,
      ...deepClone(resolvedPatch),
      id: current.id,
    };

    thread.messages[index] = updated;
    thread.updatedAt = Date.now();
    this._save();
    return deepClone(updated);
  }

  clearThread(docKey) {
    const key = String(docKey || '');
    if (this._data.threads[key]) {
      delete this._data.threads[key];
      this._save();
    }
    return { ok: true, docKey: key };
  }
}
