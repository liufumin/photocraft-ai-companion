import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  ClientSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk';
import { findAntigravityCli, findCodexCli } from './agent-discovery.mjs';
import {
  buildCodexSessionConfig,
  DEFAULT_PHOTOCRAFT_MCP_CMD,
  hasAntigravityPhotoCraftMcp,
} from './mcp-registry.mjs';

const require = createRequire(import.meta.url);

function resolveCodexAcpBin() {
  const pkgJsonPath = require.resolve('@agentclientprotocol/codex-acp/package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  let binRel = '';
  if (typeof pkg.bin === 'string') {
    binRel = pkg.bin;
  } else if (pkg.bin && typeof pkg.bin === 'object') {
    binRel = pkg.bin['codex-acp'] || Object.values(pkg.bin)[0] || '';
  }
  if (!binRel) {
    binRel = pkg.main || 'dist/index.js';
  }
  return path.resolve(path.dirname(pkgJsonPath), binRel);
}

function ensureCodexUtf8Wrapper() {
  const wrapperDir = path.join(os.tmpdir(), 'photocraft-ai-codex');
  fs.mkdirSync(wrapperDir, { recursive: true });
  const wrapperPath = path.join(wrapperDir, 'codex-utf8.cmd');
  const content = [
    '@echo off',
    'chcp 65001 >nul',
    '"%PHOTOCRAFT_CODEX_EXE%" %*',
    '',
  ].join('\r\n');
  try {
    const existing = fs.existsSync(wrapperPath) ? fs.readFileSync(wrapperPath, 'utf8') : '';
    if (existing !== content) {
      fs.writeFileSync(wrapperPath, content, 'utf8');
    }
  } catch {
    fs.writeFileSync(wrapperPath, content, 'utf8');
  }
  return wrapperPath;
}

function flattenSelectOptions(options) {
  if (!Array.isArray(options)) return [];
  const flat = [];
  for (const item of options) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const sub of item.options) {
        if (sub && typeof sub === 'object' && sub.value !== undefined) {
          flat.push(sub);
        }
      }
    } else if (item.value !== undefined) {
      flat.push(item);
    }
  }
  return flat;
}

function extractConfigSummary(sessionRes, prev = null) {
  const configOptions = Array.isArray(sessionRes?.configOptions)
    ? sessionRes.configOptions
    : prev?.configOptions || [];

  const modelOption = configOptions.find(
    (opt) => opt && (opt.category === 'model' || opt.id === 'model')
  );

  const reasoningOption = configOptions.find(
    (opt) =>
      opt
      && (opt.category === 'thought_level'
        || opt.category === 'reasoning_effort'
        || opt.id === 'thought_level'
        || opt.id === 'reasoning_effort'
        || opt.id === 'reasoning')
  );

  let models = [];
  let currentModelId = null;
  let modelConfigId = null;

  const modelOptChoices = modelOption ? flattenSelectOptions(modelOption.options) : [];
  if (modelOption && modelOptChoices.length > 0) {
    modelConfigId = modelOption.id;
    models = modelOptChoices.map((o) => ({
      id: String(o.value),
      name: String(o.name || o.value),
      ...(o.description ? { description: String(o.description) } : {}),
    }));
    currentModelId = modelOption.currentValue != null
      ? String(modelOption.currentValue)
      : (models[0]?.id ?? null);
  } else if (Array.isArray(sessionRes?.models?.availableModels)) {
    models = sessionRes.models.availableModels
      .filter((m) => m && (m.modelId || m.id))
      .map((m) => ({
        id: String(m.modelId || m.id),
        name: String(m.name || m.modelId || m.id),
        ...(m.description ? { description: String(m.description) } : {}),
      }));
    currentModelId = sessionRes.models.currentModelId != null
      ? String(sessionRes.models.currentModelId)
      : (models[0]?.id ?? null);
  } else if (prev) {
    models = prev.models || [];
    currentModelId = prev.currentModelId ?? null;
    modelConfigId = prev.modelConfigId ?? null;
  }

  let reasoningConfigId = null;
  let reasoningOptions = [];
  let currentReasoning = null;

  if (reasoningOption) {
    reasoningConfigId = reasoningOption.id;
    reasoningOptions = flattenSelectOptions(reasoningOption.options).map((o) => ({
      id: String(o.value),
      name: String(o.name || o.value),
    }));
    currentReasoning = reasoningOption.currentValue != null
      ? String(reasoningOption.currentValue)
      : (reasoningOptions[0]?.id ?? null);
  }

  return {
    models,
    currentModelId,
    modelConfigId,
    reasoningConfigId,
    reasoningOptions,
    currentReasoning,
    configOptions,
  };
}

function choosePermissionOption(options) {
  if (!Array.isArray(options) || options.length === 0) return null;

  const byKind = (kind) => options.find((opt) => opt && opt.kind === kind);
  return (
    byKind('allow_always')
    || byKind('allow_once')
    || options.find((opt) => typeof opt?.kind === 'string' && opt.kind.startsWith('allow'))
    || options.find((opt) => /allow|approve|accept/i.test(`${opt?.optionId || ''} ${opt?.name || ''}`))
    || options[0]
  );
}

function extractTextFromContentBlock(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (content.type === 'text' && typeof content.text === 'string') {
    return content.text;
  }
  if (Array.isArray(content)) {
    return content.map(extractTextFromContentBlock).join('');
  }
  return '';
}

function isAuthRequiredError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  const code = err?.code;
  return (
    code === -32000
    || msg.includes('auth_required')
    || msg.includes('authentication required')
    || msg.includes('not logged in')
    || msg.includes('unauthenticated')
    || msg.includes('please log in')
    || msg.includes('login required')
  );
}

function normalizeAllowedKey(allowedExtraMcps) {
  return (Array.isArray(allowedExtraMcps) ? allowedExtraMcps : [])
    .map((x) => String(x || '').trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(',');
}

function killProcessSafe(child) {
  if (!child || child.killed) return;
  try {
    child.stdin?.end();
  } catch {
    // ignore
  }
  try {
    child.kill();
  } catch {
    // ignore
  }
}

export class AcpManager extends EventEmitter {
  constructor({ photocraftMcpCmd = DEFAULT_PHOTOCRAFT_MCP_CMD, defaultCwd = process.cwd() } = {}) {
    super();
    this.photocraftMcpCmd = photocraftMcpCmd;
    this.defaultCwd = defaultCwd;
    this.sessions = new Map();
    this.modelCache = new Map();
    this.preferredModel = new Map();
    this.preferredReasoning = new Map();
  }

  _sessionKey(agentId, docKey) {
    return `${agentId}:${docKey || 'default'}`;
  }

  _buildClientHandlers(sessionRef) {
    return {
      requestPermission: async (params) => {
        const chosen = choosePermissionOption(params?.options);
        if (!chosen || !chosen.optionId) {
          return { outcome: { outcome: 'cancelled' } };
        }
        return {
          outcome: {
            outcome: 'selected',
            optionId: chosen.optionId,
          },
        };
      },

      sessionUpdate: async (params) => {
        const update = params?.update ?? params;
        if (!update || typeof update !== 'object') return;
        const docKey = sessionRef.docKey;
        const kind = update.sessionUpdate;

        if (kind === 'agent_message_chunk') {
          const text = extractTextFromContentBlock(update.content);
          if (text) {
            this.emit('stream', { docKey, type: 'text_delta', text });
          }
          return;
        }

        if (kind === 'agent_thought_chunk') {
          const text = extractTextFromContentBlock(update.content);
          if (text) {
            this.emit('stream', { docKey, type: 'thought_delta', text });
          }
          return;
        }

        if (kind === 'tool_call') {
          this.emit('stream', {
            docKey,
            type: 'tool_call',
            toolCallId: update.toolCallId,
            title: update.title || update.name || 'Tool call',
            kind: update.kind || 'other',
            status: update.status || 'pending',
            rawInput: update.rawInput ?? null,
          });
          return;
        }

        if (kind === 'tool_call_update') {
          this.emit('stream', {
            docKey,
            type: 'tool_call_update',
            toolCallId: update.toolCallId,
            ...(update.title !== undefined && update.title !== null ? { title: update.title } : {}),
            ...(update.status !== undefined && update.status !== null ? { status: update.status } : {}),
            rawOutput: update.rawOutput !== undefined ? update.rawOutput : update.content,
          });
          return;
        }

        if (kind === 'config_option_update') {
          const summary = extractConfigSummary(
            { configOptions: update.configOptions },
            sessionRef
          );
          Object.assign(sessionRef, summary);
          this.emit('stream', {
            docKey,
            type: 'config_update',
            models: summary.models,
            configOptions: summary.configOptions,
          });
        }
      },
    };
  }

  async _spawnAgentConnection({ agentId, docKey, cwd, guidance, allowedExtraMcps }) {
    const workingDir = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : path.resolve(this.defaultCwd);
    let child;

    if (agentId === 'codex') {
      const codexCli = await findCodexCli();
      if (!codexCli?.path) {
        throw new Error('未检测到 Codex CLI，请先安装 Codex。');
      }
      const codexAcpBin = resolveCodexAcpBin();
      const utf8Wrapper = ensureCodexUtf8Wrapper();
      const codexConfig = buildCodexSessionConfig({
        guidance,
        allowedExtraMcps,
        photocraftMcpCmd: this.photocraftMcpCmd,
      });

      child = spawn(process.execPath, [codexAcpBin], {
        cwd: workingDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          PHOTOCRAFT_CODEX_EXE: codexCli.path,
          CODEX_PATH: utf8Wrapper,
          CODEX_CONFIG: JSON.stringify(codexConfig),
        },
      });
    } else if (agentId === 'antigravity') {
      const agyCli = await findAntigravityCli();
      if (!agyCli?.path) {
        throw new Error('未检测到 Google Antigravity CLI (agy.exe)，请先安装 Antigravity。');
      }
      child = spawn(agyCli.path, ['acp'], {
        cwd: workingDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env },
      });
    } else {
      throw new Error(`未知的 Agent: ${String(agentId)}`);
    }

    const sessionRef = {
      agentId,
      docKey,
      cwd: workingDir,
      guidance: guidance || '',
      allowedKey: normalizeAllowedKey(allowedExtraMcps),
      child,
      conn: null,
      sessionId: null,
      models: [],
      currentModelId: null,
      modelConfigId: null,
      reasoningConfigId: null,
      reasoningOptions: [],
      currentReasoning: null,
      configOptions: [],
      guidanceAppliedInMeta: agentId === 'codex',
      firstTurnSent: false,
      closed: false,
      stderrTail: '',
    };

    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      sessionRef.stderrTail = (sessionRef.stderrTail + text).slice(-4000);
    });

    child.on('exit', () => {
      sessionRef.closed = true;
    });

    child.on('error', () => {
      sessionRef.closed = true;
    });

    const writable = Writable.toWeb(child.stdin);
    const readable = Readable.toWeb(child.stdout);
    const stream = ndJsonStream(writable, readable);
    const conn = new ClientSideConnection(
      () => this._buildClientHandlers(sessionRef),
      stream
    );
    sessionRef.conn = conn;

    conn.signal.addEventListener('abort', () => {
      sessionRef.closed = true;
    });

    try {
      const initRes = await conn.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: {
          name: 'photocraft-ai-companion',
          title: 'PhotoCraft AI',
          version: '0.1.0',
        },
      });

      const mcpServers = [];
      if (agentId === 'antigravity' && this.photocraftMcpCmd && !hasAntigravityPhotoCraftMcp()) {
        mcpServers.push({
          name: 'photocraft',
          command: this.photocraftMcpCmd,
          args: [],
          env: [],
        });
      }

      const newSessionParams = {
        cwd: workingDir,
        mcpServers,
      };

      const agySupportsSystemPromptAppend = Boolean(
        agentId === 'antigravity'
        && guidance
        && initRes?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append
      );

      let newSessionRes;
      if (agySupportsSystemPromptAppend) {
        try {
          newSessionRes = await conn.newSession({
            ...newSessionParams,
            _meta: { systemPrompt: { append: guidance } },
          });
          sessionRef.guidanceAppliedInMeta = true;
        } catch {
          newSessionRes = await conn.newSession(newSessionParams);
          sessionRef.guidanceAppliedInMeta = false;
        }
      } else {
        newSessionRes = await conn.newSession(newSessionParams);
      }

      sessionRef.sessionId = newSessionRes.sessionId;
      const summary = extractConfigSummary(newSessionRes);
      Object.assign(sessionRef, summary);

      return sessionRef;
    } catch (err) {
      sessionRef.closed = true;
      killProcessSafe(child);
      throw err;
    }
  }

  async _applyModelToSession(session, modelId) {
    if (!modelId || session.closed) return;
    if (session.currentModelId === modelId) return;

    let res = null;
    if (session.modelConfigId) {
      res = await session.conn.setSessionConfigOption({
        sessionId: session.sessionId,
        configId: session.modelConfigId,
        value: modelId,
      });
    } else {
      try {
        res = await session.conn.request('session/set_model', {
          sessionId: session.sessionId,
          modelId,
        });
      } catch {
        res = await session.conn.setSessionConfigOption({
          sessionId: session.sessionId,
          configId: 'model',
          value: modelId,
        });
      }
    }

    if (res && Array.isArray(res.configOptions)) {
      const summary = extractConfigSummary(res, session);
      Object.assign(session, summary);
      this.emit('stream', {
        docKey: session.docKey,
        type: 'config_update',
        models: summary.models,
        configOptions: summary.configOptions,
      });
    } else {
      session.currentModelId = modelId;
    }
  }

  async _applyReasoningToSession(session, value) {
    if (!value || session.closed || !session.reasoningConfigId) return;
    if (session.currentReasoning === value) return;

    const validIds = new Set(session.reasoningOptions.map((o) => o.id));
    if (validIds.size > 0 && !validIds.has(value)) return;

    const res = await session.conn.setSessionConfigOption({
      sessionId: session.sessionId,
      configId: session.reasoningConfigId,
      value,
    });

    if (res && Array.isArray(res.configOptions)) {
      const summary = extractConfigSummary(res, session);
      Object.assign(session, summary);
      this.emit('stream', {
        docKey: session.docKey,
        type: 'config_update',
        models: summary.models,
        configOptions: summary.configOptions,
      });
    } else {
      session.currentReasoning = value;
    }
  }

  async _ensureSession({ agentId, docKey, cwd, guidance, allowedExtraMcps }) {
    const key = this._sessionKey(agentId, docKey);
    const desiredAllowedKey = normalizeAllowedKey(allowedExtraMcps);
    const existing = this.sessions.get(key);

    if (existing && !existing.closed && !existing.conn?.signal?.aborted) {
      const configChanged = agentId === 'codex' && existing.allowedKey !== desiredAllowedKey;
      if (!configChanged) {
        return existing;
      }
      await this.resetSession(agentId, docKey);
    }

    const session = await this._spawnAgentConnection({
      agentId,
      docKey,
      cwd,
      guidance,
      allowedExtraMcps,
    });
    this.sessions.set(key, session);
    return session;
  }

  /**
   * Probe an ACP agent to discover its live model list and reasoning options.
   */
  async probeModels(agentId, { cwd, guidance, allowedExtraMcps } = {}) {
    // Reuse an already-live session for this agent if available to avoid an extra spawn.
    for (const session of this.sessions.values()) {
      if (session.agentId === agentId && !session.closed && !session.conn?.signal?.aborted) {
        const result = {
          signedIn: true,
          models: session.models,
          currentModelId: session.currentModelId,
          reasoningConfigId: session.reasoningConfigId,
          reasoningOptions: session.reasoningOptions,
          currentReasoning: session.currentReasoning,
        };
        this.modelCache.set(agentId, result);
        return result;
      }
    }

    let probeSession = null;
    try {
      probeSession = await this._spawnAgentConnection({
        agentId,
        docKey: '__probe__',
        cwd,
        guidance,
        allowedExtraMcps,
      });

      const result = {
        signedIn: true,
        models: probeSession.models,
        currentModelId: probeSession.currentModelId,
        reasoningConfigId: probeSession.reasoningConfigId,
        reasoningOptions: probeSession.reasoningOptions,
        currentReasoning: probeSession.currentReasoning,
      };
      this.modelCache.set(agentId, result);
      return result;
    } catch (err) {
      if (isAuthRequiredError(err)) {
        return {
          signedIn: false,
          models: [],
          currentModelId: null,
          reasoningConfigId: null,
          reasoningOptions: [],
          currentReasoning: null,
          error: err?.message || '需要登录',
        };
      }
      throw err;
    } finally {
      if (probeSession) {
        probeSession.closed = true;
        killProcessSafe(probeSession.child);
      }
    }
  }

  /**
   * Set the active model for a session (or store preference for the next session).
   */
  async setModel(agentId, docKey, modelId) {
    const key = this._sessionKey(agentId, docKey);
    if (modelId) {
      this.preferredModel.set(key, modelId);
      this.preferredModel.set(agentId, modelId);
    }
    const session = this.sessions.get(key);
    if (session && !session.closed) {
      await this._applyModelToSession(session, modelId);
    }
  }

  /**
   * Set the reasoning / thinking effort option for a session (or store preference).
   */
  async setReasoning(agentId, docKey, value) {
    const key = this._sessionKey(agentId, docKey);
    if (value) {
      this.preferredReasoning.set(key, value);
      this.preferredReasoning.set(agentId, value);
    }
    const session = this.sessions.get(key);
    if (session && !session.closed) {
      await this._applyReasoningToSession(session, value);
    }
  }

  /**
   * Send a user prompt to the specified agent/document session.
   */
  async sendPrompt({
    agentId,
    docKey,
    text,
    cwd,
    guidance,
    allowedExtraMcps,
    modelId,
    reasoning,
  }) {
    const key = this._sessionKey(agentId, docKey);
    const session = await this._ensureSession({
      agentId,
      docKey,
      cwd,
      guidance,
      allowedExtraMcps,
    });

    const targetModel = modelId
      || this.preferredModel.get(key)
      || this.preferredModel.get(agentId)
      || null;
    if (targetModel && targetModel !== session.currentModelId) {
      await this._applyModelToSession(session, targetModel);
    }

    const targetReasoning = reasoning
      || this.preferredReasoning.get(key)
      || this.preferredReasoning.get(agentId)
      || null;
    if (targetReasoning && targetReasoning !== session.currentReasoning) {
      await this._applyReasoningToSession(session, targetReasoning);
    }

    let promptText = String(text || '');
    if (!session.firstTurnSent && !session.guidanceAppliedInMeta && guidance && String(guidance).trim()) {
      promptText = `[System Guidance]\n${String(guidance).trim()}\n\n[User Request]\n${promptText}`;
    }
    session.firstTurnSent = true;

    return session.conn.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: 'text', text: promptText }],
    });
  }

  /**
   * Cancel an in-progress turn. If `agentId` is omitted, cancels all active sessions for `docKey`.
   */
  async cancelTurn(agentId, docKey) {
    if (agentId) {
      const session = this.sessions.get(this._sessionKey(agentId, docKey));
      if (session && !session.closed && session.sessionId) {
        await session.conn.cancel({ sessionId: session.sessionId }).catch(() => {});
      }
      return;
    }

    const tasks = [];
    for (const session of this.sessions.values()) {
      if (session.docKey === docKey && !session.closed && session.sessionId) {
        tasks.push(session.conn.cancel({ sessionId: session.sessionId }).catch(() => {}));
      }
    }
    await Promise.all(tasks);
  }

  /**
   * Reset and tear down a session. If `agentId` is omitted, resets all sessions for `docKey`.
   */
  async resetSession(agentId, docKey) {
    const keysToDelete = [];
    if (agentId) {
      keysToDelete.push(this._sessionKey(agentId, docKey));
    } else {
      for (const [k, session] of this.sessions.entries()) {
        if (session.docKey === docKey) {
          keysToDelete.push(k);
        }
      }
    }

    for (const key of keysToDelete) {
      const session = this.sessions.get(key);
      this.sessions.delete(key);
      if (session) {
        session.closed = true;
        if (session.sessionId && session.conn && !session.conn.signal.aborted) {
          await session.conn.closeSession?.({ sessionId: session.sessionId }).catch(() => {});
        }
        killProcessSafe(session.child);
      }
    }
  }

  /**
   * Dispose all live ACP sessions and terminate child processes.
   */
  async disposeAll() {
    const all = Array.from(this.sessions.values());
    this.sessions.clear();
    for (const session of all) {
      session.closed = true;
      killProcessSafe(session.child);
    }
  }
}
