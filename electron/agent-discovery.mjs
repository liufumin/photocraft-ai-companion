import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function fileExists(filePath) {
  if (!filePath) return false;
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function dedupePaths(paths) {
  const seen = new Set();
  const out = [];
  for (const p of paths) {
    if (!p) continue;
    const resolved = path.resolve(p);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

function findInPath(names) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const found = [];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fileExists(candidate)) {
        found.push(candidate);
      }
    }
  }
  return found;
}

function runCommandOutput(exePath, args = [], timeoutMs = 5000) {
  return new Promise((resolve) => {
    const ext = path.extname(exePath).toLowerCase();
    const isBatch = process.platform === 'win32' && (ext === '.cmd' || ext === '.bat');
    const cmd = isBatch ? (process.env.ComSpec || 'cmd.exe') : exePath;
    const finalArgs = isBatch ? ['/d', '/s', '/c', `"${exePath}" ${args.join(' ')}`] : args;

    execFile(
      cmd,
      finalArgs,
      {
        timeout: timeoutMs,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
        env: { ...process.env },
      },
      (error, stdout = '', stderr = '') => {
        const code = error
          ? (typeof error.code === 'number' ? error.code : 1)
          : 0;
        resolve({
          ok: !error,
          code,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          timedOut: Boolean(error && error.killed),
        });
      }
    );
  });
}

async function readVersion(exePath, timeoutMs = 5000) {
  const res = await runCommandOutput(exePath, ['--version'], timeoutMs);
  const combined = `${res.stdout}\n${res.stderr}`;
  const firstLine = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return {
    ok: res.ok && Boolean(firstLine),
    version: firstLine || '',
  };
}

function getCodexBinCandidates() {
  const candidates = [];
  if (process.env.CODEX_PATH) {
    candidates.push(process.env.CODEX_PATH);
  }

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const codexBinRoot = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
  try {
    if (fs.existsSync(codexBinRoot)) {
      const entries = fs.readdirSync(codexBinRoot, { withFileTypes: true });
      const dated = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const exe = path.join(codexBinRoot, entry.name, 'codex.exe');
        try {
          const stat = fs.statSync(exe);
          if (stat.isFile()) {
            dated.push({ exe, mtimeMs: stat.mtimeMs });
          }
        } catch {
          // ignore unreadable entry
        }
      }
      dated.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const item of dated) {
        candidates.push(item.exe);
      }
    }
  } catch {
    // ignore scan errors
  }

  const userProfile = process.env.USERPROFILE || os.homedir();
  candidates.push(
    path.join(userProfile, '.local', 'bin', 'codex.exe'),
    path.join(localAppData, 'Programs', 'Codex', 'codex.exe')
  );

  candidates.push(...findInPath(process.platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex']));

  return dedupePaths(candidates).filter(fileExists);
}

function getAntigravityBinCandidates() {
  const candidates = [];
  if (process.env.AGY_PATH) {
    candidates.push(process.env.AGY_PATH);
  }

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const userProfile = process.env.USERPROFILE || os.homedir();

  candidates.push(
    path.join(localAppData, 'agy', 'bin', 'agy.exe'),
    path.join(userProfile, '.local', 'bin', 'agy.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe')
  );

  candidates.push(...findInPath(process.platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy'] : ['agy']));

  return dedupePaths(candidates).filter(fileExists);
}

/**
 * Locate the Codex CLI binary and read its version.
 * @returns {Promise<{ path: string, version: string } | null>}
 */
export async function findCodexCli() {
  const candidates = getCodexBinCandidates();
  if (candidates.length === 0) return null;

  for (const exePath of candidates) {
    const info = await readVersion(exePath, 5000);
    if (info.ok) {
      return { path: exePath, version: info.version };
    }
  }

  return { path: candidates[0], version: '' };
}

/**
 * Locate the Google Antigravity CLI binary (`agy.exe`) and read its version.
 * @returns {Promise<{ path: string, version: string } | null>}
 */
export async function findAntigravityCli() {
  const candidates = getAntigravityBinCandidates();
  if (candidates.length === 0) return null;

  for (const exePath of candidates) {
    const info = await readVersion(exePath, 5000);
    if (info.ok) {
      return { path: exePath, version: info.version };
    }
  }

  return { path: candidates[0], version: '' };
}

/**
 * Query Codex login status via `codex login status`.
 * @param {string | null | undefined} codexPath
 * @returns {Promise<{ signedIn: boolean, accountLabel: string, raw: string }>}
 */
export async function getCodexLoginStatus(codexPath) {
  if (!codexPath || !fileExists(codexPath)) {
    return { signedIn: false, accountLabel: '未登录', raw: '' };
  }

  const res = await runCommandOutput(codexPath, ['login', 'status'], 8000);
  const raw = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join('\n').trim();

  if (/not\s+logged\s+in|logged\s+out|unauthenticated|no\s+credentials/i.test(raw)) {
    return { signedIn: false, accountLabel: '未登录', raw };
  }

  if (/chatgpt/i.test(raw) && (/logged\s+in/i.test(raw) || res.ok)) {
    return { signedIn: true, accountLabel: 'ChatGPT 账号', raw };
  }

  if (/api[\s_-]?key/i.test(raw) && (/logged\s+in/i.test(raw) || res.ok)) {
    return { signedIn: true, accountLabel: 'API Key', raw };
  }

  if (res.ok && /logged\s+in/i.test(raw)) {
    return { signedIn: true, accountLabel: '已登录', raw };
  }

  return { signedIn: false, accountLabel: '未登录', raw };
}

function getAntigravityLoginStatus() {
  const geminiDir = path.join(os.homedir(), '.gemini');

  const accountsPath = path.join(geminiDir, 'google_accounts.json');
  try {
    if (fileExists(accountsPath)) {
      const parsed = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
      const active = typeof parsed?.active === 'string' ? parsed.active.trim() : '';
      if (active) {
        return { signedIn: true, accountLabel: active };
      }
    }
  } catch {
    // ignore malformed json
  }

  const oauthPath = path.join(geminiDir, 'oauth_creds.json');
  try {
    if (fileExists(oauthPath)) {
      const raw = fs.readFileSync(oauthPath, 'utf8').trim();
      if (raw.length > 2) {
        return { signedIn: true, accountLabel: 'Google 账号' };
      }
    }
  } catch {
    // ignore
  }

  if (process.env.GEMINI_API_KEY) {
    return { signedIn: true, accountLabel: 'API Key' };
  }

  return { signedIn: false, accountLabel: '未登录' };
}

/**
 * Discover locally installed Codex and Google Antigravity CLIs and their auth status.
 */
export async function discoverAgents() {
  const [codex, antigravity] = await Promise.all([
    findCodexCli(),
    findAntigravityCli(),
  ]);

  const codexStatus = codex
    ? await getCodexLoginStatus(codex.path)
    : { signedIn: false, accountLabel: '未安装', raw: '' };

  const agyStatus = antigravity
    ? getAntigravityLoginStatus()
    : { signedIn: false, accountLabel: '未安装' };

  return {
    codex: {
      id: 'codex',
      name: 'Codex',
      recommended: true,
      installed: Boolean(codex),
      cliPath: codex?.path ?? null,
      version: codex?.version ?? null,
      signedIn: codexStatus.signedIn,
      accountLabel: codexStatus.accountLabel,
    },
    antigravity: {
      id: 'antigravity',
      name: 'Google Antigravity',
      recommended: false,
      installed: Boolean(antigravity),
      cliPath: antigravity?.path ?? null,
      version: antigravity?.version ?? null,
      signedIn: agyStatus.signedIn,
      accountLabel: agyStatus.accountLabel,
    },
  };
}

/**
 * Launch an interactive terminal window for the user to log in to the specified agent.
 * @param {'codex' | 'antigravity'} agentId
 */
export async function openAgentLogin(agentId) {
  let cli = null;
  let title = '';
  let loginArgs = [];

  if (agentId === 'codex') {
    cli = await findCodexCli();
    if (!cli?.path) {
      throw new Error('未找到 Codex CLI，请先安装 Codex。');
    }
    title = 'Codex Login';
    loginArgs = ['login'];
  } else if (agentId === 'antigravity') {
    cli = await findAntigravityCli();
    if (!cli?.path) {
      throw new Error('未找到 Google Antigravity CLI (agy.exe)，请先安装 Antigravity。');
    }
    title = 'Google Antigravity Login';
    loginArgs = ['acp', '--login'];
  } else {
    throw new Error(`不支持的 Agent: ${String(agentId)}`);
  }

  if (process.platform === 'win32') {
    // Write a tiny transient .cmd script so paths with spaces and UTF-8 titles launch reliably.
    const dir = path.join(os.tmpdir(), 'photocraft-ai-login');
    fs.mkdirSync(dir, { recursive: true });
    const scriptPath = path.join(dir, `login-${agentId}.cmd`);
    const batContent = [
      '@echo off',
      'chcp 65001 >nul',
      `title ${title}`,
      `"${cli.path}" ${loginArgs.join(' ')}`,
      'echo.',
      'echo 登录流程已结束，可关闭此窗口并返回 PhotoCraft AI。',
      'pause',
      '',
    ].join('\r\n');
    fs.writeFileSync(scriptPath, batContent, 'utf8');

    const child = spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/c', scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
  } else {
    const child = spawn(cli.path, loginArgs, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
  }

  return { ok: true, agentId, cliPath: cli.path };
}
