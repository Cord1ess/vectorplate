import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The Chromium that the tools here open samples in: the one `CHROME` names, or else one that is installed. */
export function chromium() {
  if (process.env.CHROME) return process.env.CHROME;
  const base = join(homedir(), 'AppData/Local/ms-playwright');
  const own = existsSync(base)
    ? readdirSync(base)
        .filter((n) => n.startsWith('chromium_headless_shell'))
        .sort()
        .reverse()
        .map((n) => join(base, n, 'chrome-headless-shell-win64/chrome-headless-shell.exe'))
    : [];
  const found = [...own, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync);
  if (!found) throw new Error('Set CHROME to a Chromium browser');
  return found;
}

/** Tells Windows that a process is to run at full speed. */
const FULL_SPEED = `
using System; using System.Runtime.InteropServices;
public static class Speed {
  [StructLayout(LayoutKind.Sequential)] struct State { public uint Version, Mask, Slow; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr process);
  [DllImport("kernel32.dll")] static extern bool SetProcessInformation(IntPtr process, int kind, ref State state, int size);
  public static void Full(int id) {
    IntPtr process = OpenProcess(0x200, false, id);
    State state = new State { Version = 1, Mask = 1, Slow = 0 };
    if (process != IntPtr.Zero && SetProcessInformation(process, 4, ref state, 12)) CloseHandle(process);
  }
}`;

/**
 * Windows runs a program without a window a third slower after a few seconds, which a page that somebody looks at never is.
 * This keeps a headless browser with all its processes at full speed. What it returns ends that, and gives the most memory
 * they had together, in MB, looked at three times a second. On other systems it does nothing.
 */
export function watchBrowser(pid) {
  if (process.platform !== 'win32') return () => undefined;
  const look = `Add-Type -TypeDefinition @'
${FULL_SPEED}
'@
$known = @{}
while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) {
  $all = Get-CimInstance Win32_Process -Filter "ProcessId=${pid} OR ParentProcessId=${pid}"
  foreach ($one in $all) { if (-not $known[$one.ProcessId]) { $known[$one.ProcessId] = $true; [Speed]::Full($one.ProcessId) } }
  ($all | Measure-Object PrivatePageCount -Sum).Sum
  Start-Sleep -Milliseconds 300
}`;
  const watcher = spawn('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(look, 'utf16le').toString('base64')], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let most = 0;
  watcher.stdout.on('data', (part) =>
    String(part)
      .split(/\s+/)
      .forEach((v) => (most = Math.max(most, Number(v) || 0))),
  );
  return () => {
    watcher.kill();
    return Math.round(most / 2 ** 20) || undefined;
  };
}
