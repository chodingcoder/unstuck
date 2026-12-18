// Records the pictures in docs/ from a REAL run: the real help window, the AI that is on this computer,
// and the example project (examples/stuck-shop) with its bug. Nothing of your own screen is involved:
// the "screen" that is shared is a screenshot of the example shop's page, taken here.
//
//   node scripts/record-demo.js                 English, the first AI that answers
//   node scripts/record-demo.js --lang ko       Korean window, Korean question
//   node scripts/record-demo.js --ai codex
//
// It saves the frames to docs/.demo-frames/<lang>/ (not committed) and then runs scripts/make-demo.js,
// which lays them out and writes docs/demo.gif (or demo.ko.gif) and docs/hero.png.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickProvider } from '../src/ai.js';
import { startServer } from '../src/server.js';
import { createSession } from '../src/session.js';
import { VERSION } from '../src/version.js';
import { launchBrowser } from '../test/helpers/chrome.js';
import { fakeScreenScript } from '../test/helpers/fake-screen.js';

const args = process.argv.slice(2);
const opt = (/** @type {string} */ name, /** @type {string} */ fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const lang = opt('--lang', 'en');
const ai = opt('--ai', '');
const question = opt('--question', lang === 'ko' ? '장바구니가 왜 비어 있어?' : 'Why is my cart empty?');
const repo = fileURLToPath(new URL('..', import.meta.url));
const out = join(repo, 'docs', '.demo-frames', lang);
const WINDOW = { width: 460, height: 580 }; // the part of the help window that is shown in the picture

/** @param {string} from @param {string} to */
function copyDir(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const a = join(from, name);
    const b = join(to, name);
    if (statSync(a).isDirectory()) copyDir(a, b);
    else copyFileSync(a, b);
  }
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

const work = mkdtempSync(join(tmpdir(), 'unstuck-demo-'));
const root = join(work, 'stuck-shop');
const home = join(work, 'home');
copyDir(join(repo, 'examples', 'stuck-shop'), root);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const shopPort = 3918;
const shop = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: String(shopPort) }, stdio: 'ignore' });
for (let i = 0; ; i++) {
  try {
    await fetch(`http://localhost:${shopPort}/`);
    break;
  } catch (e) {
    if (i > 50) throw new Error('the example shop did not start');
    await sleep(100);
  }
}

// The backup folder is shown as "~/.unstuck/backups/…", the way it looks on a real computer, but is made in the work folder.
const env = { ...process.env, UNSTUCK_HOME: join(home, '.unstuck'), USERPROFILE: home, HOME: home };
const provider = pickProvider(ai || undefined);
const session = createSession({ root, provider, tmpDir: work, env });
const server = await startServer({ session, root });
const shopBrowser = await launchBrowser(); // a browser of its own: a second tab would put the help window in the background
const browser = await launchBrowser();
/** @type {Record<string, unknown>} */
const record = { unstuck: VERSION, lang, question, date: new Date().toISOString().slice(0, 10), platform: process.platform };
let failed = false;
try {
  const shopPage = await shopBrowser.newPage({ width: 1280, height: 720 });
  const shopShot = async (/** @type {string} */ name) => {
    await shopPage.goto(`http://localhost:${shopPort}/`);
    await sleep(700);
    const file = join(out, `screen-${name}.png`);
    writeFileSync(file, await shopPage.screenshot());
    return file;
  };
  const broken = await shopShot('broken');

  const page = await browser.newPage({ ...WINDOW, scale: 2, before: fakeScreenScript({ picture: broken }) });
  let n = 0;
  const frame = async (/** @type {string} */ name) => {
    await sleep(250);
    writeFileSync(join(out, `${String(++n).padStart(2, '0')}-${name}.png`), await page.screenshot());
    console.log(`  frame ${n}: ${name}`);
  };
  const center = (/** @type {string} */ sel) => page.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].at(-1)?.scrollIntoView({ block: 'center' })`);
  const answers = () => `document.querySelectorAll('.turn[data-id]').length`;

  await page.goto(`${server.url}&lang=${lang}`);
  await page.waitFor('window.unstuck?.ready');
  await frame('start');
  await page.eval(`document.getElementById('share').click()`);
  await page.waitFor(`!document.getElementById('screen-on').hidden && document.getElementById('live').textContent`);
  await sleep(700);
  await frame('sharing');
  await page.eval(`(() => { const q = document.getElementById('question'); q.value = ${JSON.stringify(question)}; q.dispatchEvent(new Event('input')); })()`);
  await frame('question');

  await page.eval(`document.getElementById('ask').click()`);
  await page.waitFor(`document.querySelector('#pending .status')?.textContent`);
  await frame('looking');
  // The line that says which files are being read comes and goes: catch it when it is there.
  let reading = false;
  for (const end = Date.now() + 300_000; Date.now() < end; await sleep(120)) {
    if (!reading && (await page.eval(`/public\\/|server\\.js/.test(document.querySelector('#pending .status')?.textContent ?? '')`))) {
      await frame('reading');
      reading = true;
    }
    if ((await page.eval(answers())) === 1 && !(await page.eval(`!!document.getElementById('pending')`))) break;
  }
  const first = session.turns()[0];
  if (!first) throw new Error('no answer: ' + (await page.eval(`document.querySelector('.turn .a')?.textContent`)));
  if (!reading) console.log('  (the "reading files" line went by too fast to catch)');
  await frame('answer');
  await center('.shot');
  await frame('marks');
  if (!first.fix) throw new Error('the AI answered without a change to apply; run it again');
  await center('.fix');
  await frame('fix-offer');
  await page.eval(`document.querySelector('.fix-btn').click()`);
  await page.waitFor(`document.querySelector('.undo-btn')`);
  await center('.fix');
  await frame('fixed');

  // The developer reloads the page: the screen that is shared changes.
  const fixedShot = readFileSync(await shopShot('fixed'));
  const rows = await shopPage.eval(`document.querySelectorAll('#rows tr').length`);
  await page.eval(`(async () => { const img = new Image(); img.src = 'data:image/png;base64,${fixedShot.toString('base64')}'; await img.decode(); window.fakeScreen.picture = img; })()`);
  await sleep(900);
  await page.eval(`document.getElementById('look-again').click()`);
  await page.waitFor(`${answers()} === 2 && !document.getElementById('pending')`, 300_000);
  await frame('look-again');
  const second = session.turns()[1];

  Object.assign(record, {
    ai: first.ai,
    firstAnswerSeconds: Math.round(first.ms / 1000),
    secondAnswerSeconds: Math.round(second.ms / 1000),
    filesRead: first.readFiles,
    change: first.fix.files.map((/** @type {any} */ f) => `${f.path} +${f.added} -${f.removed}`),
    productsOnThePageAfterTheFix: rows,
    firstAnswer: first.markdown,
    secondAnswer: second.markdown,
    pageErrors: page.errors,
  });
  if (rows !== 3) throw new Error(`after the fix the shop page shows ${rows} products, not 3`);
} catch (e) {
  failed = true;
  console.error(e instanceof Error ? e.message : e);
} finally {
  await browser.close();
  await shopBrowser.close();
  await server.close();
  shop.kill();
  writeFileSync(join(out, 'record.json'), JSON.stringify(record, null, 2) + '\n');
  await sleep(300);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
if (failed) process.exit(1);
console.log(`recorded with ${record.ai}: answer in ${record.firstAnswerSeconds}s, ${record.change}`);
if (!args.includes('--no-gif')) {
  const r = spawnSync(process.execPath, [join(repo, 'scripts', 'make-demo.js'), '--lang', lang], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
