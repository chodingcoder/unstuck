// @ts-check
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UnstuckError } from './util.js';
import { VERSION } from './version.js';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
const STATIC = /** @type {Record<string, string>} */ ({
  '/': 'index.html',
  '/app.js': 'app.js',
  '/md.js': 'md.js',
  '/i18n.js': 'i18n.js',
  '/tick.js': 'tick.js',
  '/style.css': 'style.css',
  '/favicon.svg': 'favicon.svg',
});
const TYPES = /** @type {Record<string, string>} */ ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' });
const MAX_BODY = 30_000_000;
const HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

/**
 * The help window's server. It listens on this computer only (127.0.0.1) and every request
 * to /api needs the secret that is in the window's address.
 * @param {{ session: ReturnType<typeof import('./session.js').createSession>, root: string, port?: number, onEvent?: (e: { type: string, [k: string]: any }) => void, onLeave?: () => void, leaveAfterMs?: number }} o
 * @returns {Promise<{ url: string, port: number, token: string, close: () => Promise<void> }>}
 */
export function startServer(o) {
  const token = randomBytes(24).toString('base64url');
  /** @type {NodeJS.Timeout | null} */
  let leaving = null;
  let port = 0;

  const tokenOk = (/** @type {unknown} */ given) => {
    if (typeof given !== 'string') return false;
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  /** Requests must be addressed to this server by its local name, so another site cannot reach it through a made-up host name. */
  const hostOk = (/** @type {import('node:http').IncomingMessage} */ req) => {
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
    const origin = req.headers.origin;
    return origin == null || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    /** @param {number} status @param {unknown} body */
    const json = (status, body) => {
      res.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      if (!hostOk(req)) return json(403, { error: 'this address is not allowed' });

      if (req.method === 'GET' && STATIC[url.pathname]) {
        const file = STATIC[url.pathname];
        res.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(file)] });
        res.end(readFileSync(join(WEB, file)));
        return;
      }
      if (!url.pathname.startsWith('/api/')) return json(404, { error: 'not found' });

      // The window says goodbye with a beacon, which cannot carry a header: the secret is in the address.
      if (req.method === 'POST' && url.pathname === '/api/bye') {
        if (!tokenOk(url.searchParams.get('t'))) return json(403, { error: 'wrong secret' });
        if (o.onLeave && !leaving) leaving = setTimeout(o.onLeave, o.leaveAfterMs ?? 4000);
        return json(200, { ok: true });
      }
      if (!tokenOk(req.headers['x-unstuck-token'])) return json(403, { error: 'wrong secret: open the address unstuck printed' });
      // Any other request means a window is (still or again) open.
      if (leaving) {
        clearTimeout(leaving);
        leaving = null;
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        return json(200, { version: VERSION, project: o.session.project(), root: o.root, ai: o.session.provider.label, backups: o.session.provider.backups ?? [], platform: process.platform, busy: o.session.busy, turns: o.session.turns() });
      }
      if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) return json(415, { error: 'send JSON' });
      const body = await readJsonBody(req);

      if (url.pathname === '/api/ask') {
        if (o.session.busy) return json(409, { error: 'the AI is still working on the last question' });
        res.writeHead(200, { ...HEADERS, 'content-type': 'application/x-ndjson; charset=utf-8' });
        const send = (/** @type {object} */ event) => {
          if (!res.writableEnded) res.write(JSON.stringify(event) + '\n');
        };
        o.onEvent?.({ type: 'ask', question: String(body.question ?? '') });
        // The window was closed or reloaded while the AI was working: stop the AI.
        res.on('close', () => {
          if (!res.writableEnded) o.session.stop();
        });
        try {
          const turn = await o.session.ask(body, {
            onActivity: (text) => send({ type: 'activity', text }),
            onFiles: (files) => send({ type: 'files', files }),
            onFallback: (failed, error, next) => {
              send({ type: 'fallback', failed, error, next });
              o.onEvent?.({ type: 'fallback', failed, error, next });
            },
          });
          send({ type: 'turn', turn });
          o.onEvent?.({ type: 'answer', ms: turn.ms, ai: turn.ai, fix: !!turn.fix });
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          send({ type: 'error', message, stopped: message === 'stopped' });
          o.onEvent?.({ type: 'error', message });
        }
        res.end();
        return;
      }
      if (url.pathname === '/api/stop') {
        o.session.stop();
        return json(200, { ok: true });
      }
      if (url.pathname === '/api/fix') {
        const turn = o.session.fix(body.turn);
        o.onEvent?.({ type: 'fix', files: turn.fix?.files.map((f) => f.path) ?? [], backupDir: turn.fix?.backupDir });
        return json(200, { turn });
      }
      if (url.pathname === '/api/undo') {
        const result = o.session.undo(body.turn);
        o.onEvent?.({ type: 'undo', restored: result.restored, skipped: result.skipped });
        return json(200, result);
      }
      if (url.pathname === '/api/reset') {
        o.session.reset();
        return json(200, { ok: true });
      }
      return json(404, { error: 'not found' });
    } catch (e) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (e instanceof UnstuckError) return json(400, { error: e.message });
      o.onEvent?.({ type: 'error', message: e instanceof Error ? e.stack || e.message : String(e) });
      return json(500, { error: 'unstuck hit a problem of its own; see the terminal' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(/** @type {any} */ (e).code === 'EADDRINUSE' ? new UnstuckError(`port ${o.port} is already in use; leave out --port to let unstuck pick a free one`) : e));
    server.listen(o.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/?t=${token}`,
        port,
        token,
        close: () =>
          new Promise((done) => {
            if (leaving) clearTimeout(leaving);
            o.session.stop();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<any>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new UnstuckError('the request is too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
        resolve(body);
      } catch {
        reject(new UnstuckError('the request is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}
