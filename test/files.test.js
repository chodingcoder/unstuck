import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { formatFileList, listProjectFiles, looksSecret, maskEnv, numberLines, readForAI, resolveInside } from '../src/files.js';

const work = mkdtempSync(join(tmpdir(), 'unstuck-files-'));
after(() => rmSync(work, { recursive: true, force: true }));
const root = join(work, 'project');
const write = (/** @type {string} */ rel, /** @type {string | Buffer} */ content) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
write('package.json', '{"name":"demo"}\n');
write('src/app.js', 'const a = 1;\nconst cartItems = [];\n');
write('src/deep/util.js', 'export const b = 2;\n');
write('public/cart.js', 'load(cartItems);\n');
write('node_modules/dep/index.js', 'module.exports = 1;\n');
write('.git/config', '[core]\n');
write('.github/workflows/ci.yml', 'on: push\n');
write('.vscode/settings.json', '{}\n');
write('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
write('data.txt', Buffer.from([0x61, 0x00, 0x62]));
write('.env', 'API_KEY=sk-secret-123\nexport DB_URL = "postgres://u:p@h/db"\n# a comment\nEMPTY=\n');
write('.env.local', 'TOKEN=abc\n');
write('certs/server.pem', '-----BEGIN PRIVATE KEY-----\n');
write('secrets.json', '{"password":"hunter2"}\n');
writeFileSync(join(work, 'outside.txt'), 'not yours\n');

test('the file list leaves out dependencies, hidden folders and pictures', () => {
  const { files, more } = listProjectFiles(root);
  const paths = files.map((f) => f.path);
  assert.equal(more, 0);
  for (const p of ['package.json', 'src/app.js', 'src/deep/util.js', 'public/cart.js', '.github/workflows/ci.yml', '.env']) assert.ok(paths.includes(p), `${p} is listed`);
  for (const p of ['node_modules/dep/index.js', '.git/config', '.vscode/settings.json', 'logo.png']) assert.ok(!paths.includes(p), `${p} is not listed`);
  // Files near the top come first, so a large project still shows its shape.
  assert.ok(paths.indexOf('package.json') < paths.indexOf('src/deep/util.js'));
});

test('a long file list is cut, and says so', () => {
  const { files, more } = listProjectFiles(root, { max: 3 });
  assert.equal(files.length, 3);
  assert.ok(more > 0);
  assert.match(formatFileList(files, more), /… and \d+ more files that are not listed/);
});

test('the file list is one line per folder, with the files edited last', () => {
  const now = Date.now();
  const text = formatFileList(
    [
      { path: 'package.json', size: 1, mtimeMs: now - 5 * 24 * 3600_000 },
      { path: 'src/app.js', size: 1, mtimeMs: now - 3 * 60_000 },
      { path: 'src/b.js', size: 1, mtimeMs: now - 2 * 3600_000 },
      { path: 'package-lock.json', size: 1, mtimeMs: now },
    ],
    0,
    now,
  );
  assert.equal(text, './ package.json  package-lock.json\nsrc/ app.js  b.js\nEdited last: src/app.js (3 min ago), src/b.js (2 h ago)');
  assert.equal(formatFileList([], 0), '(no files found)');
});

test('paths from the AI cannot leave the project', () => {
  assert.deepEqual(resolveInside(root, 'src/app.js'), { ok: true, abs: join(root, 'src', 'app.js'), rel: 'src/app.js' });
  assert.equal(/** @type {any} */ (resolveInside(root, '`./src\\app.js`')).rel, 'src/app.js');
  assert.equal(/** @type {any} */ (resolveInside(root, join(root, 'src', 'app.js'))).rel, 'src/app.js');
  // (On Linux and macOS "C:\\…" is just an odd file name inside the project.)
  for (const bad of ['../outside.txt', 'src/../../outside.txt', join(work, 'outside.txt'), '/etc/passwd', ...(process.platform === 'win32' ? ['C:\\Windows\\win.ini', '\\\\server\\share\\x.txt'] : [])]) {
    assert.equal(resolveInside(root, bad).ok, false, bad);
  }
  assert.deepEqual(resolveInside(root, 'node_modules/dep/index.js'), { ok: false, reason: 'in a folder unstuck does not open' });
  assert.deepEqual(resolveInside(root, '  '), { ok: false, reason: 'empty path' });
});

test('a link that points out of the project is not followed', (t) => {
  try {
    symlinkSync(join(work, 'outside.txt'), join(root, 'link.txt'));
  } catch {
    return t.skip('this computer does not let tests create links');
  }
  assert.deepEqual(resolveInside(root, 'link.txt'), { ok: false, reason: 'outside the project folder' });
  assert.match(readForAI(root, ['link.txt']).text, /not sent: outside the project folder/);
  rmSync(join(root, 'link.txt'));
});

test('files that hold secrets are recognised', () => {
  for (const p of ['.env', '.env.production', 'config/.ENV.local', 'server.pem', 'id_rsa', 'id_ed25519.pub', 'credentials.json', 'secrets.yaml', '.npmrc', 'my-service-account-key.json']) assert.ok(looksSecret(p), p);
  for (const p of ['env.js', 'src/environment.ts', 'keyboard.js', 'README.md', 'secretsanta.js']) assert.ok(!looksSecret(p), p);
});

test('a .env file keeps its names and loses its values', () => {
  assert.equal(maskEnv('API_KEY=sk-secret-123\nexport DB_URL = "x"\n# a comment\nEMPTY=\n'), 'API_KEY=<hidden>\nexport DB_URL =<hidden>\n# a comment\nEMPTY=\n');
});

test('lines are numbered the way the prompt describes', () => {
  assert.equal(numberLines('a\nb\n'), '1| a\n2| b');
  assert.equal(numberLines(Array.from({ length: 10 }, (_, i) => `l${i}`).join('\r\n')).split('\n')[0], ' 1| l0');
});

test('a requested file is sent with line numbers', () => {
  const r = readForAI(root, ['src/app.js']);
  assert.equal(r.text, '### src/app.js\n1| const a = 1;\n2| const cartItems = [];');
  assert.deepEqual(r.sent, ['src/app.js']);
  assert.deepEqual(r.refused, []);
});

test('a bare file name is found when only one file has it', () => {
  assert.deepEqual(readForAI(root, ['cart.js']).sent, ['public/cart.js']);
  assert.match(readForAI(root, ['nothing.js']).text, /there is no such file or folder/);
});

test('a folder is listed and a search finds lines', () => {
  const r = readForAI(root, ['src/', 'search: CARTITEMS', 'search: nowhere-to-be-found']);
  assert.match(r.text, /### src\/ \(folder\)\ndeep\/\napp\.js/);
  assert.match(r.text, /### search: CARTITEMS\npublic\/cart\.js:1: load\(cartItems\);\nsrc\/app\.js:2: const cartItems = \[\];/);
  assert.match(r.text, /no line in the project contains this text/);
  assert.deepEqual(r.sent, ['src/', 'search: CARTITEMS', 'search: nowhere-to-be-found']);
});

test('secrets do not reach the AI: values are hidden, key files are refused, a search skips them', () => {
  const r = readForAI(root, ['.env', '.env.local', 'certs/server.pem', 'secrets.json', 'search: sk-secret', 'search: hunter2']);
  assert.match(r.text, /### \.env \(the values are hidden; only the names are shown\)\n1\| API_KEY=<hidden>\n2\| export DB_URL =<hidden>/);
  assert.doesNotMatch(r.text, /sk-secret-123|postgres:|TOKEN=abc|PRIVATE KEY|password/);
  // The words searched for are the AI's own; what matters is that no line of a secret file comes back.
  assert.match(r.text, /### search: sk-secret\n\(no line in the project contains this text\)\n\n### search: hunter2\n\(no line in the project contains this text\)$/);
  assert.deepEqual(
    r.refused.map((x) => x.request),
    ['certs/server.pem', 'secrets.json'],
  );
});

test('pictures, binary files and files outside the project are not sent', () => {
  const r = readForAI(root, ['logo.png', 'data.txt', '../outside.txt', 'node_modules/dep/index.js']);
  assert.deepEqual(r.sent, []);
  assert.deepEqual(
    r.refused.map((x) => x.reason),
    ['not a text file', 'not a text file', 'outside the project folder', 'in a folder unstuck does not open'],
  );
  assert.doesNotMatch(r.text, /not yours|module\.exports/);
});

test('a very long file is cut at a line end, and a round has a size limit', () => {
  write('big.js', Array.from({ length: 4000 }, (_, i) => `const line${i} = ${i}; // padding padding`).join('\n') + '\n');
  const one = readForAI(root, ['big.js']);
  assert.match(one.text, /### big\.js \(only the first \d+ lines; the file is longer\)/);
  assert.ok(one.text.length < 80_000);
  assert.match(one.text.split('\n').at(-1) ?? '', /padding padding$/);
  const many = readForAI(root, ['big.js', 'big.js', 'big.js', 'big.js', 'src/app.js']);
  assert.deepEqual(many.refused, [{ request: 'src/app.js', reason: 'too much was already sent this round' }]);
  rmSync(join(root, 'big.js'));
});

test('files edited last are found by their time', () => {
  const old = new Date(Date.now() - 3 * 24 * 3600_000);
  utimesSync(join(root, 'package.json'), old, old);
  const { files, more } = listProjectFiles(root);
  const last = formatFileList(files, more).split('\n').at(-1) ?? '';
  assert.match(last, /^Edited last: /);
  assert.doesNotMatch(last, /package\.json/);
});
