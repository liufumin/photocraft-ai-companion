import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, screen } from 'electron';

import { AcpManager } from './acp-manager.mjs';
import { discoverAgents, openAgentLogin } from './agent-discovery.mjs';
import { ChatStore } from './chat-store.mjs';
import { readCodexUsageAndModels } from './codex-usage.mjs';
import { listUserMcps } from './mcp-registry.mjs';
import { PhotoCraftBridge } from './photocraft-bridge.mjs';
import { buildSystemGuidance, buildTurnPrompt } from './prompt-context.mjs';
import { WindowDocker } from './window-docker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.dirname(__dirname);

function resolveAgentWorkingDir() {
  if (!app.isPackaged) return projectRoot;
  const dir = path.join(os.homedir(), 'Documents', 'ArtCraft', 'Agents', 'PhotoCraft');
  try {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return os.homedir();
  }
}

const agentWorkDir = resolveAgentWorkingDir();

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {WindowDocker | null} */
let windowDocker = null;

const chatStore = new ChatStore();
const pcBridge = new PhotoCraftBridge();
const acpManager = new AcpManager({ defaultCwd: agentWorkDir });
const systemGuidance = buildSystemGuidance();

/** @type {Record<'codex' | 'antigravity', any>} */
let agentsCache = {
  codex: {
    id: 'codex',
    name: 'Codex',
    recommended: true,
    installed: false,
    cliPath: null,
    version: null,
    signedIn: false,
    accountLabel: '检测中...',
    enabled: true,
    usage: null,
    usageLoading: true,
    models: [],
    currentModelId: null,
    reasoningConfigId: null,
    reasoningOptions: [],
    currentReasoning: null,
    userMcps: [],
    allowedExtraMcps: [],
    error: null,
  },
  antigravity: {
    id: 'antigravity',
    name: 'Google Antigravity',
    recommended: false,
    installed: false,
    cliPath: null,
    version: null,
    signedIn: false,
    accountLabel: '检测中...',
    enabled: true,
    usage: null,
    usageLoading: false,
    models: [],
    currentModelId: null,
    reasoningConfigId: null,
    reasoningOptions: [],
    currentReasoning: null,
    userMcps: [],
    allowedExtraMcps: [],
    error: null,
  },
};

/** Active generation map: docKey -> { messageId, agentId, text, thinking, toolCalls } */
const activeGenerations = new Map();

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function getThreadsRecord() {
  const list = chatStore.listThreads();
  /** @type {Record<string, any>} */
  const out = {};
  for (const t of list) {
    out[t.docKey] = chatStore.getThread(t.docKey);
  }
  return out;
}

function syncAgentSettingsIntoCache() {
  const settings = chatStore.getSettings();
  for (const id of /** @type {const} */ (['codex', 'antigravity'])) {
    agentsCache[id] = {
      ...agentsCache[id],
      enabled: settings.enabledAgents?.[id] !== false,
      allowedExtraMcps: Array.isArray(settings.allowedExtraMcps?.[id])
        ? [...settings.allowedExtraMcps[id]]
        : [],
    };
  }
}

function normalizeCodexModelsFromAppServer(appServerModels) {
  if (!Array.isArray(appServerModels)) return { models: [], reasoningOptions: [] };
  const models = appServerModels
    .filter((m) => m && m.id)
    .map((m) => ({
      id: String(m.id),
      name: String(m.name || m.id),
      ...(m.description ? { description: String(m.description) } : {}),
    }));
  const firstWithEfforts = appServerModels.find(
    (m) => Array.isArray(m?.supportedReasoningEfforts) && m.supportedReasoningEfforts.length > 0
  );
  const reasoningOptions = firstWithEfforts
    ? firstWithEfforts.supportedReasoningEfforts.map((eff) => ({
        id: String(eff),
        name: String(eff).replace(/^\w/, (c) => c.toUpperCase()),
      }))
    : [];
  return { models, reasoningOptions };
}

async function refreshAgents({ fresh = false, probe = false } = {}) {
  const settings = chatStore.getSettings();
  const discovered = await discoverAgents();

  for (const id of /** @type {const} */ (['codex', 'antigravity'])) {
    const d = discovered[id];
    const prev = agentsCache[id];
    const userMcps = listUserMcps(id);
    agentsCache[id] = {
      ...prev,
      ...d,
      enabled: settings.enabledAgents?.[id] !== false,
      userMcps,
      allowedExtraMcps: Array.isArray(settings.allowedExtraMcps?.[id])
        ? [...settings.allowedExtraMcps[id]]
        : [],
      usageLoading: id === 'codex' && d.installed && d.signedIn,
    };
  }
  sendToRenderer('agents:updated', { ...agentsCache });

  // Read Codex usage & models via `codex app-server`
  if (agentsCache.codex.installed && agentsCache.codex.cliPath) {
    try {
      const info = await readCodexUsageAndModels(agentsCache.codex.cliPath, { fresh });
      const { models: fallbackModels, reasoningOptions: fallbackReasoning } =
        normalizeCodexModelsFromAppServer(info?.models);
      const account = info?.account;
      const accountLabel =
        account?.email
          ? `${account.email}${account.planType ? ` (${account.planType})` : ''}`
          : account?.planType
            ? `ChatGPT (${account.planType})`
            : agentsCache.codex.accountLabel;

      agentsCache.codex = {
        ...agentsCache.codex,
        accountLabel,
        usage: info
          ? {
              plan: account?.planType ?? null,
              account: account
                ? { email: account.email || undefined, plan: account.planType || undefined }
                : undefined,
              windows: Array.isArray(info.windows) ? info.windows : [],
            }
          : null,
        usageLoading: false,
        models: agentsCache.codex.models.length > 0 ? agentsCache.codex.models : fallbackModels,
        currentModelId:
          agentsCache.codex.currentModelId ||
          settings.selectedModelByAgent?.codex ||
          fallbackModels[0]?.id ||
          null,
        reasoningOptions:
          agentsCache.codex.reasoningOptions.length > 0
            ? agentsCache.codex.reasoningOptions
            : fallbackReasoning,
      };
    } catch (err) {
      agentsCache.codex = {
        ...agentsCache.codex,
        usageLoading: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    sendToRenderer('agents:updated', { ...agentsCache });
  }

  if (probe) {
    await Promise.allSettled([
      agentsCache.codex.installed ? probeAgentModels('codex') : Promise.resolve(),
      agentsCache.antigravity.installed ? probeAgentModels('antigravity') : Promise.resolve(),
    ]);
  }

  return { ...agentsCache };
}

async function probeAgentModels(agentId) {
  const settings = chatStore.getSettings();
  const prev = agentsCache[agentId];
  if (!prev || !prev.installed) return prev;

  try {
    const res = await acpManager.probeModels(agentId, {
      cwd: agentWorkDir,
      guidance: systemGuidance,
      allowedExtraMcps: settings.allowedExtraMcps?.[agentId] || [],
    });
    agentsCache[agentId] = {
      ...agentsCache[agentId],
      signedIn: res.signedIn ?? agentsCache[agentId].signedIn,
      models: res.models?.length ? res.models : agentsCache[agentId].models,
      currentModelId:
        res.currentModelId ||
        settings.selectedModelByAgent?.[agentId] ||
        res.models?.[0]?.id ||
        agentsCache[agentId].currentModelId,
      reasoningConfigId: res.reasoningConfigId ?? agentsCache[agentId].reasoningConfigId,
      reasoningOptions: res.reasoningOptions?.length
        ? res.reasoningOptions
        : agentsCache[agentId].reasoningOptions,
      currentReasoning:
        res.currentReasoning ||
        settings.selectedReasoningByAgent?.[agentId] ||
        agentsCache[agentId].currentReasoning,
      error: res.error || null,
    };
  } catch (err) {
    agentsCache[agentId] = {
      ...agentsCache[agentId],
      error: err instanceof Error ? err.message : String(err),
    };
  }

  sendToRenderer('agents:updated', { ...agentsCache });
  return agentsCache[agentId];
}

// Forward ACP streaming events to renderer and update ChatStore
acpManager.on('stream', (ev) => {
  const active = activeGenerations.get(ev.docKey);
  if (ev.type === 'config_update' && ev.agentId && agentsCache[ev.agentId]) {
    const a = agentsCache[ev.agentId];
    agentsCache[ev.agentId] = {
      ...a,
      ...(ev.models?.length ? { models: ev.models } : {}),
      ...(ev.currentModelId ? { currentModelId: ev.currentModelId } : {}),
      ...(ev.reasoningConfigId ? { reasoningConfigId: ev.reasoningConfigId } : {}),
      ...(ev.reasoningOptions?.length ? { reasoningOptions: ev.reasoningOptions } : {}),
      ...(ev.currentReasoning ? { currentReasoning: ev.currentReasoning } : {}),
    };
    sendToRenderer('agents:updated', { ...agentsCache });
    return;
  }

  if (!active) return;

  if (ev.type === 'text_delta' && ev.text) {
    active.text += ev.text;
    sendToRenderer('chat:stream', {
      docKey: ev.docKey,
      messageId: active.messageId,
      type: 'text_delta',
      text: ev.text,
    });
  } else if (ev.type === 'thought_delta' && ev.text) {
    active.thinking += ev.text;
    sendToRenderer('chat:stream', {
      docKey: ev.docKey,
      messageId: active.messageId,
      type: 'thought_delta',
      text: ev.text,
    });
  } else if (ev.type === 'tool_call') {
    const tc = {
      toolCallId: ev.toolCallId,
      title: ev.title || 'Tool',
      kind: ev.kind,
      status: ev.status || 'in_progress',
      rawInput: ev.rawInput,
    };
    const idx = active.toolCalls.findIndex((x) => x.toolCallId === tc.toolCallId);
    if (idx >= 0) active.toolCalls[idx] = { ...active.toolCalls[idx], ...tc };
    else active.toolCalls.push(tc);
    sendToRenderer('chat:stream', {
      docKey: ev.docKey,
      messageId: active.messageId,
      type: 'tool_call',
      toolCall: tc,
    });
  } else if (ev.type === 'tool_call_update') {
    const idx = active.toolCalls.findIndex((x) => x.toolCallId === ev.toolCallId);
    const updated = {
      ...(idx >= 0 ? active.toolCalls[idx] : { toolCallId: ev.toolCallId, title: ev.title || 'Tool' }),
      ...(ev.title ? { title: ev.title } : {}),
      ...(ev.status ? { status: ev.status } : {}),
      ...(ev.rawOutput !== undefined ? { rawOutput: ev.rawOutput } : {}),
    };
    if (idx >= 0) active.toolCalls[idx] = updated;
    else active.toolCalls.push(updated);
    sendToRenderer('chat:stream', {
      docKey: ev.docKey,
      messageId: active.messageId,
      type: 'tool_call_update',
      toolCall: updated,
    });
  }
});

pcBridge.on('state', (state) => {
  sendToRenderer('pc:state', state);
});

function registerIpcHandlers() {
  ipcMain.handle('app:getInitialData', async () => {
    syncAgentSettingsIntoCache();
    return {
      pcState: pcBridge.getState(),
      agents: { ...agentsCache },
      settings: chatStore.getSettings(),
      threads: getThreadsRecord(),
    };
  });

  ipcMain.handle('pc:refresh', async () => pcBridge.refreshState());
  ipcMain.handle('pc:selectDoc', async (_e, index) => pcBridge.selectDocument(index));
  ipcMain.handle('pc:undo', async () => {
    const res = await pcBridge.undo();
    return res.state;
  });

  ipcMain.handle('pc:exportToDesktop', async () => {
    try {
      return await pcBridge.exportToDesktop();
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('pc:renderPreview', async () => {
    try {
      const res = await pcBridge.renderPreview();
      if (typeof res === 'string') {
        return { ok: true, dataUrl: res };
      }
      if (res?.dataUrl) {
        return { ok: true, dataUrl: res.dataUrl };
      }
      return { ok: false, error: res?.error || '无法获取预览图' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('agents:refresh', async (_e, opts) => {
    return refreshAgents({ fresh: Boolean(opts?.fresh), probe: true });
  });

  ipcMain.handle('agents:probeModels', async (_e, agentId) => {
    return probeAgentModels(agentId);
  });

  ipcMain.handle('agents:login', async (_e, agentId) => {
    try {
      await openAgentLogin(agentId);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('settings:update', async (_e, patch) => {
    const prev = chatStore.getSettings();
    const next = chatStore.updateSettings(patch);
    syncAgentSettingsIntoCache();

    // If extra MCP permissions changed for an agent, reset its active ACP sessions
    if (patch?.allowedExtraMcps) {
      for (const agentId of Object.keys(patch.allowedExtraMcps)) {
        if (
          JSON.stringify(prev.allowedExtraMcps?.[agentId]) !==
          JSON.stringify(next.allowedExtraMcps?.[agentId])
        ) {
          await acpManager.resetSession(agentId).catch(() => {});
        }
      }
    }

    sendToRenderer('agents:updated', { ...agentsCache });
    return next;
  });

  ipcMain.handle('dock:setMode', async (_e, mode) => {
    const valid = mode === 'left' || mode === 'right' || mode === 'float' ? mode : 'float';
    chatStore.updateSettings({ dockMode: valid });
    windowDocker?.setMode(valid);
    return valid;
  });

  ipcMain.handle('chat:stageAttachment', async (_e, payload) => {
    return pcBridge.stageAttachment(payload);
  });

  ipcMain.handle('chat:pickImageFile', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择参考图片',
      properties: ['openFile'],
      filters: [
        { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'jfif', 'tif', 'tiff', 'psd'] },
      ],
    });
    if (result.canceled || !result.filePaths?.[0]) return null;
    const filePath = result.filePaths[0];
    return pcBridge.stageAttachment({
      name: path.basename(filePath),
      filePath,
    });
  });

  ipcMain.handle('chat:sendMessage', async (_e, payload) => {
    const {
      docKey,
      docTitle,
      docPath,
      text,
      attachments = [],
      agentId,
      modelId,
      reasoning,
    } = payload;

    const settings = chatStore.getSettings();
    const meta = { title: docTitle || docKey, docPath: docPath || null };

    chatStore.appendMessage(docKey, meta, {
      id: randomUUID(),
      role: 'user',
      text,
      attachments,
      agentId,
      model: modelId || undefined,
      timestamp: Date.now(),
    });

    const assistantMsgId = randomUUID();
    chatStore.appendMessage(docKey, meta, {
      id: assistantMsgId,
      role: 'assistant',
      text: '',
      thinking: '',
      toolCalls: [],
      agentId,
      model: modelId || undefined,
      timestamp: Date.now(),
    });

    const genState = {
      messageId: assistantMsgId,
      agentId,
      text: '',
      thinking: '',
      toolCalls: [],
    };
    activeGenerations.set(docKey, genState);

    // Refresh PhotoCraft canvas state right before composing the prompt
    const pcState = await pcBridge.refreshState().catch(() => pcBridge.getState());
    const fullPrompt = buildTurnPrompt({ userText: text, pcState, attachments });

    // Execute prompt asynchronously so IPC returns messageId immediately
    (async () => {
      try {
        await acpManager.sendPrompt({
          agentId,
          docKey,
          text: fullPrompt,
          cwd: agentWorkDir,
          guidance: systemGuidance,
          allowedExtraMcps: settings.allowedExtraMcps?.[agentId] || [],
          modelId: modelId || settings.selectedModelByAgent?.[agentId] || undefined,
          reasoning: reasoning || settings.selectedReasoningByAgent?.[agentId] || undefined,
        });

        chatStore.updateMessage(docKey, assistantMsgId, {
          text: genState.text || '（已完成操作）',
          thinking: genState.thinking || undefined,
          toolCalls: genState.toolCalls,
        });
        sendToRenderer('chat:stream', {
          docKey,
          messageId: assistantMsgId,
          type: 'done',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        chatStore.updateMessage(docKey, assistantMsgId, {
          text: genState.text,
          thinking: genState.thinking || undefined,
          toolCalls: genState.toolCalls,
          error: message,
        });
        sendToRenderer('chat:stream', {
          docKey,
          messageId: assistantMsgId,
          type: 'error',
          error: message,
        });
      } finally {
        activeGenerations.delete(docKey);
        pcBridge.refreshState().catch(() => {});
      }
    })();

    return { ok: true, messageId: assistantMsgId };
  });

  ipcMain.handle('chat:cancel', async (_e, docKey) => {
    const active = activeGenerations.get(docKey);
    if (active) {
      await acpManager.cancelTurn(active.agentId, docKey).catch(() => {});
    }
  });

  ipcMain.handle('chat:clearThread', async (_e, docKey) => {
    chatStore.clearThread(docKey);
    await Promise.allSettled([
      acpManager.resetSession('codex', docKey),
      acpManager.resetSession('antigravity', docKey),
    ]);
  });
}

function createWindow() {
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 460;
  const height = Math.min(920, Math.max(680, workArea.height - 60));

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 380,
    minHeight: 560,
    x: workArea.x + workArea.width - width - 16,
    y: workArea.y + Math.floor((workArea.height - height) / 2),
    title: 'PhotoCraft AI',
    backgroundColor: '#141414',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(projectRoot, 'dist', 'index.html'));
  }

  const settings = chatStore.getSettings();
  windowDocker = new WindowDocker(mainWindow);
  windowDocker.setMode(settings.dockMode || 'right');
  windowDocker.start();

  mainWindow.on('closed', () => {
    windowDocker?.stop();
    windowDocker = null;
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  createWindow();

  // Start PhotoCraft bridge & discover/probe agents in background
  pcBridge.start().catch(() => {});
  refreshAgents({ fresh: true, probe: true }).catch(() => {});

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', async () => {
  windowDocker?.stop();
  pcBridge.stop();
  await acpManager.disposeAll().catch(() => {});
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
