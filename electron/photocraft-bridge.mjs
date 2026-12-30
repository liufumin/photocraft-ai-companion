import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_CLI_PATH = 'G:\\gitky\\photocraft\\rj\\photocraft-cli.exe';
const POLL_INTERVAL_MS = 2000;
const RPC_TIMEOUT_MS = 15000;
const LONG_RPC_TIMEOUT_MS = 35000;

function getDefaultConnectionFile() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Photocraft', 'agent-connection.json');
}

function getDefaultAutomationRoot() {
  return path.join(os.homedir(), 'Documents', 'ArtCraft', 'Agents', 'PhotoCraft');
}

function sanitizeFileName(rawName, fallback = 'file') {
  const base = String(rawName || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '');
  return base || fallback;
}

function toPosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

function mimeFromExt(ext) {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.bmp':
      return 'image/bmp';
    case '.svg':
      return 'image/svg+xml';
    default:
      return null;
  }
}

function extFromMime(mime) {
  switch (String(mime || '').toLowerCase()) {
    case 'image/png':
      return '.png';
    case 'image/jpeg':
    case 'image/jpg':
      return '.jpg';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'image/bmp':
      return '.bmp';
    case 'image/svg+xml':
      return '.svg';
    default:
      return '.png';
  }
}

function normalizeLayers(rawLayers, acc = []) {
  if (!Array.isArray(rawLayers)) return acc;
  for (const layer of rawLayers) {
    if (!layer || typeof layer !== 'object') continue;
    acc.push({
      id: typeof layer.id === 'number' ? layer.id : Number(layer.id ?? 0),
      name: String(layer.name ?? ''),
      kind: String(layer.kind ?? layer.type ?? 'Pixel'),
      visible: layer.visible !== undefined ? Boolean(layer.visible) : true,
      opacity: typeof layer.opacity === 'number' ? layer.opacity : 1,
      blend: String(layer.blend ?? layer.blendMode ?? 'Normal'),
      selected: Boolean(layer.selected),
    });
    if (Array.isArray(layer.children) && layer.children.length > 0) {
      normalizeLayers(layer.children, acc);
    }
  }
  return acc;
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function resolveDesktopDir() {
  const candidates = [
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Desktop') : null,
    path.join(os.homedir(), 'Desktop'),
    process.env.OneDrive ? path.join(process.env.OneDrive, 'Desktop') : null,
    'C:\\Users\\root\\Desktop',
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // Try next candidate
    }
  }
  return candidates[0] || path.join(os.homedir(), 'Desktop');
}

function extractTextFromMcpResult(result) {
  if (!result || !Array.isArray(result.content)) return '';
  return result.content
    .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('\n')
    .trim();
}

function parseJsonFromMcpResult(result) {
  const text = extractTextFromMcpResult(result);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text };
  }
}

export class PhotoCraftBridge extends EventEmitter {
  constructor({ cliPath, connectionFile, uploadDir } = {}) {
    super();
    this.cliPath = cliPath || DEFAULT_CLI_PATH;
    this.connectionFile = connectionFile || getDefaultConnectionFile();
    this.automationRoot = getDefaultAutomationRoot();
    this.uploadDir = uploadDir || path.join(this.automationRoot, '_companion_uploads');
    this.exportDir = path.join(this.automationRoot, '_companion_exports');

    this._running = false;
    this._pollTimer = null;
    this._pollInFlight = false;
    this._watcher = null;
    this._watchDebounce = null;

    this._child = null;
    this._stdoutBuf = '';
    this._stderrTail = '';
    this._nextRpcId = 1;
    this._pending = new Map();
    this._connectedSig = null;
    this._connMeta = null;
    this._serverVersion = null;
    this._connectPromise = null;

    this._state = {
      connected: false,
      documents: [],
      activeIndex: null,
      activeDoc: null,
    };
    this._lastStateJson = JSON.stringify(this._state);
  }

  getState() {
    return cloneState(this._state);
  }

  async start() {
    if (this._running) return;
    this._running = true;
    this._setupWatcher();
    this._schedulePoll(0);
  }

  stop() {
    this._running = false;
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._watchDebounce) {
      clearTimeout(this._watchDebounce);
      this._watchDebounce = null;
    }
    if (this._watcher) {
      try {
        this._watcher.close();
      } catch {
        // Ignore close errors
      }
      this._watcher = null;
    }
    this._teardownClient('Bridge stopped');
  }

  _setupWatcher() {
    if (this._watcher) {
      try {
        this._watcher.close();
      } catch {
        // Ignore
      }
      this._watcher = null;
    }

    const dir = path.dirname(this.connectionFile);
    const targetName = path.basename(this.connectionFile).toLowerCase();
    if (!fs.existsSync(dir)) return;

    try {
      this._watcher = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
        if (!this._running) return;
        if (filename && String(filename).toLowerCase() !== targetName) return;
        if (this._watchDebounce) clearTimeout(this._watchDebounce);
        this._watchDebounce = setTimeout(() => {
          this._watchDebounce = null;
          if (this._running) {
            this._runPollTick().catch(() => {});
          }
        }, 250);
      });
      this._watcher.on('error', () => {
        // Silently recover on poll loop
      });
    } catch {
      // Directory watching is optional; 2000ms polling still handles updates
    }
  }

  _schedulePoll(delayMs = POLL_INTERVAL_MS) {
    if (!this._running) return;
    if (this._pollTimer) clearTimeout(this._pollTimer);
    this._pollTimer = setTimeout(async () => {
      this._pollTimer = null;
      if (!this._running) return;
      try {
        await this._runPollTick();
      } catch {
        // Handled internally via state updates
      }
      if (this._running) {
        if (!this._watcher && fs.existsSync(path.dirname(this.connectionFile))) {
          this._setupWatcher();
        }
        this._schedulePoll(POLL_INTERVAL_MS);
      }
    }, delayMs);
  }

  async _runPollTick() {
    if (this._pollInFlight) return;
    this._pollInFlight = true;
    try {
      await this.refreshState();
    } finally {
      this._pollInFlight = false;
    }
  }

  async _readConnectionMeta() {
    let raw;
    try {
      raw = await fsp.readFile(this.connectionFile, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        throw new Error(
          `PhotoCraft agent-connection.json not found at ${this.connectionFile}. Start PhotoCraft with "Let Agents Connect" enabled.`
        );
      }
      throw new Error(`Failed to read ${this.connectionFile}: ${err?.message || String(err)}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Invalid JSON in agent-connection.json: ${err?.message || String(err)}`);
    }

    const port = Number(parsed?.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error('Invalid or missing port in agent-connection.json');
    }

    const tokenFile =
      typeof parsed.tokenFile === 'string' && parsed.tokenFile.trim()
        ? parsed.tokenFile.trim()
        : path.join(path.dirname(this.connectionFile), 'agent-control.token');

    return {
      version: parsed.version ?? 1,
      pid: typeof parsed.pid === 'number' ? parsed.pid : undefined,
      port,
      tokenFile,
      app: typeof parsed.app === 'string' ? parsed.app : undefined,
      sig: `${parsed.pid ?? ''}:${port}:${tokenFile}`,
    };
  }

  _teardownClient(reason = 'Disconnected') {
    const child = this._child;
    this._child = null;
    this._connectedSig = null;
    this._stdoutBuf = '';
    this._stderrTail = '';

    for (const [, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this._pending.clear();

    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
    }
  }

  async _ensureConnected() {
    const meta = await this._readConnectionMeta();
    this._connMeta = meta;

    if (
      this._child &&
      !this._child.killed &&
      this._child.exitCode === null &&
      this._connectedSig === meta.sig
    ) {
      return;
    }

    if (this._connectPromise) {
      return this._connectPromise;
    }

    this._connectPromise = (async () => {
      this._teardownClient('Reconnecting to PhotoCraft');

      if (!fs.existsSync(this.cliPath)) {
        throw new Error(`PhotoCraft CLI not found at ${this.cliPath}`);
      }

      const args = [
        'mcp',
        '--bridge',
        `127.0.0.1:${meta.port}`,
        '--control-token-file',
        meta.tokenFile,
      ];

      const child = spawn(this.cliPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      this._child = child;
      this._connectedSig = meta.sig;
      this._stdoutBuf = '';
      this._stderrTail = '';

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => this._onStdoutData(child, chunk));

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        this._stderrTail = (this._stderrTail + chunk).slice(-2000);
      });

      child.on('error', (err) => {
        if (this._child === child) {
          this._teardownClient(`PhotoCraft MCP spawn error: ${err.message}`);
        }
      });

      child.on('exit', (code, signal) => {
        if (this._child === child) {
          const detail = this._stderrTail.trim();
          const msg = detail
            ? `PhotoCraft MCP exited (${code ?? signal}): ${detail}`
            : `PhotoCraft MCP exited (${code ?? signal})`;
          this._teardownClient(msg);
        }
      });

      try {
        const initRes = await this._sendRpc(
          'initialize',
          {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'photocraft-ai-companion', version: '0.1.0' },
          },
          RPC_TIMEOUT_MS
        );

        this._serverVersion = initRes?.serverInfo?.version || null;
        this._sendNotification('notifications/initialized', {});
      } catch (err) {
        this._teardownClient(err?.message || 'MCP initialization failed');
        throw err;
      }
    })();

    try {
      await this._connectPromise;
    } finally {
      this._connectPromise = null;
    }
  }

  _onStdoutData(child, chunk) {
    if (this._child !== child) return;
    this._stdoutBuf += chunk;

    let idx;
    while ((idx = this._stdoutBuf.indexOf('\n')) !== -1) {
      const line = this._stdoutBuf.slice(0, idx).trim();
      this._stdoutBuf = this._stdoutBuf.slice(idx + 1);
      if (!line) continue;

      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }

      if (msg && msg.id !== undefined && msg.id !== null) {
        const pending = this._pending.get(msg.id);
        if (pending) {
          this._pending.delete(msg.id);
          clearTimeout(pending.timer);
          if (msg.error) {
            pending.reject(
              new Error(msg.error.message || JSON.stringify(msg.error))
            );
          } else {
            pending.resolve(msg.result);
          }
        }
      }
    }
  }

  _sendNotification(method, params = {}) {
    if (!this._child || !this._child.stdin || this._child.stdin.destroyed) return;
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';
    try {
      this._child.stdin.write(payload);
    } catch {
      // Ignore notification write errors; subsequent RPCs will surface disconnect
    }
  }

  _sendRpc(method, params = {}, timeoutMs = RPC_TIMEOUT_MS) {
    if (!this._child || !this._child.stdin || this._child.stdin.destroyed) {
      return Promise.reject(new Error('PhotoCraft MCP client is not connected'));
    }

    const id = this._nextRpcId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`PhotoCraft MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this._pending.set(id, { resolve, reject, timer });

      try {
        this._child.stdin.write(payload, (err) => {
          if (err && this._pending.has(id)) {
            this._pending.delete(id);
            clearTimeout(timer);
            reject(err);
          }
        });
      } catch (err) {
        this._pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async callTool(name, args = {}, timeoutMs = RPC_TIMEOUT_MS) {
    await this._ensureConnected();
    const result = await this._sendRpc(
      'tools/call',
      { name, arguments: args ?? {} },
      timeoutMs
    );
    if (result?.isError) {
      const errText = extractTextFromMcpResult(result) || `Tool ${name} returned an error`;
      throw new Error(errText);
    }
    return result;
  }

  _updateState(nextState) {
    const serialized = JSON.stringify(nextState);
    this._state = nextState;
    if (serialized !== this._lastStateJson) {
      this._lastStateJson = serialized;
      this.emit('state', cloneState(nextState));
    }
    return cloneState(nextState);
  }

  async refreshState() {
    try {
      await this._ensureConnected();
    } catch (err) {
      return this._updateState({
        connected: false,
        error: err?.message || String(err),
        documents: [],
        activeIndex: null,
        activeDoc: null,
      });
    }

    let sessionData;
    try {
      const sessionRes = await this.callTool('session_list', {});
      sessionData = parseJsonFromMcpResult(sessionRes) || {};
    } catch (err) {
      const msg = err?.message || String(err);
      if (/cannot connect|10061|econnrefused|not connected|exited|timed out/i.test(msg)) {
        this._teardownClient(msg);
      }
      return this._updateState({
        connected: false,
        error: msg,
        appVersion: this._connMeta?.app || this._serverVersion || undefined,
        port: this._connMeta?.port,
        pid: this._connMeta?.pid,
        documents: [],
        activeIndex: null,
        activeDoc: null,
      });
    }

    const sessionObj =
      sessionData?.session && typeof sessionData.session === 'object'
        ? sessionData.session
        : sessionData;

    const rawDocs = Array.isArray(sessionObj?.documents)
      ? sessionObj.documents
      : Array.isArray(sessionData?.documents)
        ? sessionData.documents
        : [];
    const documents = rawDocs.map((d, i) => ({
      index: typeof d?.index === 'number' ? d.index : i,
      name: String(d?.name ?? `Document ${i + 1}`),
      path: d?.path ?? null,
      width: Number(d?.width ?? 0),
      height: Number(d?.height ?? 0),
      dirty: Boolean(d?.dirty),
    }));

    const inlineDoc =
      sessionData?.document && typeof sessionData.document === 'object' && !sessionData.document.rawText
        ? sessionData.document
        : null;

    const activeIndex =
      typeof sessionObj?.active === 'number'
        ? sessionObj.active
        : typeof sessionObj?.activeIndex === 'number'
          ? sessionObj.activeIndex
          : typeof sessionData?.active === 'number'
            ? sessionData.active
            : typeof sessionData?.activeIndex === 'number'
              ? sessionData.activeIndex
              : documents.length > 0 && inlineDoc
                ? documents[0].index
                : null;

    let activeDoc = null;
    if ((documents.length > 0 && activeIndex !== null) || inlineDoc) {
      const activeSummary =
        activeIndex !== null
          ? documents.find((d) => d.index === activeIndex) || documents[activeIndex] || null
          : documents[0] || null;
      let doc = inlineDoc;
      if (!doc || !Array.isArray(doc.layers)) {
        try {
          const inspectRes = await this.callTool('doc_inspect', {});
          const inspected = parseJsonFromMcpResult(inspectRes);
          if (inspected && typeof inspected === 'object' && !inspected.rawText) {
            doc = inspected;
          }
        } catch {
          // Document might have just closed or switched; keep inlineDoc fallback if available
        }
      }
      if (doc && typeof doc === 'object' && !doc.rawText) {
        activeDoc = {
          name: String(doc.name ?? activeSummary?.name ?? 'Untitled'),
          path: doc.path ?? activeSummary?.path ?? null,
          width: Number(doc.width ?? activeSummary?.width ?? 0),
          height: Number(doc.height ?? activeSummary?.height ?? 0),
          depth: Number(doc.depth ?? 8),
          mode: String(doc.mode ?? 'Rgb'),
          activeLayer: typeof doc.activeLayer === 'number' ? doc.activeLayer : null,
          hasSelection: Boolean(doc.hasSelection),
          canUndo: Boolean(doc.canUndo),
          canRedo: Boolean(doc.canRedo),
          layers: normalizeLayers(doc.layers),
        };
      }
    }

    return this._updateState({
      connected: true,
      appVersion: this._connMeta?.app || this._serverVersion || undefined,
      port: this._connMeta?.port,
      pid: this._connMeta?.pid,
      documents,
      activeIndex,
      activeDoc,
    });
  }

  async selectDocument(index) {
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`Invalid document index: ${index}`);
    }
    await this.callTool('doc_select', { index: idx });
    return this.refreshState();
  }

  async undo() {
    const result = await this.callTool('command_run', { id: 'edit.undo', params: {} });
    const state = await this.refreshState();
    return {
      ok: true,
      result: parseJsonFromMcpResult(result),
      state,
    };
  }

  async renderPreview() {
    const result = await this.callTool('render_preview', {}, LONG_RPC_TIMEOUT_MS);
    const content = Array.isArray(result?.content) ? result.content : [];
    const imagePart = content.find(
      (item) => item && item.type === 'image' && typeof item.data === 'string'
    );
    const textPart = extractTextFromMcpResult(result);

    if (imagePart) {
      const mimeType = imagePart.mimeType || 'image/png';
      return {
        ok: true,
        dataUrl: `data:${mimeType};base64,${imagePart.data}`,
        mimeType,
        text: textPart || undefined,
      };
    }

    return {
      ok: Boolean(textPart),
      dataUrl: null,
      text: textPart || '',
    };
  }

  async exportToDesktop(customName) {
    await fsp.mkdir(this.exportDir, { recursive: true });

    const activeName = this._state?.activeDoc?.name || 'photocraft_export';
    const rawBase =
      typeof customName === 'string' && customName.trim()
        ? customName.trim()
        : activeName;
    const withoutExt = rawBase.replace(/\.png$/i, '');
    const baseSafe = sanitizeFileName(withoutExt, 'photocraft_export');

    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
      '_',
      String(now.getHours()).padStart(2, '0'),
      String(now.getMinutes()).padStart(2, '0'),
      String(now.getSeconds()).padStart(2, '0'),
    ].join('');

    const hasCustomName = typeof customName === 'string' && customName.trim().length > 0;
    const fileName = `${hasCustomName ? baseSafe : `${baseSafe}_${stamp}`}.png`;

    const relExportPath = `_companion_exports/${fileName}`;
    const stagedAbsPath = path.join(this.exportDir, fileName);

    await this.callTool('doc_export', { path: relExportPath }, LONG_RPC_TIMEOUT_MS);

    const desktopDir = resolveDesktopDir();
    await fsp.mkdir(desktopDir, { recursive: true });

    let destPath = path.join(desktopDir, fileName);
    if (hasCustomName && fs.existsSync(destPath)) {
      destPath = path.join(desktopDir, `${baseSafe}_${stamp}.png`);
    }

    try {
      await fsp.rename(stagedAbsPath, destPath);
    } catch (err) {
      if (err && (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EEXIST')) {
        await fsp.copyFile(stagedAbsPath, destPath);
        await fsp.unlink(stagedAbsPath).catch(() => {});
      } else {
        throw err;
      }
    }

    return { ok: true, path: destPath };
  }

  async stageAttachment({ name, dataUrl, filePath } = {}) {
    await fsp.mkdir(this.uploadDir, { recursive: true });

    const id = randomUUID();
    const timestamp = Date.now();

    let buffer = null;
    let detectedMime = null;
    let previewDataUrl = null;
    let originalName = name;

    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
      const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
      if (!match) {
        throw new Error('Invalid dataUrl format for attachment');
      }
      detectedMime = match[1] || 'image/png';
      const isBase64 = Boolean(match[2]);
      buffer = isBase64
        ? Buffer.from(match[3], 'base64')
        : Buffer.from(decodeURIComponent(match[3]), 'utf8');
      previewDataUrl = dataUrl;
      if (!originalName) {
        originalName = `image${extFromMime(detectedMime)}`;
      }
    } else if (typeof filePath === 'string' && filePath.trim()) {
      const srcPath = filePath.trim();
      if (!originalName) {
        originalName = path.basename(srcPath);
      }
      const stat = await fsp.stat(srcPath);
      const ext = path.extname(originalName || srcPath);
      detectedMime = mimeFromExt(ext);
      buffer = await fsp.readFile(srcPath);
      if (detectedMime && stat.size <= 8 * 1024 * 1024) {
        previewDataUrl = `data:${detectedMime};base64,${buffer.toString('base64')}`;
      }
    } else {
      throw new Error('stageAttachment requires either dataUrl or filePath');
    }

    let safeName = sanitizeFileName(originalName, 'attachment.png');
    if (!path.extname(safeName) && detectedMime) {
      safeName += extFromMime(detectedMime);
    }

    const stagedFileName = `${timestamp}_${safeName}`;
    const absPath = path.join(this.uploadDir, stagedFileName);
    await fsp.writeFile(absPath, buffer);

    const relFromRoot = path.relative(this.automationRoot, absPath);
    const relPath =
      relFromRoot && !relFromRoot.startsWith('..') && !path.isAbsolute(relFromRoot)
        ? toPosixPath(relFromRoot)
        : toPosixPath(path.join('_companion_uploads', stagedFileName));

    return {
      id,
      name: safeName,
      absPath,
      relPath,
      previewDataUrl,
    };
  }
}
