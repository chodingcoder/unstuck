import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findAppBrowser, openWindow } from '../src/open.js';

test('the help window is opened as an app window, with the address and a size', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unstuck-open-'));
  try {
    // The "browser" is node running a script that writes down how it was started.
    const recorder = join(dir, 'recorder.mjs');
    const seen = join(dir, 'seen.json');
    writeFileSync(recorder, "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)));\n");
    const env = { ...process.env, UNSTUCK_BROWSER: process.execPath, UNSTUCK_BROWSER_ARGS: `"${recorder}" "${seen}" --profile-directory=Work` };
    assert.equal(findAppBrowser(env), process.execPath);
    assert.equal(openWindow('http://127.0.0.1:5123/?t=secret', { env }), 'window');
    for (let i = 0; i < 100 && !existsSync(seen); i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(JSON.parse(readFileSync(seen, 'utf8')), ['--profile-directory=Work', '--app=http://127.0.0.1:5123/?t=secret', '--window-size=460,820']);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a browser is looked for where each system keeps it', () => {
  assert.equal(findAppBrowser({ UNSTUCK_BROWSER: join(tmpdir(), 'no-such-browser') , PATH: '' }, 'linux'), null);
  assert.equal(findAppBrowser({ PROGRAMFILES: join(tmpdir(), 'no-such-folder') }, 'win32'), null);
  const dir = mkdtempSync(join(tmpdir(), 'unstuck-open-'));
  try {
    const exe = join(dir, 'my-chrome');
    writeFileSync(exe, '');
    assert.equal(findAppBrowser({ UNSTUCK_BROWSER: exe, PATH: '' }, 'linux'), exe, 'UNSTUCK_BROWSER comes first');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
