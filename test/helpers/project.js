// Shared set-up for the tests: a throw-away copy of the example project, and the stand-in AI.
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('../..', import.meta.url));
export const SHOP = join(REPO, 'examples', 'stuck-shop');
const HELPERS = fileURLToPath(new URL('.', import.meta.url));

/** Copy a folder file by file (fs.cpSync crashes Node 24 on some non-ASCII Windows paths). @param {string} from @param {string} to */
export function copyDir(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const a = join(from, name);
    const b = join(to, name);
    if (statSync(a).isDirectory()) copyDir(a, b);
    else copyFileSync(a, b);
  }
}

/**
 * A temporary folder with a copy of examples/stuck-shop in it. `clean()` removes everything.
 * @returns {{ work: string, root: string, home: string, log: string, env: NodeJS.ProcessEnv, clean: () => void }}
 */
export function tempShop() {
  const work = mkdtempSync(join(tmpdir(), 'unstuck-test-'));
  const root = join(work, 'stuck-shop');
  copyDir(SHOP, root);
  const home = join(work, 'home');
  const log = join(work, 'ai-log');
  return { work, root, home, log, env: { ...process.env, UNSTUCK_HOME: home }, clean: () => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

/** The command line of the stand-in AI, for --ai. */
export const FAKE_AI = `node "${join(HELPERS, 'fake-ai.js')}"`;

/**
 * A folder with fake `codex` and/or `claude` commands, to put first on PATH.
 * The stand-in programs are copied next to the commands: a Windows .cmd file cannot name a path
 * with letters outside its code page, and this repository may be checked out under such a path.
 * @param {string} dir
 * @param {('codex' | 'claude')[]} names
 */
export function fakeBin(dir, names) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }\n');
  copyFileSync(join(HELPERS, 'fake-reply.js'), join(dir, 'fake-reply.js'));
  for (const name of names) {
    copyFileSync(join(HELPERS, `fake-${name}.js`), join(dir, `fake-${name}.js`));
    if (process.platform === 'win32') {
      writeFileSync(join(dir, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "%~dp0fake-${name}.js" %*\r\n`);
    } else {
      const file = join(dir, name);
      writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-${name}.js" "$@"\n`);
      chmodSync(file, 0o755);
    }
  }
  return dir;
}

/**
 * Run `fn` with some environment variables set, then put the old values back.
 * @template T
 * @param {Record<string, string | undefined>} vars
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withEnv(vars, fn) {
  /** @type {Record<string, string | undefined>} */
  const old = {};
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** PATH with `dir` first and nothing else that could hold a real claude or codex. @param {string} dir */
export function pathWith(dir) {
  const system = process.platform === 'win32' ? [join(process.env.SystemRoot || 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin'];
  return [dir, ...system].join(delimiter);
}
