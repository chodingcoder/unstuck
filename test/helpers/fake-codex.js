// A stand-in for the `codex` command, for tests. It checks the arguments unstuck passes,
// prints the same kind of event lines as `codex exec --json`, and writes the last message to the file it was given.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeReply } from './fake-reply.js';

const argv = process.argv.slice(2);
const after = (/** @type {string} */ flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const die = (/** @type {string} */ message) => {
  console.error(message);
  process.exit(2);
};

if (process.env.FAKE_CODEX_OLD && argv.includes('--ephemeral')) die("error: unexpected argument '--ephemeral' found");
if (argv[0] !== 'exec') die(`fake codex: expected "exec", got ${argv[0]}`);
if (after('--sandbox') !== 'read-only') die('fake codex: the sandbox must be read-only');
if (argv.at(-1) !== '-') die('fake codex: the prompt must come on stdin ("-" last)');
const outFile = after('--output-last-message');
if (!outFile) die('fake codex: no --output-last-message');
const image = after('--image');
if (image && !existsSync(image)) die(`fake codex: the image does not exist: ${image}`);

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

const log = process.env.FAKE_AI_LOG;
if (log) {
  mkdirSync(log, { recursive: true });
  const n = readdirSync(log).filter((f) => f.endsWith('.json')).length + 1;
  writeFileSync(join(log, `${String(n).padStart(2, '0')}.json`), JSON.stringify({ who: 'codex', prompt, image: image ?? '', imageExists: !!image, argv }));
}

const say = (/** @type {object} */ event) => console.log(JSON.stringify(event));
say({ type: 'thread.started', thread_id: 'fake' });
// The real program reports this warning as an "error" item; it is not a failure.
say({ type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'Configured service tier is not supported and will be omitted.' } });
say({ type: 'turn.started' });
if (process.env.FAKE_CODEX_MODE === 'signedout') {
  say({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized: not logged in' } });
  process.exit(1);
}
say({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'I will look at the screen first.' } });
const reply = await fakeReply(prompt, process.env.FAKE_AI_MODE || 'shop');
say({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: reply } });
say({ type: 'turn.completed', usage: {} });
writeFileSync(/** @type {string} */ (outFile), reply);
