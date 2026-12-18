// A small driver for a local headless Chrome or Edge over the DevTools protocol. No dependencies.
// Used by the browser tests and by the scripts that render the pictures in docs/.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
];

/** The first Chrome or Edge found on this computer, or null. */
export function findBrowser() {
  return CANDIDATES.find((p) => p && existsSync(p)) ?? null;
}

/**
 * Start a browser and return a handle that opens pages.
 * @param {{ headless?: boolean, args?: string[] }} [opts]
 */
export async function launchBrowser(opts = {}) {
  const exe = findBrowser();
  if (!exe) throw new Error('No Chrome or Edge found; set CHROME_PATH');
  const profile = mkdtempSync(join(tmpdir(), 'unstuck-chrome-'));
  const args = [
    ...(opts.headless === false ? [] : ['--headless=new']),
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--disable-lcd-text',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ...(opts.args ?? []),
    'about:blank',
  ];
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((resolve, reject) => {
    let err = '';
    child.stderr.on('data', (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) resolve(m[1]);
    });
    child.on('exit', () => reject(new Error('the browser stopped before it was ready:\n' + err)));
    setTimeout(() => reject(new Error('the browser did not start in 30s')), 30_000).unref();
  });
  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('could not connect to the browser')));
  });
  let nextId = 0;
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
  const waiting = new Map();
  /** @type {Set<(m: any) => void>} */
  const listeners = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    const w = waiting.get(m.id);
    if (w) {
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error.message));
      else w.resolve(m.result);
    } else for (const l of listeners) l(m);
  });
  /** @param {string} method @param {object} [params] @param {string} [sessionId] @returns {Promise<any>} */
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    /**
     * Open a page. `before` is JavaScript that runs in the page before its own scripts.
     * @param {{ width?: number, height?: number, scale?: number, before?: string }} [o]
     */
    async newPage(o = {}) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Emulation.setDeviceMetricsOverride', { width: o.width ?? 1280, height: o.height ?? 720, deviceScaleFactor: o.scale ?? 1, mobile: false }, sessionId);
      await send('Page.enable', {}, sessionId);
      await send('Runtime.enable', {}, sessionId);
      if (o.before) await send('Page.addScriptToEvaluateOnNewDocument', { source: o.before }, sessionId);
      /** @type {string[]} */
      const errors = [];
      listeners.add((m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
        if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((/** @type {any} */ a) => a.value ?? a.description).join(' '));
      });
      const page = {
        errors,
        /** @param {string} url */
        async goto(url) {
          const loaded = new Promise((resolve) => {
            const l = (/** @type {any} */ m) => {
              if (m.method === 'Page.loadEventFired' && m.sessionId === sessionId) {
                listeners.delete(l);
                resolve(null);
              }
            };
            listeners.add(l);
          });
          await send('Page.navigate', { url }, sessionId);
          await loaded;
        },
        /** Run JavaScript in the page and return its value (promises are awaited). @param {string} expression @returns {Promise<any>} */
        async eval(expression) {
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
          return r.result.value;
        },
        /** Wait until an expression is truthy. @param {string} expression @param {number} [timeoutMs] */
        async waitFor(expression, timeoutMs = 15_000) {
          const end = Date.now() + timeoutMs;
          for (;;) {
            const v = await page.eval(expression);
            if (v) return v;
            if (Date.now() > end) throw new Error(`timed out waiting for: ${expression}`);
            await new Promise((r) => setTimeout(r, 50));
          }
        },
        /** A PNG of the page as a Buffer. */
        async screenshot() {
          await page.eval('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
          return Buffer.from(data, 'base64');
        },
        async close() {
          await send('Target.closeTarget', { targetId }).catch(() => {});
        },
      };
      return page;
    },
    async close() {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      child.kill();
      await new Promise((r) => setTimeout(r, 400)); // let the browser let go of its profile folder
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}
