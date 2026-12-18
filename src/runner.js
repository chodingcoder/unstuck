// @ts-check
import { spawn, spawnSync } from 'node:child_process';
import { stripAnsi } from './util.js';

/**
 * @typedef {{
 *   code: number | null,
 *   out: string,
 *   ms: number,
 *   timedOut: boolean,
 *   stopped: boolean,
 *   error?: string,
 * }} RunResult
 */

const MAX_KEEP = 400_000;

/**
 * Run a shell command line, capture stdout+stderr together, kill the whole tree on timeout or when `signal` aborts.
 * @param {string} command
 * @param {{ cwd: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, input?: string, signal?: AbortSignal, onData?: (chunk: string) => void }} opts
 * @returns {Promise<RunResult>}
 */
export function runShell(command, opts) {
  const started = Date.now();
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let stopped = false;
    let settled = false;
    if (opts.signal?.aborted) {
      resolve({ code: null, out: '', ms: 0, timedOut: false, stopped: true });
      return;
    }
    /** @type {import('node:child_process').ChildProcess} */
    let child;
    try {
      child = spawn(command, [], {
        cwd: opts.cwd,
        env: opts.env || process.env,
        shell: true,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: [opts.input != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: null, out: '', ms: 0, timedOut: false, stopped: false, error: /** @type {Error} */ (e).message });
      return;
    }
    const add = (/** @type {Buffer} */ b) => {
      const s = b.toString('utf8');
      out += s;
      if (out.length > MAX_KEEP) out = out.slice(0, MAX_KEEP / 2) + '\n…\n' + out.slice(-MAX_KEEP / 2);
      opts.onData?.(s);
    };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    if (opts.input != null && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(opts.input);
    }
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
        }, opts.timeoutMs)
      : null;
    const onAbort = () => {
      stopped = true;
      killTree(child);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    /** @type {(code: number | null, error?: string) => void} */
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, out: stripAnsi(out), ms: Date.now() - started, timedOut, stopped, error });
    };
    child.on('error', (e) => finish(null, e.message));
    child.on('close', (code) => finish(code));
  });
}

/** @param {import('node:child_process').ChildProcess} child */
export function killTree(child) {
  if (child.pid == null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}
