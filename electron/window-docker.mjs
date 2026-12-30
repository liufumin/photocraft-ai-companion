import { spawn } from 'node:child_process';
import { screen } from 'electron';

const VALID_MODES = new Set(['left', 'right', 'float']);
const MIN_DOCK_WIDTH = 420;
const MAX_DOCK_WIDTH = 480;
const DEFAULT_DOCK_WIDTH = 440;
const MIN_DOCK_HEIGHT = 480;
const RESTART_DELAY_MS = 3000;

function buildWatcherScript(parentPid) {
  return `
$ErrorActionPreference = 'SilentlyContinue'
$parentPid = ${Number(parentPid) || 0}

Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class PcWinTracker {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;

    public static IntPtr FindPhotoCraftWindow() {
        Process[] procs;
        try {
            procs = Process.GetProcessesByName("photocraft");
        } catch {
            return IntPtr.Zero;
        }
        if (procs == null || procs.Length == 0) {
            return IntPtr.Zero;
        }

        uint[] pids = new uint[procs.Length];
        int pidCount = 0;

        for (int i = 0; i < procs.Length; i++) {
            try {
                pids[pidCount++] = (uint)procs[i].Id;
                IntPtr h = procs[i].MainWindowHandle;
                if (h != IntPtr.Zero && IsWindowVisible(h)) {
                    return h;
                }
            } catch {
                // Ignore inaccessible/exiting processes
            } finally {
                try { procs[i].Dispose(); } catch {}
            }
        }

        if (pidCount == 0) return IntPtr.Zero;

        IntPtr found = IntPtr.Zero;
        long bestArea = 0;
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            uint winPid = 0;
            GetWindowThreadProcessId(hWnd, out winPid);
            bool match = false;
            for (int i = 0; i < pidCount; i++) {
                if (pids[i] == winPid) {
                    match = true;
                    break;
                }
            }
            if (!match) return true;

            RECT r;
            if (GetWindowRect(hWnd, out r)) {
                long w = r.Right - r.Left;
                long h = r.Bottom - r.Top;
                long area = w * h;
                if (w >= 200 && h >= 150 && area > bestArea) {
                    bestArea = area;
                    found = hWnd;
                }
            }
            return true;
        }, IntPtr.Zero);

        return found;
    }

    public static string PollJson() {
        try {
            IntPtr hWnd = FindPhotoCraftWindow();
            if (hWnd == IntPtr.Zero) {
                return "{\\"found\\":false,\\"left\\":0,\\"top\\":0,\\"right\\":0,\\"bottom\\":0,\\"minimized\\":false,\\"active\\":false}";
            }

            bool minimized = IsIconic(hWnd);
            bool active = (GetForegroundWindow() == hWnd);
            RECT r;
            int hr = DwmGetWindowAttribute(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT)));
            if (hr != 0 || (r.Right - r.Left) <= 0 || (r.Bottom - r.Top) <= 0) {
                if (!GetWindowRect(hWnd, out r)) {
                    return "{\\"found\\":false,\\"left\\":0,\\"top\\":0,\\"right\\":0,\\"bottom\\":0,\\"minimized\\":false,\\"active\\":false}";
                }
            }

            return string.Format(
                "{{\\"found\\":true,\\"left\\":{0},\\"top\\":{1},\\"right\\":{2},\\"bottom\\":{3},\\"minimized\\":{4},\\"active\\":{5}}}",
                r.Left,
                r.Top,
                r.Right,
                r.Bottom,
                minimized ? "true" : "false",
                active ? "true" : "false"
            );
        } catch {
            return "{\\"found\\":false,\\"left\\":0,\\"top\\":0,\\"right\\":0,\\"bottom\\":0,\\"minimized\\":false,\\"active\\":false}";
        }
    }
}
'@ -Language CSharp

$last = ""
while ($true) {
    if ($parentPid -gt 0) {
        try {
            $null = [System.Diagnostics.Process]::GetProcessById($parentPid)
        } catch {
            break
        }
    }
    $curr = [PcWinTracker]::PollJson()
    if ($curr -ne $last) {
        $last = $curr
        [Console]::Out.WriteLine($curr)
        [Console]::Out.Flush()
    }
    Start-Sleep -Milliseconds 250
}
`;
}

function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

export class WindowDocker {
  constructor(browserWindow) {
    this._win = browserWindow;
    this._mode = 'right';
    this._running = false;
    this._child = null;
    this._stdoutBuf = '';
    this._restartTimer = null;
    this._lastTarget = null;
  }

  getMode() {
    return this._mode;
  }

  setMode(mode) {
    if (!VALID_MODES.has(mode)) return this._mode;
    this._mode = mode;
    if (this._mode !== 'float' && this._lastTarget?.found && !this._lastTarget.minimized) {
      this._dockTo(this._lastTarget);
    }
    return this._mode;
  }

  start() {
    if (this._running) return;
    if (process.platform !== 'win32') return;
    this._running = true;
    this._spawnWatcher();
  }

  stop() {
    this._running = false;
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    this._killChild();
  }

  _killChild() {
    const child = this._child;
    this._child = null;
    this._stdoutBuf = '';
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
    }
  }

  _spawnWatcher() {
    if (!this._running || this._child) return;

    let child;
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '-'],
        {
          stdio: ['pipe', 'pipe', 'ignore'],
          windowsHide: true,
        }
      );
    } catch {
      this._scheduleRestart();
      return;
    }

    this._child = child;
    this._stdoutBuf = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this._onStdout(child, chunk));

    child.on('error', () => {
      if (this._child === child) {
        this._child = null;
        this._scheduleRestart();
      }
    });

    child.on('exit', () => {
      if (this._child === child) {
        this._child = null;
        this._scheduleRestart();
      }
    });

    try {
      const script = buildWatcherScript(process.pid).replace(/\r?\n/g, '\r\n') + '\r\n';
      child.stdin.write(script);
      child.stdin.end();
    } catch {
      this._killChild();
      this._scheduleRestart();
    }
  }

  _scheduleRestart() {
    if (!this._running) return;
    if (this._restartTimer) return;
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      if (this._running) {
        this._spawnWatcher();
      }
    }, RESTART_DELAY_MS);
  }

  _onStdout(child, chunk) {
    if (this._child !== child) return;
    this._stdoutBuf += chunk;

    let idx;
    while ((idx = this._stdoutBuf.indexOf('\n')) !== -1) {
      const line = this._stdoutBuf.slice(0, idx).trim();
      this._stdoutBuf = this._stdoutBuf.slice(idx + 1);
      if (!line || !line.startsWith('{')) continue;

      try {
        const state = JSON.parse(line);
        this._lastTarget = state;
        if (this._mode === 'left' || this._mode === 'right') {
          this._dockTo(state);
        }
      } catch {
        // Ignore malformed lines
      }
    }
  }

  _dockTo(target) {
    try {
      if (!this._win || this._win.isDestroyed()) return;
      if (this._mode === 'float') return;
      if (!target || !target.found || target.minimized) return;
      if (this._win.isMinimized() || this._win.isFullScreen()) return;

      const physWidth = Number(target.right) - Number(target.left);
      const physHeight = Number(target.bottom) - Number(target.top);
      if (!Number.isFinite(physWidth) || !Number.isFinite(physHeight)) return;
      if (physWidth <= 0 || physHeight <= 0) return;

      const physRect = {
        x: Math.round(Number(target.left)),
        y: Math.round(Number(target.top)),
        width: Math.round(physWidth),
        height: Math.round(physHeight),
      };

      let dipTarget;
      try {
        dipTarget = screen.screenToDipRect(this._win, physRect);
      } catch {
        const fallbackDisplay = screen.getPrimaryDisplay();
        const scale = fallbackDisplay?.scaleFactor || 1;
        dipTarget = {
          x: Math.round(physRect.x / scale),
          y: Math.round(physRect.y / scale),
          width: Math.round(physRect.width / scale),
          height: Math.round(physRect.height / scale),
        };
      }

      const display =
        screen.getDisplayMatching(dipTarget) || screen.getPrimaryDisplay();
      const workArea = display?.workArea;
      if (!workArea || workArea.width <= 0 || workArea.height <= 0) return;

      const currentBounds = this._win.getBounds();
      const width = clamp(
        currentBounds?.width || DEFAULT_DOCK_WIDTH,
        MIN_DOCK_WIDTH,
        Math.min(MAX_DOCK_WIDTH, workArea.width)
      );

      const height = clamp(
        Math.round(dipTarget.height),
        Math.min(MIN_DOCK_HEIGHT, workArea.height),
        workArea.height
      );

      let x;
      if (this._mode === 'right') {
        x = Math.round(dipTarget.x + dipTarget.width);
      } else {
        x = Math.round(dipTarget.x - width);
      }
      x = clamp(x, workArea.x, workArea.x + workArea.width - width);

      const y = clamp(
        Math.round(dipTarget.y),
        workArea.y,
        workArea.y + workArea.height - height
      );

      const nextBounds = {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      };

      if (
        Math.abs(currentBounds.x - nextBounds.x) <= 1 &&
        Math.abs(currentBounds.y - nextBounds.y) <= 1 &&
        Math.abs(currentBounds.width - nextBounds.width) <= 1 &&
        Math.abs(currentBounds.height - nextBounds.height) <= 1
      ) {
        return;
      }

      this._win.setBounds(nextBounds, false);
    } catch {
      // Never throw if PhotoCraft is closed, elevated, or Electron window is busy
    }
  }
}
