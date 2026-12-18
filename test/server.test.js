import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { commandProvider } from '../src/ai.js';
import { startServer } from '../src/server.js';
import { createSession } from '../src/session.js';
import { UnstuckError } from '../src/util.js';
import { VERSION } from '../src/version.js';
import { SCREEN_PNG } from './helpers/fake-screen.js';
import { FAKE_AI, tempShop, withEnv } from './helpers/project.js';

const SCREEN = 'data:image/png;base64,' + readFileSync(SCREEN_PNG).toString('base64');
/** @type {ReturnType<typeof tempShop>} */
let shop;
/** @type {ReturnType<typeof createSession>} */
let session;
/** @type {Awaited<ReturnType<typeof startServer>>} */
let server;
/** @type {{ type: string, [k: string]: any }[]} */
let events;
let left = 0;
beforeEach(async () => {
  shop = tempShop();
  events = [];
  left = 0;
  session = createSession({ root: shop.root, provider: commandProvider(FAKE_AI), tmpDir: shop.work, env: shop.env });
  server = await startServer({ session, root: shop.root, onEvent: (e) => events.push(e), onLeave: () => left++, leaveAfterMs: 250 });
});
afterEach(async () => {
  await server.close();
  shop.clean();
});

/**
 * One request to the help window's server. node:http is used so a test can send any Host header.
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, token?: string | null, json?: unknown, onRequest?: (req: import('node:http').ClientRequest) => void }} [o]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, text: string, json: any, lines: any[] }>}
 */
function call(path, o = {}) {
  return new Promise((resolve, reject) => {
    const body = o.json !== undefined ? JSON.stringify(o.json) : o.body;
    const headers = {
      ...(o.token === null ? {} : { 'x-unstuck-token': o.token ?? server.token }),
      ...(o.json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...o.headers,
    };
    const req = request({ host: '127.0.0.1', port: server.port, path, method: o.method ?? (body === undefined ? 'GET' : 'POST'), headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        const parse = (/** @type {string} */ s) => {
          try {
            return JSON.parse(s);
          } catch {
            return null;
          }
        };
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: parse(text), lines: text.split('\n').filter(Boolean).map(parse) });
      });
    });
    req.on('error', reject);
    o.onRequest?.(req);
    req.end(body);
  });
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** @param {string} mode @param {object} body */
const ask = (mode, body) => withEnv({ FAKE_AI_MODE: mode }, () => call('/api/ask', { json: body }));

test('the window\'s files are served, with headers that keep other content out', async () => {
  const page = await call('/', { token: null });
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(page.text, /<script type="module" src="app\.js"><\/script>/);
  assert.equal(page.headers['content-security-policy'], "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.doesNotMatch(page.text, /<script(?![^>]*src=)|\son\w+=|style="/, 'no inline script or style: the policy above would block it');
  for (const [path, type] of [
    ['/app.js', 'text/javascript; charset=utf-8'],
    ['/md.js', 'text/javascript; charset=utf-8'],
    ['/i18n.js', 'text/javascript; charset=utf-8'],
    ['/tick.js', 'text/javascript; charset=utf-8'],
    ['/style.css', 'text/css; charset=utf-8'],
    ['/favicon.svg', 'image/svg+xml'],
  ]) {
    const r = await call(path, { token: null });
    assert.deepEqual([r.status, r.headers['content-type']], [200, type], path);
  }
  for (const path of ['/package.json', '/../package.json', '/%2e%2e/src/cli.js', '/web/app.js', '/index.html']) assert.equal((await call(path)).status, 404, path);
});

test('the API needs the secret from the window\'s address', async () => {
  assert.equal((await call('/api/state', { token: null })).status, 403);
  assert.equal((await call('/api/state', { token: 'x'.repeat(server.token.length) })).status, 403);
  assert.equal((await call('/api/state', { token: '' })).status, 403);
  assert.equal((await call(`/api/state?t=${server.token}`, { token: null })).status, 403, 'the address alone is not enough for the API');
  const ok = await call('/api/state');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { version: VERSION, project: 'stuck-shop', root: shop.root, ai: 'fake-ai.js', backups: [], platform: process.platform, busy: false, turns: [] });
  assert.equal(server.url, `http://127.0.0.1:${server.port}/?t=${server.token}`);
  assert.ok(server.token.length >= 32);
});

test('requests that come through another site\'s name or page are refused', async () => {
  const state = (/** @type {Record<string, string>} */ headers) => call('/api/state', { headers }).then((r) => r.status);
  assert.equal(await state({ host: `evil.example:${server.port}` }), 403, 'a made-up host name pointing at 127.0.0.1');
  assert.equal(await state({ host: '127.0.0.1' }), 403);
  assert.equal(await state({ origin: 'http://evil.example' }), 403);
  assert.equal(await state({ origin: 'null' }), 403);
  assert.equal(await state({ host: `localhost:${server.port}`, origin: `http://localhost:${server.port}` }), 200);
  assert.equal(await state({ origin: `http://127.0.0.1:${server.port}` }), 200);
  assert.equal((await call('/', { token: null, headers: { host: 'evil.example' } })).status, 403);
});

test('only JSON posts are taken, so a form on another page cannot ask or fix', async () => {
  assert.equal((await call('/api/ask', { body: '{"question":"q"}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call('/api/fix', { body: 'turn=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await call('/api/ask', { method: 'GET' })).status, 405);
  assert.deepEqual((await call('/api/ask', { body: '{not json', headers: { 'content-type': 'application/json' } })).json, { error: 'the request is not valid JSON' });
  assert.equal((await call('/api/ask', { body: '[1]', headers: { 'content-type': 'application/json' } })).status, 400);
  assert.equal((await call('/api/nothing', { json: {} })).status, 404);
  assert.deepEqual(events, []);
});

test('asking streams what the AI is doing and ends with the answer', async () => {
  const r = await ask('shop', { question: 'Why is my cart empty?', image: SCREEN, uiLang: 'en' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/x-ndjson; charset=utf-8');
  assert.deepEqual(
    r.lines.filter((l) => l.type !== 'activity').map((l) => l.type),
    ['files', 'turn'],
  );
  assert.deepEqual(r.lines.find((l) => l.type === 'files').files, ['public/cart.js', 'server.js']);
  const turn = r.lines.at(-1).turn;
  assert.equal(turn.fix.status, 'ready');
  assert.equal(turn.marks.length, 1);
  assert.deepEqual(
    events.map((e) => e.type),
    ['ask', 'answer'],
  );
  assert.equal(events[0].question, 'Why is my cart empty?');
  assert.equal((await call('/api/state')).json.turns.length, 1);
});

test('fix and undo go through the API, and mistakes get a plain message', async () => {
  const before = readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8');
  const { turn } = (await ask('shop', { question: 'fix?' })).lines.at(-1);

  const fixed = await call('/api/fix', { json: { turn: turn.id } });
  assert.equal(fixed.json.turn.fix.status, 'applied');
  assert.match(readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8'), /cart\.products/);
  assert.deepEqual(await call('/api/fix', { json: { turn: turn.id } }).then((r) => [r.status, r.json]), [400, { error: 'this change is already applied' }]);
  assert.deepEqual(await call('/api/fix', { json: { turn: 99 } }).then((r) => [r.status, r.json]), [400, { error: 'that answer is no longer here' }]);
  assert.equal((await call('/api/fix', { json: {} })).status, 400);

  const undone = await call('/api/undo', { json: { turn: turn.id } });
  assert.deepEqual([undone.json.restored, undone.json.skipped, undone.json.turn.fix.status], [['public/cart.js'], [], 'undone']);
  assert.equal(readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8'), before);
  assert.deepEqual(
    events.map((e) => e.type),
    ['ask', 'answer', 'fix', 'undo'],
  );
  assert.deepEqual(events[2].files, ['public/cart.js']);

  assert.deepEqual((await call('/api/reset', { json: {} })).json, { ok: true });
  assert.deepEqual((await call('/api/state')).json.turns, []);
});

test('an AI that fails is reported in the stream, not as a broken page', async () => {
  const r = await ask('fail', { question: 'q' });
  assert.equal(r.status, 200);
  assert.equal(r.lines.at(-1).type, 'error');
  assert.match(r.lines.at(-1).message, /did not answer \(exit 1\)\. Failed to authenticate/);
  assert.equal(r.lines.at(-1).stopped, false);
  const bad = await ask('plain', { question: 'q', image: 'data:image/png;base64,AAAA' });
  assert.match(bad.lines.at(-1).message, /not a PNG or JPEG/);
});

test('one question at a time, and Stop ends it', async () => {
  const slow = ask('slow', { question: 'q' });
  await sleep(400);
  assert.equal((await call('/api/state')).json.busy, true);
  assert.equal((await call('/api/ask', { json: { question: 'another' } })).status, 409);
  assert.deepEqual((await call('/api/stop', { json: {} })).json, { ok: true });
  const r = await slow;
  assert.deepEqual(r.lines.at(-1), { type: 'error', message: 'stopped', stopped: true });
  assert.equal((await call('/api/state')).json.busy, false);
});

test('closing the window while the AI works stops the AI', async () => {
  /** @type {import('node:http').ClientRequest | undefined} */
  let req;
  const gone = withEnv({ FAKE_AI_MODE: 'slow' }, () => call('/api/ask', { json: { question: 'q' }, onRequest: (r) => (req = r) })).catch(() => 'closed');
  await sleep(400);
  assert.equal(session.busy, true);
  req?.destroy();
  assert.equal(await gone, 'closed');
  for (let i = 0; i < 50 && session.busy; i++) await sleep(100);
  assert.equal(session.busy, false);
});

test('when the window says goodbye, unstuck stops — unless the window comes back', async () => {
  assert.equal((await call('/api/bye?t=wrong', { method: 'POST', token: null })).status, 403);
  await sleep(350);
  assert.equal(left, 0);

  // A reload: goodbye, then the page asks for its state again.
  assert.equal((await call(`/api/bye?t=${server.token}`, { method: 'POST', token: null, body: '', headers: { 'content-type': 'text/plain;charset=UTF-8' } })).status, 200);
  await sleep(50);
  await call('/api/state');
  await sleep(350);
  assert.equal(left, 0, 'a reload does not stop unstuck');

  // The window was closed.
  await call(`/api/bye?t=${server.token}`, { method: 'POST', token: null });
  await call(`/api/bye?t=${server.token}`, { method: 'POST', token: null });
  await sleep(450);
  assert.equal(left, 1);
});

test('a port that is taken gets a plain message', async () => {
  await assert.rejects(startServer({ session, root: shop.root, port: server.port }), (e) => e instanceof UnstuckError && /port \d+ is already in use; leave out --port/.test(e.message));
});
