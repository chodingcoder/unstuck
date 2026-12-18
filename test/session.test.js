import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { commandProvider } from '../src/ai.js';
import { createSession, decodeImage } from '../src/session.js';
import { UnstuckError } from '../src/util.js';
import { SCREEN_PNG } from './helpers/fake-screen.js';
import { FAKE_AI, tempShop, withEnv } from './helpers/project.js';

const SCREEN = 'data:image/png;base64,' + readFileSync(SCREEN_PNG).toString('base64');
/** @type {ReturnType<typeof tempShop>} */
let shop;
/** @type {ReturnType<typeof createSession>} */
let session;
beforeEach(() => {
  shop = tempShop();
  session = createSession({ root: shop.root, provider: commandProvider(FAKE_AI), tmpDir: shop.work, env: shop.env });
});
afterEach(() => shop.clean());

/** What the stand-in AI was sent, in order. */
const prompts = () =>
  readdirSync(shop.log)
    .sort()
    .map((f) => JSON.parse(readFileSync(join(shop.log, f), 'utf8')));
/**
 * @param {string} mode
 * @param {Parameters<typeof session.ask>[0]} input
 * @param {Parameters<typeof session.ask>[1]} [hooks]
 */
const ask = (mode, input, hooks) => withEnv({ FAKE_AI_MODE: mode, FAKE_AI_LOG: shop.log }, () => session.ask(input, hooks));
const cart = () => readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8');

test('the AI asks for files, unstuck reads them, and the answer comes with a change that fits', async () => {
  /** @type {string[][]} */
  const read = [];
  const turn = await ask('shop', { question: 'Why is my cart empty?', image: SCREEN }, { onFiles: (f) => read.push(f) });

  const [first, second] = prompts();
  assert.equal(prompts().length, 2);
  assert.ok(first.imageExists, 'the screenshot is a file the AI can open');
  assert.match(first.prompt, /## The question\n\nWhy is my cart empty\?/);
  assert.match(first.prompt, /public\/ cart\.js  index\.html  style\.css/);
  assert.doesNotMatch(first.prompt, /## Files you asked for/);
  assert.match(second.prompt, /## Files you asked for[\s\S]*### public\/cart\.js\n[\s\S]* 7\| const rows = cart\.items\.map\(/);
  assert.deepEqual(read, [['public/cart.js', 'server.js']]);

  assert.equal(turn.question, 'Why is my cart empty?');
  assert.match(turn.markdown, /^\*\*What I see:\*\*/);
  assert.deepEqual(turn.marks, [{ x: 0.019, y: 0.86, w: 0.962, h: 0.107, label: 'The error' }]);
  assert.deepEqual(turn.readFiles, ['public/cart.js', 'server.js']);
  assert.equal(turn.ai, 'fake-ai.js');
  assert.equal(turn.hasScreen, true);
  assert.equal(turn.fixProblem, null);
  assert.equal(turn.fix?.status, 'ready');
  assert.deepEqual(Object.keys(turn.fix?.files[0] ?? {}), ['path', 'isNew', 'added', 'removed', 'lines'], 'the window gets the changed lines, not the whole file');
  assert.match(cart(), /cart\.items\.map/, 'nothing is changed until the button is pressed');
});

test('"Fix it" changes the file and keeps a backup; undo puts it back', async () => {
  const before = cart();
  const turn = await ask('shop', { question: 'fix?', image: SCREEN });

  const fixed = session.fix(turn.id);
  assert.equal(fixed.fix?.status, 'applied');
  assert.match(cart(), /cart\.products\.map/);
  assert.ok(fixed.fix?.backupDir?.startsWith(join(shop.home, 'backups')));
  assert.equal(readFileSync(join(fixed.fix?.backupDir ?? '', 'public', 'cart.js'), 'utf8'), before);
  assert.throws(() => session.fix(turn.id), /already applied/);

  const undone = session.undo(turn.id);
  assert.deepEqual([undone.restored, undone.skipped, undone.turn.fix?.status], [['public/cart.js'], [], 'undone']);
  assert.equal(cart(), before);
  assert.throws(() => session.undo(turn.id), /no applied change to undo/);
  assert.equal(session.fix(turn.id).fix?.status, 'applied', 'an undone change can be applied again');
});

test('answers without a change, without tags, and with a change that does not fit', async () => {
  const plain = await ask('plain', { question: 'what now?' });
  assert.equal(plain.markdown, 'Restart the dev server.\n\n```sh\nnpm start\n```');
  assert.deepEqual([plain.fix, plain.fixProblem, plain.hasScreen, plain.readFiles], [null, null, false, []]);
  assert.match(prompts()[0].prompt, /There is no screenshot this time/);
  assert.equal(prompts()[0].image, '');

  const bad = await ask('badedit', { question: 'fix?' });
  assert.equal(bad.fix, null);
  assert.match(bad.fixProblem ?? '', /public\/cart\.js: the lines to replace were not found/);
  assert.throws(() => session.fix(bad.id), /no change to apply/);
  assert.throws(() => session.fix(99), (e) => e instanceof UnstuckError && /no longer here/.test(e.message));
});

test('marks are dropped when there was no screenshot to point at', async () => {
  const turn = await ask('shop', { question: 'no screen' });
  assert.deepEqual(turn.marks, []);
});

test('an AI that only keeps asking for files is stopped after three rounds', async () => {
  await assert.rejects(ask('greedy', { question: 'q' }), /did not give an answer/);
  const sent = prompts();
  assert.equal(sent.length, 3);
  assert.match(sent[1].prompt, /reply with only this block/);
  assert.match(sent[2].prompt, /You cannot ask for more files now/);
  assert.deepEqual(session.turns(), []);
  assert.equal(session.busy, false);
});

test('the conversation and what was fixed are passed on to the next question', async () => {
  const first = await ask('shop', { question: 'first' });
  session.fix(first.id);
  const second = await ask('echo', { question: 'second' });
  assert.equal(second.markdown, 'questions so far: 1; applied: true');
  assert.equal((await ask('echo', { question: 'third' })).markdown, 'questions so far: 2; applied: true');
  assert.equal(session.turns().length, 3);
  session.reset();
  assert.equal((await ask('echo', { question: 'again' })).markdown, 'questions so far: 0; applied: false');
  assert.match(cart(), /cart\.products/, 'starting over does not undo a fix');
});

test('a failing AI gives its own words back', async () => {
  await assert.rejects(ask('fail', { question: 'q' }), (e) => e instanceof UnstuckError && /did not answer \(exit 1\)\. Failed to authenticate/.test(e.message));
  assert.equal(session.busy, false);
});

test('Stop ends the AI, and one question runs at a time', async () => {
  const slow = ask('slow', { question: 'q' });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(session.busy, true);
  await assert.rejects(session.ask({ question: 'another' }), /still working/);
  assert.throws(() => session.reset(), /still working/);
  const started = Date.now();
  session.stop();
  await assert.rejects(slow, (e) => e instanceof UnstuckError && e.message === 'stopped');
  assert.ok(Date.now() - started < 5000, 'the AI is ended at once, not after it finishes');
  assert.equal(session.busy, false);
});

test('only the two newest screenshots stay on disk', async () => {
  for (let i = 0; i < 3; i++) await ask('plain', { question: `q${i}`, image: SCREEN });
  assert.deepEqual(readdirSync(shop.work).filter((f) => f.startsWith('screen-')).sort(), ['screen-2.png', 'screen-3.png']);
  assert.ok(existsSync(prompts()[2].image));
});

test('a screenshot has to be a real PNG or JPEG', async () => {
  assert.equal(decodeImage(''), null);
  assert.equal(decodeImage(undefined), null);
  assert.equal(decodeImage(SCREEN)?.ext, 'png');
  assert.equal(decodeImage('data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64'))?.ext, 'jpg');
  for (const bad of ['data:text/html;base64,PGI+', 'data:image/png;base64,' + Buffer.from('<svg onload=alert(1)>').toString('base64'), 'data:image/svg+xml;base64,PHN2Zz4=', 'http://example.com/a.png', 42, { a: 1 }]) {
    assert.throws(() => decodeImage(bad), UnstuckError, String(bad));
  }
  await assert.rejects(session.ask({ question: 'q', image: 'data:image/png;base64,AAAA' }), /not a PNG or JPEG/);
  assert.equal(session.busy, false);
});

test('very long questions and pasted text are cut, not refused', async () => {
  const turn = await ask('plain', { question: 'q'.repeat(10_000), note: 'n'.repeat(50_000) });
  assert.equal(turn.question.length, 4000);
  assert.ok(prompts()[0].prompt.length < 40_000);
});
