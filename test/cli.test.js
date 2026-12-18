import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { main, parseArgs } from '../src/cli.js';
import { UnstuckError } from '../src/util.js';
import { VERSION } from '../src/version.js';
import { SCREEN_PNG } from './helpers/fake-screen.js';
import { FAKE_AI, fakeBin, pathWith, REPO, tempShop, withEnv } from './helpers/project.js';

/** @type {ReturnType<typeof tempShop>} */
let shop;
beforeEach(() => (shop = tempShop()));
afterEach(() => shop.clean());

/**
 * Run the command the way bin/unstuck.js does, and collect what it prints.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [vars]
 */
async function run(argv, vars = {}) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = await withEnv({ UNSTUCK_AI: undefined, FAKE_AI_MODE: undefined, FAKE_AI_LOG: undefined, ...vars }, () => main(argv, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: shop.root }));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('the arguments', () => {
  assert.deepEqual(parseArgs([]), { command: 'window', rest: [], tab: false, open: true, help: false, version: false });
  assert.deepEqual(parseArgs(['my app', '--ai', 'codex', '--model=gpt-x', '--tab', '--no-open', '--port', '4000']), { command: 'window', rest: ['my app'], ai: 'codex', model: 'gpt-x', tab: true, open: false, port: 4000, help: false, version: false });
  assert.deepEqual(parseArgs(['ask', 'shot.png', 'why', 'red?', '--ai=node my.js']).rest, ['shot.png', 'why', 'red?']);
  assert.equal(parseArgs(['ask', 'shot.png', '--ai=node my.js']).ai, 'node my.js');
  assert.equal(parseArgs(['doctor']).command, 'doctor');
  assert.equal(parseArgs(['--port=8123']).port, 8123);
  assert.equal(parseArgs(['-h']).help && parseArgs(['-v']).version, true);
  for (const bad of [['--port', 'abc'], ['--port=0'], ['--port', '70000'], ['--ai'], ['--model', '--tab'], ['--frobnicate'], ['-x']]) {
    assert.throws(() => parseArgs(bad), UnstuckError, bad.join(' '));
  }
});

test('--version, --help and a wrong option', async () => {
  assert.deepEqual(await run(['--version']), { code: 0, out: VERSION, err: '' });
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  for (const word of ['unstuck [folder]', 'unstuck ask <picture> [question]', 'unstuck doctor', '--ai <name>', '--model <name>', '--tab', '--no-open', '--port <number>']) assert.ok(help.out.includes(word), word);
  assert.deepEqual(await run(['--frobnicate']), { code: 2, out: '', err: 'unstuck: unknown option --frobnicate (see unstuck --help)' });
  // The README promises these options: keep them in step.
  const readme = readFileSync(join(REPO, 'README.md'), 'utf8');
  for (const option of help.out.match(/--[a-z-]+/g) ?? []) assert.ok(readme.includes(option), `README.md mentions ${option}`);
});

test('doctor shows which AI would be used', async () => {
  const withCodex = await run(['doctor'], { PATH: pathWith(fakeBin(join(shop.work, 'bin-codex'), ['codex'])) });
  assert.equal(withCodex.code, 0);
  assert.match(withCodex.out, /· Claude Code {2}not found\. Install: npm install -g @anthropic-ai\/claude-code/);
  assert.match(withCodex.out, /✓ Codex {8}the `codex` command/);
  assert.match(withCodex.out, /Help window\n {2}[✓·] opens as a/);
  assert.match(withCodex.out, /Backups of files unstuck changes: .+backups$/);
  const none = await run(['doctor'], { PATH: pathWith(fakeBin(join(shop.work, 'bin-none'), [])) });
  assert.equal(none.code, 1, 'no AI: the exit code says so');
});

test('ask: a screenshot file and a question, the answer in the terminal, nothing changed', async () => {
  const before = readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8');
  const r = await run(['ask', SCREEN_PNG, 'Why', 'is', 'my', 'cart', 'empty?', '--ai', FAKE_AI], { FAKE_AI_MODE: 'shop', FAKE_AI_LOG: shop.log });
  assert.equal(r.code, 0);
  assert.match(r.out, /^\*\*What I see:\*\* The screen shows/);
  assert.match(r.out, /unstuck can make this change for you \(public\/cart\.js\): run `unstuck` and press "Fix it for me"\.$/);
  assert.match(r.err, /· reading public\/cart\.js, server\.js/);
  assert.match(r.err, /fake-ai\.js · \d/);
  assert.equal(readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8'), before);
  const first = JSON.parse(readFileSync(join(shop.log, '01.json'), 'utf8'));
  assert.match(first.prompt, /## The question\n\nWhy is my cart empty\?/);
  assert.ok(first.imageExists);
});

test('ask: mistakes get a plain message and exit code 2', async () => {
  assert.deepEqual(await run(['ask']), { code: 2, out: '', err: 'unstuck: say which picture: unstuck ask screenshot.png "why does this fail?"' });
  assert.deepEqual(await run(['ask', 'nope.png']), { code: 2, out: '', err: 'unstuck: there is no file nope.png' });
  assert.deepEqual(await run(['ask', 'package.json']), { code: 2, out: '', err: 'unstuck: the picture has to be a .png or .jpg file' });
  const failed = await run(['ask', SCREEN_PNG, '--ai', FAKE_AI], { FAKE_AI_MODE: 'fail' });
  assert.equal(failed.code, 2);
  assert.match(failed.err, /unstuck: `node .*fake-ai\.js"` did not answer \(exit 1\)\. Failed to authenticate/);
});

test('the help window: mistakes before it opens', async () => {
  assert.deepEqual(await run(['no-such-folder', '--no-open', '--ai', FAKE_AI]), { code: 2, out: '', err: 'unstuck: there is no folder no-such-folder' });
  assert.equal((await run(['a', 'b', '--no-open'])).err, 'unstuck: one folder at a time, please (got 2)');
  const noAi = await run(['--no-open'], { PATH: pathWith(fakeBin(join(shop.work, 'bin-none'), [])) });
  assert.equal(noAi.code, 2);
  assert.match(noAi.err, /^unstuck: No AI found on this computer/);
});

test('the real command: it serves the window, answers, and stops when the window is closed', async () => {
  const child = spawn(process.execPath, [join(REPO, 'bin', 'unstuck.js'), shop.root, '--no-open', '--ai', FAKE_AI], {
    env: { ...process.env, UNSTUCK_HOME: shop.home, FAKE_AI_MODE: 'plain', UNSTUCK_AI: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  try {
    /** @type {RegExpExecArray | null} */
    let m = null;
    for (let i = 0; i < 100 && !m; i++) {
      await new Promise((r) => setTimeout(r, 100));
      m = /Window {4}(http:\/\/127\.0\.0\.1:(\d+)\/\?t=(\S+))/.exec(out);
    }
    assert.ok(m, `the address is printed. Output so far:\n${out}\n${err}`);
    const [, url, , token] = m;
    assert.match(out, new RegExp(`unstuck ${VERSION.replace(/\./g, '\\.')}\\n {2}Project {3}stuck-shop {2}\\(`));
    assert.match(out, / {2}AI {8}fake-ai\.js\n/);
    assert.doesNotMatch(out, /\(opened\)/, '--no-open only prints the address');

    const origin = new URL(url).origin;
    assert.match(await (await fetch(url)).text(), /<title>unstuck<\/title>/);
    const headers = { 'x-unstuck-token': token, 'content-type': 'application/json' };
    const answer = await (await fetch(`${origin}/api/ask`, { method: 'POST', headers, body: JSON.stringify({ question: 'hello there' }) })).text();
    assert.match(answer.trim().split('\n').at(-1) ?? '', /"type":"turn".*Restart the dev server/);

    await fetch(`${origin}/api/bye?t=${token}`, { method: 'POST' });
    const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 15_000).unref())]);
    assert.equal(code, 0);
    assert.match(out, / {2}→ "hello there"\n {4}answered by fake-ai\.js in /);
    assert.match(out, /Stopped\. The screenshots are deleted\.\n$/);
    assert.equal(err, '');
  } finally {
    child.kill();
  }
});
