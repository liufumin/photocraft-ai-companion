import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CACHE_TTL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 18_000;

const usageCache = new Map();
const inFlight = new Map();

function clampPercent(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round(num * 100) / 100));
}

function classifyWindowKind(minutes) {
  if (minutes === 300) return 'five_hour';
  if (minutes === 10080) return 'seven_day';
  return 'window';
}

function parseWindow(rawWin) {
  if (!rawWin || typeof rawWin !== 'object') return null;
  const minutes = Number(
    rawWin.windowDurationMins ?? rawWin.windowMinutes ?? rawWin.minutes ?? 0
  );
  const usedPercent = clampPercent(rawWin.usedPercent ?? 0);
  const remainingPercent = clampPercent(100 - usedPercent);
  const resetsAt = rawWin.resetsAt ?? null;

  return {
    kind: classifyWindowKind(minutes),
    minutes: Number.isFinite(minutes) ? minutes : 0,
    usedPercent,
    remainingPercent,
    resetsAt,
  };
}

function parseModels(modelListResult) {
  const list = Array.isArray(modelListResult?.data)
    ? modelListResult.data
    : Array.isArray(modelListResult?.models)
      ? modelListResult.models
      : Array.isArray(modelListResult)
        ? modelListResult
        : [];

  return list
    .filter((item) => item && typeof item === 'object' && item.hidden !== true)
    .map((item) => {
      const id = String(item.id || item.model || '').trim();
      const name = String(item.displayName || item.name || id).trim();
      const description = typeof item.description === 'string' ? item.description : '';
      const supportedReasoningEfforts = Array.isArray(item.supportedReasoningEfforts)
        ? item.supportedReasoningEfforts
            .map((entry) => {
              if (typeof entry === 'string') {
                return { id: entry, name: entry };
              }
              if (entry && typeof entry === 'object') {
                const effId = String(entry.reasoningEffort || entry.id || entry.value || '').trim();
                if (!effId) return null;
                return {
                  id: effId,
                  name: String(entry.name || effId),
                  ...(entry.description ? { description: String(entry.description) } : {}),
                };
              }
              return null;
            })
            .filter(Boolean)
        : [];

      return {
        id,
        name,
        description,
        defaultReasoningEffort: item.defaultReasoningEffort ?? null,
        supportedReasoningEfforts,
      };
    })
    .filter((m) => Boolean(m.id));
}

function killChildSafe(child) {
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

async function fetchCodexUsageAndModels(codexPath) {
  if (!codexPath || !fs.existsSync(codexPath)) {
    throw new Error('Codex CLI 路径无效或不存在');
  }

  const child = spawn(codexPath, ['app-server'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });

  let stdoutBuffer = '';
  let nextId = 1;
  let settled = false;
  const pending = new Map();

  const rejectAllPending = (err) => {
    for (const entry of pending.values()) {
      entry.reject(err);
    }
    pending.clear();
  };

  const overallTimer = setTimeout(() => {
    settled = true;
    rejectAllPending(new Error(`Codex app-server 读取超时 (${REQUEST_TIMEOUT_MS}ms)`));
    killChildSafe(child);
  }, REQUEST_TIMEOUT_MS);

  const sendRequest = (method, params) => {
    if (settled) {
      return Promise.reject(new Error('Codex app-server 会话已结束'));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        const payload = params === undefined
          ? { id, method }
          : { id, method, params };
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  };

  const sendNotification = (method, params) => {
    if (settled) return;
    try {
      const payload = params === undefined
        ? { method }
        : { method, params };
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // ignore write errors during shutdown
    }
  };

  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString('utf8');
    let newlineIndex;
    while ((newlineIndex = stdoutBuffer.indexOf('\n')) >= 0) {
      const line = stdoutBuffer.slice(0, newlineIndex).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message && message.id !== undefined && pending.has(message.id)) {
        const waiter = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) {
          const msg = message.error?.message || JSON.stringify(message.error);
          waiter.reject(new Error(msg));
        } else {
          waiter.resolve(message.result);
        }
      }
    }
  });

  child.on('error', (err) => {
    settled = true;
    rejectAllPending(err);
  });

  child.on('exit', (code, signal) => {
    settled = true;
    if (pending.size > 0) {
      rejectAllPending(
        new Error(`Codex app-server 提前退出 (code=${code ?? 'null'}, signal=${signal ?? 'null'})`)
      );
    }
  });

  try {
    await sendRequest('initialize', {
      clientInfo: {
        name: 'photocraft-ai-companion',
        title: 'PhotoCraft AI',
        version: '0.1.0',
      },
      capabilities: null,
    });

    sendNotification('initialized');

    const accountRes = await sendRequest('account/read', { refreshToken: false }).catch(() => null);
    const rateLimitsRes = await sendRequest('account/rateLimits/read', {}).catch(() => null);
    const modelListRes = await sendRequest('model/list', {}).catch(() => null);

    const rawAccount = accountRes?.account && typeof accountRes.account === 'object'
      ? accountRes.account
      : accountRes;

    const rlRoot = rateLimitsRes?.rateLimits
      || rateLimitsRes?.rateLimitsByLimitId?.codex
      || rateLimitsRes
      || null;

    const account = {
      email: rawAccount?.email ?? null,
      planType: rawAccount?.planType ?? rlRoot?.planType ?? null,
      type: rawAccount?.type ?? null,
      ...(rawAccount?.workspaceName ? { workspaceName: rawAccount.workspaceName } : {}),
    };

    const windows = [];
    const primary = parseWindow(rlRoot?.primary);
    if (primary) windows.push(primary);
    const secondary = parseWindow(rlRoot?.secondary);
    if (secondary) windows.push(secondary);

    const models = parseModels(modelListRes);

    return {
      account,
      windows,
      models,
      fetchedAt: Date.now(),
    };
  } finally {
    settled = true;
    clearTimeout(overallTimer);
    rejectAllPending(new Error('Codex app-server closed'));
    killChildSafe(child);
  }
}

/**
 * Read Codex account info, rate-limit windows, and available models via `codex app-server`.
 * Results are cached for 60s unless `{ fresh: true }` is passed.
 *
 * @param {string} codexPath
 * @param {{ fresh?: boolean }} [options]
 */
export async function readCodexUsageAndModels(codexPath, { fresh = false } = {}) {
  const cacheKey = codexPath ? String(codexPath).toLowerCase() : '';
  if (!cacheKey) {
    throw new Error('缺少 Codex CLI 路径');
  }

  if (!fresh) {
    const cached = usageCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data;
    }
    if (inFlight.has(cacheKey)) {
      return inFlight.get(cacheKey);
    }
  }

  const promise = fetchCodexUsageAndModels(codexPath)
    .then((data) => {
      usageCache.set(cacheKey, { ts: Date.now(), data });
      return data;
    })
    .finally(() => {
      if (inFlight.get(cacheKey) === promise) {
        inFlight.delete(cacheKey);
      }
    });

  inFlight.set(cacheKey, promise);
  return promise;
}
