// @ts-check
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runShell } from './runner.js';
import { which, readText, splitWords, shellQuote, UnstuckError } from './util.js';

/**
 * One request to an AI: a prompt, the project folder it runs in, and a screenshot. The AI never gets to write.
 * @typedef {{ prompt: string, cwd: string, image?: string | null }} Job
 * @typedef {{ model?: string, timeoutMs?: number, signal?: AbortSignal, onActivity?: (text: string) => void, onFallback?: (failed: string, error: string, next: string) => void }} RunOptions
 * @typedef {{ id: string, label: string, backups?: string[], run: (job: Job, opts: RunOptions) => Promise<string> }} Provider
 *   backups: the AIs that are asked next when this one does not answer
 * @typedef {{ id: string, label: string, available: boolean, how: string, install: string }} ProviderInfo
 */

const DEFAULT_TIMEOUT = 10 * 60_000;

/** Thrown when the person pressed Stop: no other AI is tried. */
export class StoppedError extends Error {}

/**
 * The AIs unstuck can borrow, in the order it tries them.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ProviderInfo[]}
 */
export function detectProviders(env = process.env) {
  return [
    { id: 'claude', label: 'Claude Code', available: !!which('claude', env), how: 'the `claude` command (your Claude plan)', install: 'npm install -g @anthropic-ai/claude-code' },
    { id: 'codex', label: 'Codex', available: !!which('codex', env), how: 'the `codex` command (your ChatGPT plan)', install: 'npm install -g @openai/codex' },
  ];
}

/**
 * @param {string | undefined} requested  claude | codex | auto | any other text = your own command
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Provider}
 */
export function pickProvider(requested, env = process.env) {
  const want = (requested || env.UNSTUCK_AI || '').trim();
  const infos = detectProviders(env);
  if (want && !['claude', 'codex', 'auto'].includes(want)) return commandProvider(want);
  if (!want || want === 'auto') {
    const ids = infos.filter((p) => p.available).map((p) => p.id);
    if (!ids.length) {
      throw new UnstuckError(
        `No AI found on this computer. unstuck borrows one you already use:\n${infos.map((p) => `  ${p.label.padEnd(12)} ${p.install}`).join('\n')}\nInstall one, sign in to it once, and run unstuck again. Or pass your own with --ai "<command>".`,
      );
    }
    return ids.length === 1 ? providerById(ids[0]) : fallbackProvider(ids.map(providerById));
  }
  const info = infos.find((p) => p.id === want);
  if (info && !info.available) throw new UnstuckError(`--ai ${want}: ${info.how} was not found. Install it with: ${info.install}`);
  return providerById(want);
}

/**
 * @param {string} id
 * @returns {Provider}
 */
function providerById(id) {
  return id === 'claude' ? claudeProvider() : codexProvider();
}

/**
 * Several AIs are installed and none was asked for: try them in order until one answers
 * (an expired sign-in or a used-up plan should not stop the help), then keep using that one.
 * @param {Provider[]} list
 * @returns {Provider}
 */
export function fallbackProvider(list) {
  let current = 0;
  let settled = false;
  return {
    get id() {
      return list[current].id;
    },
    get label() {
      return list[current].label;
    },
    /** Who else would be sent the question (and the screenshot) if this one does not answer. */
    get backups() {
      return settled ? [] : list.slice(current + 1).map((p) => p.label);
    },
    async run(job, opts) {
      if (settled) return list[current].run(job, opts);
      /** @type {string[]} */
      const errors = [];
      for (;;) {
        const p = list[current];
        try {
          const out = await p.run(job, opts);
          settled = true;
          return out;
        } catch (e) {
          if (e instanceof StoppedError) throw e;
          const msg = /** @type {Error} */ (e).message.split('\n')[0].slice(0, 300);
          errors.push(`${p.label}: ${msg}`);
          if (current + 1 >= list.length) {
            current = 0;
            throw new UnstuckError(`No AI could answer.\n${errors.map((l) => `  ${l}`).join('\n')}`);
          }
          current++;
          opts.onFallback?.(p.label, msg, list[current].label);
        }
      }
    },
  };
}

/**
 * Claude Code, headless. It gets its three reading tools only: no shell, no editing, no web, no MCP servers, no saved session.
 * @returns {Provider}
 */
function claudeProvider() {
  return {
    id: 'claude',
    label: 'Claude Code',
    async run(job, opts) {
      const tools = 'Read,Grep,Glob';
      const model = opts.model ? ` --model ${shellQuote(opts.model)}` : '';
      // The screenshot lives outside the project, so its folder has to be allowed for reading.
      const dirs = job.image ? ` --add-dir ${shellQuote(dirname(job.image))}` : '';
      const base = `claude -p --output-format stream-json --verbose${model}`;
      const blocked = 'Bash,PowerShell,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task,Agent';
      // Older Claude Code versions lack some flags, so step down, but never to a version with more tools.
      const attempts = [
        `${base} --tools ${tools} --allowedTools ${tools} --strict-mcp-config --no-session-persistence${dirs}`,
        `${base} --allowedTools ${tools} --disallowedTools ${blocked}${dirs}`,
      ];
      let r = { code: /** @type {number | null} */ (null), text: '', error: '', raw: '', stopped: false };
      for (const cmd of attempts) {
        r = await runClaude(cmd, job, opts);
        if (r.stopped) throw new StoppedError('stopped');
        if (r.text || !/unknown option|unrecognized option|error: option|unknown argument/i.test(r.raw + r.error)) break;
      }
      if (r.text) return r.text;
      const detail = tail(r.error || r.raw);
      if (/authenticat|log ?in|401|api[_ ]error|credential/i.test(detail + r.raw)) {
        throw new UnstuckError(`Claude Code is not signed in. Run \`claude\` once and type /login. (${detail || `exit ${r.code}`})`);
      }
      throw new UnstuckError(`Claude Code did not answer (exit ${r.code}). ${detail}`);
    },
  };
}

/**
 * @param {string} command
 * @param {Job} job
 * @param {RunOptions} opts
 */
async function runClaude(command, job, opts) {
  let text = '';
  let error = '';
  const onLine = (/** @type {string} */ line) => {
    const ev = parseJsonLine(line);
    if (!ev) return;
    if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        if (block.type !== 'tool_use') continue;
        const i = block.input || {};
        const what = shortPath(String(i.file_path || i.path || i.pattern || ''), job);
        const verb = block.name === 'Read' ? 'reading' : 'searching';
        opts.onActivity?.(`${verb} ${what}`.trim());
      }
    }
    if (ev.type === 'result') {
      if (ev.is_error) error = String(ev.result || ev.subtype || 'error');
      else text = String(ev.result || '');
    }
  };
  const r = await runShell(command, { cwd: job.cwd, input: job.prompt, timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT, signal: opts.signal, onData: lineSplitter(onLine) });
  if (r.timedOut) error = 'it took too long and was stopped';
  return { code: r.code, text, error, raw: r.out, stopped: r.stopped };
}

/** Parts of Codex that can act on the computer. They are switched off for the run; a Codex that does not know one ignores it. */
const CODEX_OFF = ['plugins', 'apps', 'computer_use', 'browser_use', 'multi_agent'];

/**
 * The MCP servers in the person's Codex settings. An MCP tool is not held by Codex's sandbox,
 * so each one is switched off for the run (their settings file is not touched).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function codexMcpServers(env = process.env) {
  const text = readText(join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'));
  if (!text) return [];
  const names = new Set();
  for (const m of text.matchAll(/^[ \t]*\[mcp_servers\.([A-Za-z0-9_-]+)[\].]/gm)) names.add(m[1]);
  return [...names];
}

/**
 * Codex, headless, in its read-only sandbox, without the session being saved to its history.
 * @returns {Provider}
 */
function codexProvider() {
  return {
    id: 'codex',
    label: 'Codex',
    async run(job, opts) {
      const dir = mkdtempSync(join(tmpdir(), 'unstuck-codex-'));
      const outFile = join(dir, 'last.md');
      try {
        const model = opts.model ? ` -m ${shellQuote(opts.model)}` : '';
        // --image takes several files, so another option has to follow it before the "-" that means "prompt on stdin".
        const image = job.image ? ` --image ${shellQuote(job.image)}` : '';
        const off = [...CODEX_OFF.map((f) => ` -c features.${f}=false`), ...codexMcpServers().map((n) => ` -c mcp_servers.${n}.enabled=false`)].join('');
        const rest = `--skip-git-repo-check --color never --json --sandbox read-only${off}${model}${image} --output-last-message ${shellQuote(outFile)} -`;
        // Older Codex versions do not know --ephemeral.
        const attempts = [`codex exec --ephemeral ${rest}`, `codex exec ${rest}`];
        let lastMessage = '';
        let failure = '';
        const onLine = (/** @type {string} */ line) => {
          const ev = parseJsonLine(line);
          if (!ev) return;
          const item = ev.item;
          if (ev.type === 'item.started' && item?.type === 'command_execution') opts.onActivity?.(`running ${shortCommand(String(item.command || ''), job)}`);
          if (ev.type === 'item.completed' && item?.type === 'agent_message') {
            lastMessage = String(item.text || '');
            const first = lastMessage.split('\n').find((l) => l.trim()) || '';
            if (first && !first.startsWith('<')) opts.onActivity?.(first.slice(0, 120));
          }
          if (ev.type === 'turn.failed' || ev.type === 'error') failure = String(ev.error?.message || ev.message || failure);
        };
        let r = { code: /** @type {number | null} */ (null), out: '', timedOut: false, stopped: false };
        for (const command of attempts) {
          lastMessage = '';
          failure = '';
          r = await runShell(command, { cwd: job.cwd, input: job.prompt, timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT, signal: opts.signal, onData: lineSplitter(onLine) });
          if (r.stopped) throw new StoppedError('stopped');
          if (!/unexpected argument|unrecognized option|unknown option/i.test(r.out)) break;
        }
        const text = readText(outFile) || lastMessage;
        if (text && text.trim() && !failure) return text;
        const detail = failure || (r.timedOut ? 'it took too long and was stopped' : tail(r.out));
        if (/401|unauthorized|not logged in|log ?in|sign ?in/i.test(detail)) throw new UnstuckError(`Codex is not signed in. Run \`codex login\` once. (${detail.slice(0, 200)})`);
        throw new UnstuckError(`Codex did not answer (exit ${r.code}). ${detail}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * Your own AI: any command that reads the prompt on stdin and prints the reply.
 * `{image}` in the command becomes the screenshot's path; it is also in the UNSTUCK_IMAGE environment variable.
 * @param {string} command
 * @returns {Provider}
 */
export function commandProvider(command) {
  return {
    id: 'command',
    label: commandLabel(command),
    async run(job, opts) {
      const line = command.replaceAll('{image}', job.image ? shellQuote(job.image) : '""');
      const env = { ...process.env, UNSTUCK_IMAGE: job.image || '' };
      const r = await runShell(line, { cwd: job.cwd, env, input: job.prompt, timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT, signal: opts.signal, onData: () => opts.onActivity?.('working') });
      if (r.stopped) throw new StoppedError('stopped');
      if (r.code === 0 && r.out.trim()) return r.out;
      throw new UnstuckError(`\`${command}\` did not answer (exit ${r.code}). ${r.timedOut ? 'It took too long and was stopped.' : tail(r.out)}`);
    },
  };
}

/**
 * A short name for a custom AI command: `ollama run llava` → ollama, `node my-ai.js` → my-ai.js.
 * @param {string} command
 */
export function commandLabel(command) {
  const words = splitWords(command.trim());
  const base = (/** @type {string} */ w) => w.split(/[\\/]/).pop() || w;
  const first = base(words[0] || 'command').replace(/\.(exe|cmd|bat)$/i, '');
  if (/^(node|python3?|py|npx|bunx|uvx|deno|bun|sh|bash|cmd|pwsh|powershell)$/i.test(first)) {
    const next = words.slice(1).find((w) => !w.startsWith('-'));
    if (next) return base(next);
  }
  return first;
}

/**
 * Feed chunks of output, get whole lines.
 * @param {(line: string) => void} onLine
 */
function lineSplitter(onLine) {
  let buf = '';
  return (/** @type {string} */ chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  };
}

/** @param {string} line @returns {any} */
function parseJsonLine(line) {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

/**
 * A path as the developer knows it: relative to the project, forward slashes; the screenshot is "your screen".
 * @param {string} p
 * @param {Job} job
 */
function shortPath(p, job) {
  if (job.image && p.replace(/\\/g, '/') === job.image.replace(/\\/g, '/')) return 'your screen';
  const cwd = job.cwd.replace(/\\/g, '/').replace(/\/$/, '');
  const norm = p.replace(/\\/g, '/');
  const rel = norm.toLowerCase().startsWith(cwd.toLowerCase() + '/') ? norm.slice(cwd.length + 1) : norm;
  return rel.length > 70 ? '…' + rel.slice(-69) : rel;
}

/**
 * The command a person would recognise: without the shell wrapper Codex puts around it.
 * @param {string} command
 * @param {Job} job
 */
export function shortCommand(command, job) {
  let c = command.trim();
  const inner = /(?:-Command|-lc|-c)\s+(["'])([\s\S]*)\1\s*$/.exec(c);
  if (inner) c = inner[2];
  c = c.replace(/\\"/g, '"').replace(/\s+/g, ' ');
  const cwd = job.cwd.replace(/\\/g, '/');
  c = c.replaceAll(job.cwd, '.').replaceAll(cwd, '.');
  return c.length > 90 ? c.slice(0, 89) + '…' : c;
}

/** @param {string} s */
function tail(s) {
  const lines = String(s || '').trim().split('\n').filter((l) => l.trim());
  return lines.slice(-4).join(' / ').slice(0, 500);
}
