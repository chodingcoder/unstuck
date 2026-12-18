import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { applyPlan, backupsHome, diffView, planEdits, replaceOnce, undoApplied } from '../src/edits.js';
import { UnstuckError } from '../src/util.js';

const work = mkdtempSync(join(tmpdir(), 'unstuck-edits-'));
after(() => rmSync(work, { recursive: true, force: true }));
const root = join(work, 'project');
const env = { UNSTUCK_HOME: join(work, 'home') };
const write = (/** @type {string} */ rel, /** @type {string} */ content) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
const read = (/** @type {string} */ rel) => readFileSync(join(root, rel), 'utf8');
const CART = 'async function load() {\n  const cart = await get();\n  const rows = cart.items.map(\n    (item) => item.name,\n  );\n}\n';
/** @param {string} file @param {string} find @param {string} replace @param {boolean} [create] */
const edit = (file, find, replace, create = false) => ({ file, find, replace, create });
/** @param {ReturnType<typeof planEdits>} plan */
const ok = (plan) => {
  assert.ok(plan.ok, plan.ok ? '' : plan.reason);
  return plan.files;
};
/** @param {ReturnType<typeof planEdits>} plan */
const reason = (plan) => {
  assert.equal(plan.ok, false);
  return plan.ok ? '' : plan.reason;
};

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(env.UNSTUCK_HOME, { recursive: true, force: true });
  write('public/cart.js', CART);
});

test('a planned change shows what would happen and touches nothing', () => {
  const [file] = ok(planEdits(root, [edit('public/cart.js', 'const rows = cart.items.map(', 'const rows = cart.products.map(')]));
  assert.equal(file.path, 'public/cart.js');
  assert.equal(file.after, CART.replace('cart.items', 'cart.products'));
  assert.deepEqual([file.added, file.removed, file.isNew], [1, 1, false]);
  assert.deepEqual(
    file.lines.filter((l) => l.op !== ' '),
    [
      { op: '-', text: '  const rows = cart.items.map(', oldNo: 3 },
      { op: '+', text: '  const rows = cart.products.map(', newNo: 3 },
    ],
  );
  assert.equal(read('public/cart.js'), CART);
});

test('a change that does not fit the file is not offered', () => {
  assert.match(reason(planEdits(root, [edit('public/cart.js', 'const nothing = 1;', 'x')])), /were not found in the file/);
  write('twice.js', 'a();\nb();\na();\n');
  assert.match(reason(planEdits(root, [edit('twice.js', 'a();', 'c();')])), /appear more than once/);
  assert.match(reason(planEdits(root, [edit('missing.js', 'a', 'b')])), /missing\.js does not exist/);
  assert.match(reason(planEdits(root, [edit('public/cart.js', 'cart.items', 'cart.items')])), /already contain this change/);
  assert.match(reason(planEdits(root, [])), /no change was proposed/);
  assert.match(reason(planEdits(root, [edit('public', 'a', 'b')])), /is not a file/);
});

test('files outside the project and files with secrets are never edited', () => {
  writeFileSync(join(work, 'outside.js'), 'const a = 1;\n');
  write('.env', 'KEY=1\n');
  write('node_modules/dep/index.js', 'const a = 1;\n');
  assert.match(reason(planEdits(root, [edit('../outside.js', 'const a = 1;', 'const a = 2;')])), /outside the project folder/);
  assert.match(reason(planEdits(root, [edit(join(work, 'outside.js'), 'const a = 1;', 'const a = 2;')])), /outside the project folder/);
  assert.match(reason(planEdits(root, [edit('.env', 'KEY=1', 'KEY=2')])), /holds secrets/);
  assert.match(reason(planEdits(root, [edit('node_modules/dep/index.js', 'const a = 1;', 'const a = 2;')])), /does not open/);
  assert.match(reason(planEdits(root, [edit('../evil.js', '', 'x', true)])), /outside the project folder/);
  assert.equal(readFileSync(join(work, 'outside.js'), 'utf8'), 'const a = 1;\n');
});

test('small differences in spaces are forgiven, and the file keeps its own indentation', () => {
  // The AI dropped the indentation and added a space at a line end.
  const loose = ok(planEdits(root, [edit('public/cart.js', 'const rows = cart.items.map( \n(item) => item.name,', 'const rows = cart.products.map(\n  (p) => p.name,')]));
  assert.equal(loose[0].after, 'async function load() {\n  const cart = await get();\n  const rows = cart.products.map(\n    (p) => p.name,\n  );\n}\n');
  // The AI copied the line numbers it was shown.
  const numbered = ok(planEdits(root, [edit('public/cart.js', '3|   const rows = cart.items.map(', '3|   const rows = cart.products.map(')]));
  assert.equal(numbered[0].after, CART.replace('cart.items', 'cart.products'));
});

test('lines can be removed', () => {
  const [file] = ok(planEdits(root, [edit('public/cart.js', '  const cart = await get();\n', '')]));
  assert.equal(file.after, CART.replace('  const cart = await get();\n', ''));
  // The AI cannot write "and the line break too" between its tags: a line that is emptied goes away whole.
  assert.equal(ok(planEdits(root, [edit('public/cart.js', 'const cart = await get();', '')]))[0].after, CART.replace('  const cart = await get();\n', ''));
  assert.deepEqual(replaceOnce('a\n  b\nc', 'b', ''), { ok: true, text: 'a\nc' });
  assert.deepEqual(replaceOnce('a\n  b  \nc', '  b', ''), { ok: true, text: 'a\nc' });
  assert.deepEqual(replaceOnce('a\nb', 'b', ''), { ok: true, text: 'a' });
  assert.deepEqual(replaceOnce('a\nx\n\nb', 'x\n', ''), { ok: true, text: 'a\n\nb' });
  assert.deepEqual(replaceOnce('a = b + c;', ' + c', ''), { ok: true, text: 'a = b;' });
  assert.equal(replaceOnce('a', '  ', 'x').ok, false);
});

test('Windows line endings and a byte order mark are kept', () => {
  write('win.js', '﻿const a = 1;\r\nconst b = 2;\r\n');
  const [file] = ok(planEdits(root, [edit('win.js', 'const b = 2;', 'const b = 3;\nconst c = 4;')]));
  assert.equal(file.after, '﻿const a = 1;\r\nconst b = 3;\r\nconst c = 4;\r\n');
  assert.deepEqual([file.added, file.removed], [2, 1]);
});

test('several changes to one file are applied in order, and a new file can be created', () => {
  const files = ok(
    planEdits(root, [
      edit('public/cart.js', 'cart.items', 'cart.products'),
      edit('public/cart.js', '(item) => item.name', '(p) => p.name'),
      edit('src/new/helper.js', '', 'export const one = 1;', true),
    ]),
  );
  assert.equal(files.length, 2);
  assert.match(files[0].after, /cart\.products\.map\(\n {4}\(p\) => p\.name/);
  assert.deepEqual([files[1].path, files[1].isNew, files[1].after, files[1].added], ['src/new/helper.js', true, 'export const one = 1;\n', 1]);
  assert.match(reason(planEdits(root, [edit('public/cart.js', '', 'x', true)])), /already exists/);
  assert.match(reason(planEdits(root, [edit('src/thing', '', 'x', true)])), /does not look like a file name/);
});

test('one button does not rewrite the whole project', () => {
  for (let i = 0; i < 12; i++) write(`f${i}.js`, `const v = ${i};\n`);
  const many = Array.from({ length: 12 }, (_, i) => edit(`f${i}.js`, `const v = ${i};`, 'const v = 0;'));
  assert.match(reason(planEdits(root, many)), /too many files/);
  assert.match(reason(planEdits(root, Array.from({ length: 31 }, () => edit('f1.js', 'a', 'b')))), /too large/);
});

test('the lines around a change are shown, the rest is counted', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const view = diffView(before, before.replace('line 10\n', 'line ten\n'), 2);
  assert.deepEqual(
    view.map((l) => `${l.op}${l.text}`),
    ['…7', ' line 8', ' line 9', '-line 10', '+line ten', ' line 11', ' line 12', '…8'],
  );
  assert.deepEqual(view[3], { op: '-', text: 'line 10', oldNo: 10 });
  assert.deepEqual(view[5], { op: ' ', text: 'line 11', oldNo: 11, newNo: 11 });
  assert.deepEqual(diffView('', 'a\nb\n'), [
    { op: '+', text: 'a', newNo: 1 },
    { op: '+', text: 'b', newNo: 2 },
  ]);
});

test('applying a change backs the file up first, and undo puts it back', () => {
  const files = ok(planEdits(root, [edit('public/cart.js', 'cart.items', 'cart.products'), edit('src/helper.js', '', 'export const one = 1;', true)]));
  const applied = applyPlan(root, files, { name: 'stuck shop!', env, now: new Date('2026-12-16T03:04:05Z') });
  assert.equal(applied.backupDir, join(backupsHome(env), '20261216-030405-stuck_shop_'));
  assert.equal(read('public/cart.js'), CART.replace('cart.items', 'cart.products'));
  assert.equal(read('src/helper.js'), 'export const one = 1;\n');
  assert.equal(readFileSync(join(applied.backupDir, 'public', 'cart.js'), 'utf8'), CART);
  assert.ok(!existsSync(join(applied.backupDir, 'src', 'helper.js')), 'a new file has nothing to back up');

  assert.deepEqual(undoApplied(root, applied), { restored: ['public/cart.js', 'src/helper.js'], skipped: [] });
  assert.equal(read('public/cart.js'), CART);
  assert.ok(!existsSync(join(root, 'src', 'helper.js')));
});

test('a second change in the same second gets its own backup folder', () => {
  const now = new Date('2026-12-16T03:04:05Z');
  const a = applyPlan(root, ok(planEdits(root, [edit('public/cart.js', 'cart.items', 'cart.products')])), { name: 'shop', env, now });
  const b = applyPlan(root, ok(planEdits(root, [edit('public/cart.js', 'cart.products', 'cart.things')])), { name: 'shop', env, now });
  assert.notEqual(a.backupDir, b.backupDir);
  assert.equal(readFileSync(join(a.backupDir, 'public', 'cart.js'), 'utf8'), CART);
  assert.match(readFileSync(join(b.backupDir, 'public', 'cart.js'), 'utf8'), /cart\.products/);
});

test('if the file changed after the AI read it, nothing is written', () => {
  write('other.js', 'const a = 1;\n');
  const files = ok(planEdits(root, [edit('other.js', 'const a = 1;', 'const a = 2;'), edit('public/cart.js', 'cart.items', 'cart.products')]));
  write('public/cart.js', CART + '// edited by hand\n');
  assert.throws(() => applyPlan(root, files, { env }), (e) => e instanceof UnstuckError && /public\/cart\.js changed since the AI looked at it/.test(e.message));
  assert.equal(read('other.js'), 'const a = 1;\n');
  assert.ok(!existsSync(backupsHome(env)), 'no backup folder is left behind');

  const created = ok(planEdits(root, [edit('new.js', '', 'x', true)]));
  write('new.js', 'mine\n');
  assert.throws(() => applyPlan(root, created, { env }), /was created since the AI looked/);
  assert.equal(read('new.js'), 'mine\n');
});

test('undo leaves alone a file that was edited again after the fix', () => {
  write('other.js', 'const a = 1;\n');
  const applied = applyPlan(root, ok(planEdits(root, [edit('other.js', 'const a = 1;', 'const a = 2;'), edit('public/cart.js', 'cart.items', 'cart.products')])), { env });
  write('public/cart.js', read('public/cart.js') + '// more work\n');
  const result = undoApplied(root, applied);
  assert.deepEqual(result.restored, ['other.js']);
  assert.deepEqual(result.skipped, [{ path: 'public/cart.js', reason: 'it was edited again after the fix' }]);
  assert.equal(read('other.js'), 'const a = 1;\n');
  assert.match(read('public/cart.js'), /cart\.products[\s\S]*\/\/ more work/);
});

test('only the newest backups are kept', () => {
  for (let i = 0; i < 33; i++) {
    const next = i % 2 ? 'cart.items' : 'cart.products';
    const prev = i % 2 ? 'cart.products' : 'cart.items';
    applyPlan(root, ok(planEdits(root, [edit('public/cart.js', prev, next)])), { name: 'shop', env, now: new Date(Date.UTC(2026, 11, 16, 3, 0, i)) });
  }
  const kept = readdirSync(backupsHome(env)).sort();
  assert.equal(kept.length, 30);
  assert.equal(kept[0], '20261216-030003-shop');
});
