import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PHOTOCRAFT_MCP_CMD = 'G:\\gitky\\photocraft\\rj\\photocraft-mcp.cmd';

function getCodexConfigPath() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'config.toml');
}

function getAntigravityMcpConfigPath() {
  return path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');
}

function stripTomlComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlStringValue(rawValue) {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1).replace(/\\\\/g, '\\').replace(/\\"/g, '"');
    }
  }
  return trimmed;
}

function splitTomlPath(sectionHeader) {
  const parts = [];
  let current = '';
  let quote = null;
  let escaped = false;

  for (let i = 0; i < sectionHeader.length; i += 1) {
    const ch = sectionHeader[i];
    if (quote === '"') {
      if (escaped) {
        current += ch;
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
    } else if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '.') {
      const token = current.trim();
      if (token) parts.push(token);
      current = '';
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Parse all `[mcp_servers.<name>]` sections from Codex `config.toml`.
 * Sub-tables like `[mcp_servers.<name>.env]` are ignored as separate servers.
 */
function parseCodexMcpServersFromToml(filePath) {
  if (!fs.existsSync(filePath)) return [];
  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }

  const servers = new Map();
  let activeServerName = null;
  let inDirectServerTable = false;

  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const clean = stripTomlComment(rawLine).trim();
    if (!clean) continue;

    // Array of tables [[...]] or table [...]
    if (clean.startsWith('[')) {
      activeServerName = null;
      inDirectServerTable = false;

      if (clean.startsWith('[[') || !clean.endsWith(']')) {
        continue;
      }

      const inner = clean.slice(1, -1).trim();
      const segments = splitTomlPath(inner);
      if (segments.length >= 2 && segments[0] === 'mcp_servers') {
        const name = segments[1];
        if (!servers.has(name)) {
          servers.set(name, {
            name,
            command: '',
            url: '',
            enabled: true,
          });
        }
        if (segments.length === 2) {
          activeServerName = name;
          inDirectServerTable = true;
        }
      }
      continue;
    }

    if (!inDirectServerTable || !activeServerName) continue;

    const eqIdx = clean.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = clean.slice(0, eqIdx).trim();
    const rawVal = clean.slice(eqIdx + 1).trim();
    const entry = servers.get(activeServerName);
    if (!entry) continue;

    if (key === 'url' || key === 'http_url' || key === 'server_url') {
      entry.url = parseTomlStringValue(rawVal);
    } else if (key === 'command') {
      entry.command = parseTomlStringValue(rawVal);
    } else if (key === 'enabled') {
      entry.enabled = rawVal.toLowerCase() !== 'false';
    }
  }

  return Array.from(servers.values());
}

function isInternalCodexMcp(entry) {
  const nameLower = String(entry.name || '').toLowerCase();
  if (nameLower === 'node_repl') return true;

  const target = `${entry.command || ''} ${entry.url || ''}`.toLowerCase();
  if (
    target.includes('codex-runtimes')
    || target.includes('\\openai\\codex\\runtimes\\')
    || target.includes('/openai/codex/runtimes/')
    || target.includes('\\.codex\\')
    || target.includes('/.codex/')
  ) {
    return true;
  }

  return false;
}

/**
 * List user-configured MCP servers for the given agent, excluding built-in PhotoCraft
 * and OpenAI internal Codex runtimes.
 *
 * @param {'codex' | 'antigravity'} agentId
 * @returns {Array<{ name: string, transport: 'stdio' | 'http', target: string, builtIn?: boolean }>}
 */
export function listUserMcps(agentId) {
  if (agentId === 'codex') {
    const entries = parseCodexMcpServersFromToml(getCodexConfigPath());
    return entries
      .filter((entry) => {
        const lower = entry.name.toLowerCase();
        if (lower === 'photocraft') return false;
        if (isInternalCodexMcp(entry)) return false;
        return true;
      })
      .map((entry) => {
        const isHttp = Boolean(entry.url);
        return {
          name: entry.name,
          transport: isHttp ? 'http' : 'stdio',
          target: isHttp ? entry.url : (entry.command || ''),
        };
      });
  }

  if (agentId === 'antigravity') {
    const configPath = getAntigravityMcpConfigPath();
    if (!fs.existsSync(configPath)) return [];
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      return [];
    }
    const mcpServers = parsed?.mcpServers && typeof parsed.mcpServers === 'object'
      ? parsed.mcpServers
      : {};

    return Object.entries(mcpServers)
      .filter(([name]) => String(name).toLowerCase() !== 'photocraft')
      .map(([name, cfg]) => {
        const url = cfg?.url || cfg?.serverUrl || cfg?.httpUrl || '';
        const isHttp = Boolean(url);
        return {
          name,
          transport: isHttp ? 'http' : 'stdio',
          target: isHttp ? String(url) : String(cfg?.command || ''),
        };
      });
  }

  return [];
}

/**
 * Check whether PhotoCraft MCP is already present in Antigravity's global `mcp_config.json`.
 */
export function hasAntigravityPhotoCraftMcp() {
  const configPath = getAntigravityMcpConfigPath();
  if (!fs.existsSync(configPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object'
      ? parsed.mcpServers
      : {};
    return Object.keys(servers).some((k) => k.toLowerCase() === 'photocraft');
  } catch {
    return false;
  }
}

/**
 * Build the JSON config object for Codex's `CODEX_CONFIG` environment variable.
 * Always enables PhotoCraft MCP and disables user MCPs not listed in `allowedExtraMcps`.
 *
 * @param {{ guidance?: string, allowedExtraMcps?: string[], photocraftMcpCmd?: string }} [options]
 */
export function buildCodexSessionConfig({
  guidance = '',
  allowedExtraMcps = [],
  photocraftMcpCmd = DEFAULT_PHOTOCRAFT_MCP_CMD,
} = {}) {
  const allowedSet = new Set(
    (Array.isArray(allowedExtraMcps) ? allowedExtraMcps : [])
      .map((name) => String(name || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const mcpServers = {
    photocraft: {
      command: photocraftMcpCmd || DEFAULT_PHOTOCRAFT_MCP_CMD,
      args: [],
      enabled: true,
    },
  };

  // Disable every MCP defined in Codex config.toml that isn't explicitly allowed.
  const allCodexServers = parseCodexMcpServersFromToml(getCodexConfigPath());
  for (const server of allCodexServers) {
    const lower = server.name.toLowerCase();
    if (lower === 'photocraft') continue;
    if (isInternalCodexMcp(server)) {
      mcpServers[server.name] = { enabled: false };
      continue;
    }
    if (!allowedSet.has(lower)) {
      mcpServers[server.name] = { enabled: false };
    }
  }

  const config = {
    approval_policy: 'never',
    mcp_servers: mcpServers,
  };

  if (typeof guidance === 'string' && guidance.trim()) {
    config.developer_instructions = guidance.trim();
  }

  return config;
}
