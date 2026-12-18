// A stand-in for the `claude` command, for tests. It checks the arguments unstuck passes
// and prints the same kind of lines as `claude -p --output-format stream-json`.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeReply } from './fake-reply.js';

const argv = process.argv.slice(2);
const after = (/** @type {string} */ flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const die = (/** @type {string} */ message) => {
  console.error(message);
  process.exit(1);
};

if (process.env.FAKE_CLAUDE_OLD && argv.includes('--tools')) die("error: unknown option '--tools'");
if (!argv.includes('-p')) die('fake claude: expected -p');
if (after('--output-format') !== 'stream-json') die('fake claude: expected --output-format stream-json');
if (after('--allowedTools') !== 'Read,Grep,Glob') die('fake claude: only the reading tools may be allowed');
for (const tool of ['Edit', 'Write', 'Bash']) {
  if (String(after('--tools') ?? '').includes(tool)) die(`fake claude: ${tool} must not be given`);
}

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

const say = (/** @type {object} */ event) => console.log(JSON.stringify(event));
if (process.env.FAKE_CLAUDE_MODE === 'expired') {
  say({ type: 'result', subtype: 'error', is_error: true, result: 'Failed to authenticate. API Error: 401' });
  process.exit(1);
}

const imageDir = after('--add-dir');
const image = /It is also saved here: (.+)/.exec(prompt)?.[1]?.trim() ?? '';
if (image && !imageDir) die('fake claude: the folder of the screenshot was not allowed with --add-dir');
const log = process.env.FAKE_AI_LOG;
if (log) {
  mkdirSync(log, { recursive: true });
  const n = readdirSync(log).filter((f) => f.endsWith('.json')).length + 1;
  writeFileSync(join(log, `${String(n).padStart(2, '0')}.json`), JSON.stringify({ who: 'claude', prompt, image, imageExists: !!image && existsSync(image), argv }));
}

if (image) say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: image } }] } });
say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: join(process.cwd(), 'public', 'cart.js') } }] } });
// Claude Code reads files itself, so it has no need to ask for them.
const reply = await fakeReply(prompt + '\n## Files you asked for\n', process.env.FAKE_AI_MODE || 'shop');
say({ type: 'result', subtype: 'success', is_error: false, result: reply });
