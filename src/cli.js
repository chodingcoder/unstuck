// @ts-check
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { detectProviders, pickProvider } from './ai.js';
import { backupsHome } from './edits.js';
import { findAppBrowser, openWindow } from './open.js';
import { startServer } from './server.js';
import { createSession } from './session.js';
import { formatMs, isDir, isFile, UnstuckError } from './util.js';
import { VERSION } from './version.js';

const HELP = `unstuck ${VERSION}
Stuck while coding? Share your screen. The AI already on your computer looks at it
and at your project, tells you what to do, and fixes your code when you say so.

Usage
  unstuck [folder]            open the help window for the project in this folder
  unstuck ask <picture> [question]
                              ask about a screenshot file, answer in the terminal
  unstuck doctor              show which AI and browser unstuck would use

Options
  --ai <name>        claude, codex, or your own command that reads the prompt on
                     stdin and prints the reply ({image} becomes the screenshot's path)
  --model <name>     model for that AI
  --tab              open in a normal browser tab instead of a small window
  --no-open          do not open a browser; print the address only
  --port <number>    port for the help window (default: a free one)
  -v, --version      print the version
  -h, --help         print this help

The help window is served from this computer only. The screenshot goes to the AI
you picked, the same way as if you attached it there yourself, and nowhere else.
`;

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  /** @type {{ command: string, rest: string[], ai?: string, model?: string, tab: boolean, open: boolean, port?: number, help: boolean, version: boolean }} */
  const out = { command: 'window', rest: [], tab: false, open: true, help: false, version: false };
  const value = (/** @type {string} */ flag, /** @type {number} */ i) => {
    const v = argv[i + 1];
    if (v == null || (v.startsWith('-') && v.length > 1 && !/^-?\d/.test(v))) throw new UnstuckError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '-v' || a === '--version') out.version = true;
    else if (a === '--tab') out.tab = true;
    else if (a === '--no-open') out.open = false;
    else if (a === '--ai') out.ai = value(a, i++);
    else if (a.startsWith('--ai=')) out.ai = a.slice(5);
    else if (a === '--model') out.model = value(a, i++);
    else if (a.startsWith('--model=')) out.model = a.slice(8);
    else if (a === '--port' || a.startsWith('--port=')) {
      const v = a === '--port' ? value(a, i++) : a.slice(7);
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 65535) throw new UnstuckError(`--port needs a number from 1 to 65535, not "${v}"`);
      out.port = n;
    } else if (a.startsWith('-') && a !== '-') throw new UnstuckError(`unknown option ${a} (see unstuck --help)`);
    else out.rest.push(a);
  }
  if (out.rest[0] === 'ask' || out.rest[0] === 'doctor') out.command = /** @type {string} */ (out.rest.shift());
  return out;
}

/**
 * @param {string[]} argv
 * @param {{ out?: (s: string) => void, err?: (s: string) => void, env?: NodeJS.ProcessEnv, cwd?: string, keepAlive?: boolean }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const out = io.out ?? ((s) => process.stdout.write(s + '\n'));
  const err = io.err ?? ((s) => process.stderr.write(s + '\n'));
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  try {
    const args = parseArgs(argv);
    if (args.help) return out(HELP), 0;
    if (args.version) return out(VERSION), 0;
    if (args.command === 'doctor') return doctor(out, env);
    if (args.command === 'ask') return await askOnce(args, { out, err, env, cwd });
    return await openHelpWindow(args, { out, err, env, cwd });
  } catch (e) {
    if (e instanceof UnstuckError) {
      err(`unstuck: ${e.message}`);
      return 2;
    }
    throw e;
  }
}

/**
 * @param {(s: string) => void} out
 * @param {NodeJS.ProcessEnv} env
 */
function doctor(out, env) {
  out(`unstuck ${VERSION}`);
  out('');
  out('AI (the first one that answers is used)');
  const found = detectProviders(env);
  for (const p of found) out(`  ${p.available ? '✓' : '·'} ${p.label.padEnd(12)} ${p.available ? p.how : `not found. Install: ${p.install}`}`);
  out('');
  const browser = findAppBrowser(env);
  out('Help window');
  out(browser ? `  ✓ opens as a small window in ${browser}` : '  · opens as a tab in your default browser (no Chrome or Edge found)');
  out('');
  out(`Backups of files unstuck changes: ${backupsHome(env)}`);
  return found.some((p) => p.available) ? 0 : 1;
}

/**
 * `unstuck ask picture.png "question"`: one answer in the terminal, nothing is changed.
 * @param {ReturnType<typeof parseArgs>} args
 * @param {{ out: (s: string) => void, err: (s: string) => void, env: NodeJS.ProcessEnv, cwd: string }} io
 */
async function askOnce(args, io) {
  const [picture, ...words] = args.rest;
  if (!picture) throw new UnstuckError('say which picture: unstuck ask screenshot.png "why does this fail?"');
  const file = resolve(io.cwd, picture);
  if (!isFile(file)) throw new UnstuckError(`there is no file ${picture}`);
  const ext = extname(file).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : null;
  if (!mime) throw new UnstuckError('the picture has to be a .png or .jpg file');
  const provider = pickProvider(args.ai, io.env);
  const tmpDir = mkdtempSync(join(tmpdir(), 'unstuck-'));
  try {
    const session = createSession({ root: io.cwd, provider, model: args.model, tmpDir, env: io.env });
    const turn = await session.ask(
      { question: words.join(' '), image: `data:${mime};base64,${readFileSync(file).toString('base64')}` },
      {
        onActivity: (text) => io.err(`  · ${text}`),
        onFiles: (files) => io.err(`  · reading ${files.join(', ')}`),
        onFallback: (failed, error, next) => io.err(`  ! ${failed} did not answer (${error}); trying ${next}`),
      },
    );
    io.out(turn.markdown);
    if (turn.fix) {
      io.out('');
      io.out(`unstuck can make this change for you (${turn.fix.files.map((f) => f.path).join(', ')}): run \`unstuck\` and press "Fix it for me".`);
    }
    io.err(`\n  ${turn.ai} · ${formatMs(turn.ms)}`);
    return 0;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * @param {ReturnType<typeof parseArgs>} args
 * @param {{ out: (s: string) => void, err: (s: string) => void, env: NodeJS.ProcessEnv, cwd: string }} io
 */
async function openHelpWindow(args, io) {
  if (args.rest.length > 1) throw new UnstuckError(`one folder at a time, please (got ${args.rest.length})`);
  const root = resolve(io.cwd, args.rest[0] ?? '.');
  if (!isDir(root)) throw new UnstuckError(`there is no folder ${args.rest[0]}`);
  const provider = pickProvider(args.ai, io.env);
  const tmpDir = mkdtempSync(join(tmpdir(), 'unstuck-'));
  const session = createSession({ root, provider, model: args.model, tmpDir, env: io.env });

  /** @type {(code: number) => void} */
  let finish = () => {};
  const done = new Promise((r) => (finish = r));
  const server = await startServer({
    session,
    root,
    port: args.port,
    onLeave: () => finish(0),
    onEvent: (e) => {
      if (e.type === 'ask') io.out(`  → ${e.question.trim() ? JSON.stringify(e.question.trim().slice(0, 70)) : '(what is wrong on this screen?)'}`);
      else if (e.type === 'answer') io.out(`    answered by ${e.ai} in ${formatMs(e.ms)}${e.fix ? ' · offers a fix' : ''}`);
      else if (e.type === 'fallback') io.out(`    ${e.failed} did not answer (${e.error}); trying ${e.next}`);
      else if (e.type === 'fix') io.out(`    changed ${e.files.join(', ')} · backup in ${e.backupDir}`);
      else if (e.type === 'undo') io.out(`    undone: ${e.restored.join(', ') || 'nothing'}${e.skipped.length ? ` · left alone: ${e.skipped.map((/** @type {any} */ s) => s.path).join(', ')}` : ''}`);
      else if (e.type === 'error') io.out(`    ! ${e.message}`);
    },
  });

  const others = detectProviders(io.env).filter((p) => p.available && p.label !== provider.label);
  io.out(`unstuck ${VERSION}`);
  io.out(`  Project   ${session.project()}  (${root})`);
  io.out(`  AI        ${provider.label}${!args.ai && others.length ? `  (then ${others.map((p) => p.label).join(', ')} if it does not answer)` : ''}`);
  const how = args.open ? openWindow(server.url, { tab: args.tab, env: io.env }) : 'printed';
  io.out(`  Window    ${server.url}${how === 'failed' ? '  (could not open a browser: open this address yourself)' : how === 'printed' ? '' : '  (opened)'}`);
  io.out('');
  io.out('  Share your screen in the help window and ask.');
  io.out('  Close the window or press Ctrl+C here to stop.');
  io.out('');

  const onSignal = () => finish(0);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const code = await done;
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  await server.close();
  rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
  io.out('  Stopped. The screenshots are deleted.');
  return /** @type {number} */ (code);
}
