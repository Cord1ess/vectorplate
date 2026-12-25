import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';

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

/** One watcher for all browsers of this run, as it takes a second to start. For each it tells the bytes it holds with its processes. */
let watcher;
const known = new Map();
function watch() {
  const look = `Add-Type -TypeDefinition @'
${FULL_SPEED}
'@
$fast = @{}
while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='${basename(chromium())}'")
  foreach ($browser in $all) {
    if ($browser.ParentProcessId -ne ${process.pid}) { continue }
    $own = @($all | Where-Object { $_.ProcessId -eq $browser.ProcessId -or $_.ParentProcessId -eq $browser.ProcessId })
    foreach ($one in $own) { if (-not $fast[$one.ProcessId]) { $fast[$one.ProcessId] = $true; [Speed]::Full($one.ProcessId) } }
    "$($browser.ProcessId):$(($own | Measure-Object PrivatePageCount -Sum).Sum)"
  }
  Start-Sleep -Milliseconds 250
}`;
  watcher = spawn('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(look, 'utf16le').toString('base64')], { stdio: ['ignore', 'pipe', 'ignore'] });
  createInterface(watcher.stdout).on('line', (line) => {
    const [pid, bytes] = line.split(':').map(Number);
    known.get(pid)?.(bytes);
  });
  watcher.on('exit', () => known.forEach((tell) => tell(0)));
  process.on('exit', () => watcher.kill());
}

/**
 * Windows runs a program without a window a third slower after a few seconds, which a page that somebody looks at never is.
 * This keeps a headless browser with all its processes at full speed. What it returns ends that, and gives the most memory
 * they had together, in MB, looked at three times a second. `sofar()` gives that without ending it, and `ready` waits until
 * the browser is at full speed. On other systems it does nothing.
 */
export function watchBrowser(pid) {
  if (process.platform !== 'win32') return Object.assign(() => undefined, { sofar: () => undefined, ready: Promise.resolve() });
  let most = 0;
  const ready = new Promise((done) =>
    known.set(pid, (bytes) => {
      most = Math.max(most, bytes);
      done();
    }),
  );
  if (!watcher) watch();
  const sofar = () => Math.round(most / 2 ** 20) || undefined;
  const end = () => {
    known.delete(pid);
    // Nothing else keeps a tool alive that is done.
    for (const one of [watcher, watcher.stdout]) known.size ? one.ref() : one.unref();
    return sofar();
  };
  return Object.assign(end, { sofar, ready });
}
