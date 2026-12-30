import { spawn } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const vite = spawn(npmCmd, ['run', 'dev:vite'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      http
        .get(url, (res) => {
          res.resume();
          resolve();
        })
        .on('error', () => {
          if (Date.now() - start > timeoutMs) {
            reject(new Error('Vite dev server timed out'));
          } else {
            setTimeout(check, 250);
          }
        });
    };
    check();
  });
}

try {
  await waitForServer('http://127.0.0.1:5179');
  const electron = spawn(npxCmd, ['electron', '.'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, VITE_DEV_SERVER_URL: 'http://127.0.0.1:5179' },
  });
  electron.on('exit', (code) => {
    vite.kill();
    process.exit(code ?? 0);
  });
} catch (err) {
  console.error(err);
  vite.kill();
  process.exit(1);
}
