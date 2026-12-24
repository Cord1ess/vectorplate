/** The Chromium that the tools here open samples in: the one `CHROME` names, or else one that is installed. */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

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
