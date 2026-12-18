// The help window, driven in a real (headless) Chrome or Edge. The screen that is "shared" is a picture
// (test/fixtures/screen.png), and the AI is a stand-in program, so nothing leaves this computer.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, test } from 'node:test';
import { commandProvider, fallbackProvider } from '../src/ai.js';
import { UnstuckError } from '../src/util.js';
import { startServer } from '../src/server.js';
import { createSession } from '../src/session.js';
import { findBrowser, launchBrowser } from './helpers/chrome.js';
import { fakeScreenScript } from './helpers/fake-screen.js';
import { FAKE_AI, tempShop, withEnv } from './helpers/project.js';

const skip = findBrowser() ? false : 'no Chrome or Edge on this computer (set CHROME_PATH)';
/** @type {Awaited<ReturnType<typeof launchBrowser>>} */
let browser;
/** @type {(() => Promise<void>)[]} */
let cleanups = [];
before(async () => {
  if (!skip) browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});
afterEach(async () => {
  for (const clean of cleanups.reverse()) await clean();
  cleanups = [];
});

/**
 * A project, unstuck serving it, and its help window open in the browser.
 * @param {{ lang?: string, surface?: 'window' | 'monitor' | 'browser', deny?: boolean, leaveAfterMs?: number, provider?: import('../src/ai.js').Provider }} [o]
 */
async function open(o = {}) {
  const shop = tempShop();
  const session = createSession({ root: shop.root, provider: o.provider ?? commandProvider(FAKE_AI), tmpDir: shop.work, env: shop.env });
  const state = { left: 0 };
  const server = await startServer({ session, root: shop.root, onLeave: () => state.left++, leaveAfterMs: o.leaveAfterMs ?? 60_000 });
  const page = await browser.newPage({ width: 460, height: 820, before: fakeScreenScript({ surface: o.surface, deny: o.deny }) });
  cleanups.push(async () => {
    await page.close();
    await server.close();
    shop.clean();
  });
  await page.goto(`${server.url}&lang=${o.lang ?? 'en'}`);
  await page.waitFor('window.unstuck?.ready');
  const $ = (/** @type {string} */ sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const ui = {
    page,
    shop,
    session,
    server,
    state,
    /** @param {string} sel @returns {Promise<string>} */
    text: (sel) => page.eval(`${$(sel)}?.textContent ?? null`),
    /** @param {string} sel @returns {Promise<number>} */
    count: (sel) => page.eval(`document.querySelectorAll(${JSON.stringify(sel)}).length`),
    /** @param {string} sel @returns {Promise<boolean>} */
    visible: (sel) => page.eval(`(() => { const e = ${$(sel)}; return !!e && e.getClientRects().length > 0; })()`),
    /** @param {string} sel */
    click: (sel) => page.eval(`${$(sel)}.click()`),
    /** @param {string} text */
    type: (text) => page.eval(`(() => { const q = ${$('#question')}; q.value = ${JSON.stringify(text)}; q.dispatchEvent(new Event('input')); })()`),
    async share() {
      await ui.click('#share');
      await page.waitFor(`!${$('#screen-on')}.hidden && ${$('#live')}.textContent !== ''`);
    },
    /** Type a question, press Ask, wait for the answer (or the error) to be on the page. @param {string} question */
    async ask(question) {
      const turns = await ui.count('.turn:not(#pending)');
      await ui.type(question);
      await ui.click('#ask');
      await page.waitFor(`document.querySelectorAll('.turn:not(#pending)').length > ${turns} && !document.getElementById('pending')`, 30_000);
    },
    /** What the stand-in AI was sent. */
    prompts: () =>
      readdirSync(shop.log)
        .sort()
        .map((f) => JSON.parse(readFileSync(join(shop.log, f), 'utf8'))),
    cart: () => readFileSync(join(shop.root, 'public', 'cart.js'), 'utf8'),
  };
  return ui;
}
/**
 * @param {string} name
 * @param {string} mode  how the stand-in AI behaves
 * @param {(t: import('node:test').TestContext) => Promise<void>} fn
 */
const windowTest = (name, mode, fn) => test(name, { skip, timeout: 120_000 }, (t) => withEnv({ FAKE_AI_MODE: mode }, () => fn(t)));
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** Width and height of a PNG file. @param {string} file */
const pngSize = (file) => {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

windowTest('share the screen, ask, read the answer, press Fix, then Undo', 'shop', async () => {
  const ui = await open();
  await withEnv({ FAKE_AI_LOG: ui.shop.log }, async () => {
    assert.equal(await ui.text('#hero-title'), 'Stuck? Show me your screen.');
    assert.equal(await ui.text('#project'), 'stuck-shop');
    assert.equal(await ui.text('#ai'), 'fake-ai.js');
    assert.equal(await ui.page.eval('location.search'), '', 'the secret is taken out of the address, so it is not in a screenshot of this window');
    assert.equal(await ui.page.eval('document.title'), 'unstuck · stuck-shop');
    assert.equal(await ui.count('.chip'), 0);

    await ui.share();
    assert.equal(await ui.page.eval('window.fakeScreen.calls'), 1);
    assert.equal(await ui.text('#surface'), 'Sharing one window');
    assert.equal(await ui.text('#live'), 'Live');
    assert.equal(await ui.visible('#screen-off'), false);
    assert.equal(await ui.visible('#screen-warn'), false);
    assert.equal(await ui.text('.chip'), "What's wrong here?");

    const before = ui.cart();
    await ui.ask('Why is my cart empty?');
    assert.deepEqual(ui.page.errors, []);
    assert.equal(await ui.text('.q-text'), 'Why is my cart empty?');
    assert.equal(await ui.count('.q .thumb img'), 1);
    assert.match(await ui.text('.turn .md'), /^What I see: The screen shows "Cannot read properties of undefined \(reading 'map'\)" at cart\.js:7:25\./);
    assert.equal(await ui.text('.md pre code'), 'const rows = cart.products.map(');
    assert.equal(await ui.text('.md pre .copy'), 'Copy');
    assert.equal(await ui.count('.md ol > li'), 2);

    // The screenshot that was sent is the shared picture at its full size.
    const sent = ui.prompts();
    assert.equal(sent.length, 2);
    assert.deepEqual(pngSize(sent[0].image), [1280, 720]);
    assert.match(sent[0].prompt, /Write the answer in the language of the question/);

    // The place the AI points at is drawn on the screenshot.
    assert.deepEqual(await ui.page.eval(`(() => { const m = document.querySelector('.shot .mark'); return [m.style.left, m.style.top, m.style.width, m.style.height, m.textContent]; })()`), ['1.9%', '86%', '96.2%', '10.7%', '1']);
    assert.equal(await ui.text('.shot figcaption'), '1The error');

    // The change is shown before anything is changed.
    assert.equal(await ui.text('.fix-head'), 'I can make this change for you');
    assert.equal(await ui.text('.file-name'), 'public/cart.js+1−1');
    assert.equal(await ui.text('.dl.del code'), 'const rows = cart.items.map(');
    assert.equal(await ui.text('.dl.add code'), 'const rows = cart.products.map(');
    assert.equal(await ui.text('.dl.del .no'), '7');
    assert.equal(ui.cart(), before);
    assert.equal(await ui.text('.meta'), 'fake-ai.js · 0s · read public/cart.js, server.js');
    assert.equal(await ui.text('.chip'), 'I did it. Look again');

    await ui.click('.fix-btn');
    await ui.page.waitFor(`document.querySelector('.undo-btn')`);
    assert.match(ui.cart(), /cart\.products\.map/);
    assert.match(await ui.text('.fix-state'), /^✓ Changed\. The original is kept in .*backups.*stuck-shop$/);
    assert.equal(await ui.count('.fix-btn'), 0);

    await ui.click('.undo-btn');
    await ui.page.waitFor(`document.querySelector('.fix-state')?.textContent.startsWith('Undone')`);
    assert.equal(ui.cart(), before);
    assert.equal(await ui.count('.fix-btn'), 1, 'an undone change can be applied again');
    assert.deepEqual(ui.page.errors, []);
  });
});

windowTest('a Korean window asks for a Korean answer, and the language can be switched', 'shop', async () => {
  const ui = await open({ lang: 'ko' });
  await withEnv({ FAKE_AI_LOG: ui.shop.log }, async () => {
    assert.equal(await ui.text('#hero-title'), '막혔나요? 화면을 보여 주세요.');
    assert.equal(await ui.text('#share'), '화면 공유');
    assert.equal(await ui.page.eval('document.documentElement.lang'), 'ko');
    await ui.share();
    assert.equal(await ui.text('.chip'), '여기 뭐가 문제야?');
    await ui.click('.chip');
    await ui.page.waitFor(`document.querySelector('.turn[data-id] .md')`, 30_000);
    assert.match(ui.prompts()[0].prompt, /## The question\n\n여기 뭐가 문제야\?[\s\S]*Write the answer in Korean\./);
    assert.match(await ui.text('.turn .md'), /^보이는 것: 화면에/);
    assert.equal(await ui.text('.fix-btn'), '고쳐 줘');
    assert.equal(await ui.text('.fix-head'), '이 부분은 제가 고칠 수 있습니다');

    await ui.click('#lang');
    assert.equal(await ui.text('.fix-btn'), 'Fix it for me');
    assert.equal(await ui.text('#ask'), 'Ask');
    assert.match(await ui.text('.turn .md'), /^보이는 것: 화면에/, 'the answer itself stays as it was written');
    assert.equal(await ui.page.eval(`localStorage.getItem('unstuck-lang')`), 'en');
    assert.deepEqual(ui.page.errors, []);
  });
});

windowTest('what the AI writes cannot run in the window', 'xss', async () => {
  const ui = await open();
  await ui.share();
  await ui.ask('anything');
  await sleep(300);
  assert.equal(await ui.page.eval('window.pwned'), undefined);
  assert.equal(await ui.count('.turn .a img:not(.shot img), .turn .a script, .md b, .md a, .md [onclick], .md [onerror]'), 0);
  assert.match(await ui.text('.turn .md p'), /^<img src=x onerror="window\.pwned=1"> <script>window\.pwned=1<\/script> \[click\]\(javascript:window\.pwned=1\)$/);
  assert.equal(await ui.text('.md pre code'), '<b onclick="window.pwned=1">code</b>');
  assert.equal(await ui.text('.shot figcaption span'), '1<b>bold</b>');
  assert.equal(await ui.count('.shot figcaption span b'), 1, 'only the number badge is an element');
  assert.deepEqual(ui.page.errors, []);
});

windowTest('whole screen shared: the picture from before you came to the help window is what gets sent', 'plain', async () => {
  const ui = await open({ surface: 'monitor' });
  await withEnv({ FAKE_AI_LOG: ui.shop.log }, async () => {
    // You are in your editor: the help window is not in front.
    await ui.page.eval('document.hasFocus = () => false');
    await ui.share();
    assert.equal(await ui.text('#surface'), 'Sharing the whole screen');
    await ui.page.waitFor('window.unstuck.state.awayFrame != null');
    await ui.page.waitFor('window.unstuck.debug.workerTicks > 1');
    assert.equal(await ui.text('#live'), 'Live');
    // You click the help window: now the screen shows the help window itself (here: a black picture).
    await ui.page.eval(`(() => {
      document.hasFocus = () => true;
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      c.getContext('2d').fillRect(0, 0, 1280, 720);
      window.fakeScreen.picture = c;
    })()`);
    await ui.page.waitFor(`document.getElementById('live').textContent === 'From when you were last in your app'`);
    await sleep(700);
    assert.equal(await ui.visible('#screen-warn'), false, 'the preview shows the kept picture, not the black one');
    await ui.ask('what is wrong?');
    // The picture that was sent still has the red error box of the app.
    const [r, g, b] = await ui.page.eval(`(async () => {
      const img = new Image();
      img.src = [...window.unstuck.state.shots.values()][0];
      await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(Math.round(c.width * 0.9), Math.round(c.height * 0.91), 1, 1).data].slice(0, 3);
    })()`);
    assert.ok(r > 140 && g < 90 && b < 90, `expected the red of the error box, got rgb(${r}, ${g}, ${b})`);
    assert.deepEqual(pngSize(ui.prompts()[0].image), [1280, 720]);
  });
});

windowTest('a black picture (a minimized window) gets a warning', 'plain', async () => {
  const ui = await open();
  await ui.share();
  assert.equal(await ui.visible('#screen-warn'), false);
  await ui.page.eval(`(() => { const c = document.createElement('canvas'); c.width = 640; c.height = 360; c.getContext('2d').fillRect(0, 0, 640, 360); window.fakeScreen.picture = c; })()`);
  await ui.page.waitFor(`!document.getElementById('screen-warn').hidden`);
  assert.match(await ui.text('#screen-warn'), /^The shared picture is black\./);
});

windowTest('sharing that is refused or ends is said in words, and can be started again', 'plain', async () => {
  const refused = await open({ deny: true });
  await refused.click('#share');
  await refused.page.waitFor(`!document.getElementById('share-error').hidden`);
  assert.equal(await refused.text('#share-error'), 'Screen sharing was cancelled. Press the button to try again.');
  assert.equal(await refused.visible('#screen-on'), false);

  const ui = await open();
  await ui.share();
  // The browser's own "Stop sharing" bar was pressed.
  await ui.page.eval(`(() => { const t = window.fakeScreen.track; t.stop(); t.dispatchEvent(new Event('ended')); })()`);
  await ui.page.waitFor(`!document.getElementById('share-error').hidden`);
  assert.equal(await ui.text('#share-error'), 'Screen sharing ended.');
  assert.equal(await ui.visible('#screen-off'), true);
  assert.equal(await ui.count('.chip'), 0);
  await ui.share();
  assert.equal(await ui.page.eval('window.fakeScreen.calls'), 2);
  await ui.click('#stop-share');
  assert.equal(await ui.visible('#screen-off'), true);
  assert.equal(await ui.page.eval('window.unstuck.state.share'), null);
  assert.deepEqual(ui.page.errors, []);
});

windowTest('a question without a screen works; an empty box does nothing; Enter sends', 'plain', async () => {
  const ui = await open();
  await withEnv({ FAKE_AI_LOG: ui.shop.log }, async () => {
    await ui.click('#ask');
    await sleep(200);
    assert.equal(await ui.count('.turn'), 0);
    assert.equal(existsSync(ui.shop.log), false, 'nothing was sent');

    const key = (/** @type {string} */ init) => ui.page.eval(`document.getElementById('question').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ${init} }))`);
    await ui.type('how do I start it?');
    await key('shiftKey: true');
    await key('isComposing: true');
    await sleep(200);
    assert.equal(await ui.count('.turn'), 0, 'Shift+Enter is a new line, and Enter that finishes a Korean syllable does not send');
    await key('');
    await ui.page.waitFor(`document.querySelector('.turn[data-id] .md')`, 30_000);

    assert.equal(await ui.text('.q-text'), 'how do I start it?');
    assert.equal(await ui.count('.thumb'), 0);
    assert.equal(await ui.count('.shot'), 0);
    assert.equal(await ui.count('.fix'), 0);
    assert.equal(await ui.text('.md pre code'), 'npm start');
    assert.equal(await ui.page.eval(`document.querySelector('.md pre').dataset.lang`), 'sh');
    assert.equal(await ui.page.eval(`document.getElementById('question').value`), '');
    assert.equal(ui.prompts()[0].image, '');
    assert.equal(await ui.visible('.screen.compact #share'), true, 'the share button stays in reach');
  });
});

windowTest('pasted text goes with the question, and "Look again" continues the conversation', 'echo', async () => {
  const ui = await open();
  await withEnv({ FAKE_AI_LOG: ui.shop.log }, async () => {
    await ui.share();
    assert.equal(await ui.visible('#note'), false);
    await ui.click('#toggle-note');
    assert.equal(await ui.visible('#note'), true);
    await ui.page.eval(`document.getElementById('note').value = 'Error: listen EADDRINUSE: address already in use :::3000'`);
    await ui.ask('it will not start');
    assert.match(ui.prompts()[0].prompt, /## Text the developer pasted\n\nError: listen EADDRINUSE: address already in use :::3000\n/);
    assert.equal(await ui.visible('#note'), false, 'the pasted text is used once');
    assert.equal(await ui.text('.turn .md'), 'questions so far: 0; applied: false');

    await ui.click('#look-again');
    await ui.page.waitFor(`document.querySelectorAll('.turn[data-id]').length === 2`, 30_000);
    assert.equal(await ui.page.eval(`document.querySelectorAll('.turn[data-id] .md')[1].textContent`), 'questions so far: 1; applied: false');
    assert.match(ui.prompts()[1].prompt, /## The question\n\nI did that\. Look at the screen again: is it fixed\?/);
    assert.doesNotMatch(ui.prompts()[1].prompt, /EADDRINUSE: address already in use[\s\S]*EADDRINUSE: address already in use/);

    await ui.click('#new-chat');
    await ui.page.waitFor(`document.querySelectorAll('.turn').length === 0`);
    assert.deepEqual(ui.session.turns(), []);
    assert.equal(await ui.visible('#new-chat'), false);
  });
});

windowTest('Stop ends a slow AI', 'slow', async () => {
  const ui = await open();
  await ui.type('take your time');
  await ui.click('#ask');
  await ui.page.waitFor(`document.querySelector('#pending .working')`);
  assert.equal(await ui.text('#ask'), 'Stop');
  assert.equal(await ui.text('#pending .status'), 'Thinking…');
  assert.equal(await ui.visible('#new-chat'), false);
  await sleep(400);
  await ui.click('#ask');
  await ui.page.waitFor(`document.querySelector('.turn:not(#pending) .a')`);
  assert.equal(await ui.text('.turn .a'), 'Stopped.');
  assert.equal(await ui.count('.a.error'), 0, 'stopping is not shown as a failure');
  assert.equal(await ui.text('#ask'), 'Ask');
  assert.equal(ui.session.busy, false);
});

windowTest('when the AI fails, its own words are shown', 'fail', async () => {
  const ui = await open();
  await ui.ask('hello');
  assert.match(await ui.text('.a.error'), /^That did not work: .*did not answer \(exit 1\)\. Failed to authenticate: please run \/login$/);
  assert.equal(await ui.text('#ask'), 'Ask');
  assert.deepEqual(ui.page.errors, []);
});

windowTest('when the first AI does not answer, the window says who gets the screenshot now', 'plain', async () => {
  const provider = fallbackProvider([{ id: 'first', label: 'First AI', run: async () => Promise.reject(new UnstuckError('First AI is not signed in.')) }, commandProvider(FAKE_AI)]);
  const ui = await open({ provider });
  assert.equal(await ui.text('#ai'), 'First AI');
  assert.equal(await ui.text('#privacy'), 'The screenshot is sent to First AI. If it does not answer, to fake-ai.js.');
  await ui.share();
  await ui.ask('what now?');
  assert.equal(await ui.text('#ai'), 'fake-ai.js');
  assert.equal(await ui.text('#privacy'), 'The screenshot is sent to fake-ai.js only.');
  assert.match(await ui.text('.turn[data-id] .meta'), /^fake-ai\.js · /);
  await ui.page.goto(ui.server.url + '&lang=en');
  await ui.page.waitFor('window.unstuck?.ready');
  assert.equal(await ui.text('#ai'), 'fake-ai.js', 'after a reload too');
  assert.equal(await ui.text('#privacy'), 'The screenshot is sent to fake-ai.js only.');
  assert.deepEqual(ui.page.errors, []);
});

windowTest('a reload keeps the conversation and unstuck; closing the window stops unstuck', 'plain', async () => {
  const ui = await open({ leaveAfterMs: 400 });
  await ui.ask('first');
  await ui.page.eval('location.reload()');
  await sleep(300);
  await ui.page.waitFor('window.unstuck?.ready');
  assert.equal(await ui.count('.turn[data-id]'), 1);
  assert.equal(await ui.text('.q-text'), 'first');
  assert.equal(await ui.page.eval('location.search'), '');
  await sleep(700);
  assert.equal(ui.state.left, 0);
  await ui.page.goto('about:blank');
  for (let i = 0; i < 40 && !ui.state.left; i++) await sleep(100);
  assert.equal(ui.state.left, 1);
});

windowTest('when unstuck is gone, the window says how to start it again', 'plain', async () => {
  const ui = await open();
  await ui.server.close();
  await ui.type('anyone there?');
  await ui.click('#ask');
  await ui.page.waitFor(`!document.getElementById('banner').hidden`);
  assert.equal(await ui.text('#banner'), 'unstuck is no longer running. Start it again in your terminal: npx unstuck');
});
