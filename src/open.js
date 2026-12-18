// @ts-check
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { splitWords, which } from './util.js';

/**
 * A Chrome or Edge on this computer: it can show the help window as a small window of its own.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {NodeJS.Platform} [platform]
 * @returns {string | null}
 */
export function findAppBrowser(env = process.env, platform = process.platform) {
  /** @type {(string | undefined)[]} */
  let candidates = [env.UNSTUCK_BROWSER];
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    for (const tail of ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']) {
      for (const root of roots) candidates.push(join(/** @type {string} */ (root), tail));
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    candidates = [...candidates, ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].map((n) => which(n, env) ?? undefined)];
  }
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

/**
 * Open the help window. In Chrome or Edge it opens as a small window without tabs that fits beside an editor;
 * otherwise, or with `tab`, it opens in the default browser.
 * UNSTUCK_BROWSER picks the browser (a path); UNSTUCK_BROWSER_ARGS adds arguments, for example --profile-directory=Work.
 * @param {string} url
 * @param {{ tab?: boolean, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {'window' | 'tab' | 'failed'}
 */
export function openWindow(url, opts = {}) {
  const env = opts.env ?? process.env;
  const browser = opts.tab ? null : findAppBrowser(env);
  try {
    if (browser) {
      detach(browser, [...splitWords(env.UNSTUCK_BROWSER_ARGS || ''), `--app=${url}`, '--window-size=460,820']);
      return 'window';
    }
    if (process.platform === 'win32') detach('rundll32', ['url.dll,FileProtocolHandler', url]);
    else if (process.platform === 'darwin') detach('open', [url]);
    else detach('xdg-open', [url]);
    return 'tab';
  } catch {
    return 'failed';
  }
}

/** @param {string} file @param {string[]} args */
function detach(file, args) {
  const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.on('error', () => {});
  child.unref();
}
