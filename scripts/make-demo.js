// Lays out the frames recorded by scripts/record-demo.js (docs/.demo-frames/<lang>/) and writes
// docs/demo.gif (English) or docs/demo.ko.gif (Korean), and for English also docs/hero.png.
// The frames are rendered in a local headless Chrome or Edge; scripts/make-gif.py (Python with Pillow) joins them.
//
//   node scripts/make-demo.js             English
//   node scripts/make-demo.js --lang ko
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser } from '../test/helpers/chrome.js';

const args = process.argv.slice(2);
const lang = args.includes('--lang') ? args[args.indexOf('--lang') + 1] : 'en';
const repo = fileURLToPath(new URL('..', import.meta.url));
const framesDir = join(repo, 'docs', '.demo-frames', lang);
if (!existsSync(join(framesDir, 'record.json'))) {
  console.error(`No recording in ${framesDir}. Run: node scripts/record-demo.js --lang ${lang}`);
  process.exit(1);
}
const record = JSON.parse(readFileSync(join(framesDir, 'record.json'), 'utf8'));
const files = readdirSync(framesDir);
/** The recorded frame with this name, e.g. "answer" -> "06-answer.png". @param {string} name */
const frame = (name) => files.find((f) => f.replace(/^\d+-/, '') === `${name}.png`);

const WORDS = {
  en: {
    steps: {
      start: ['Stuck. The cart page is empty and you cannot see why.', 2200],
      sharing: ['Run `npx unstuck` and share your screen.', 2000],
      question: ['Ask in your own words.', 1600],
      looking: ['The AI that is already on your computer looks at the screen…', 1300],
      reading: ['…and reads the files the screen points to.', 1800],
      answer: ['It tells you what it sees, why, and what to do.', 4200],
      marks: ['It marks the spot on your screen.', 2400],
      'fix-offer': ['The cause is in your code? It shows the change first.', 3000],
      fixed: ['One button changes the file. A backup is kept, and Undo puts it back.', 3000],
      'look-again': ['Reload, press “Look again”, and it checks the result.', 4200],
    },
    label: 'your screen, as you shared it',
    foot: (/** @type {any} */ r) => `A real run with ${r.ai} on examples/stuck-shop. The ${r.firstAnswerSeconds} s of waiting are cut.`,
    hero: {
      title: 'Stuck? Share your screen.',
      sub: 'The AI already on your computer looks at it and at your project, tells you what to do, and fixes your code when you press the button.',
      label: '← your screen\n\nthe help window →',
    },
  },
  ko: {
    steps: {
      start: ['막혔습니다. 장바구니가 비어 있는데 이유를 모르겠습니다.', 2200],
      sharing: ['`npx unstuck` 을 실행하고 화면을 공유합니다.', 2000],
      question: ['편하게 물어봅니다.', 1600],
      looking: ['내 컴퓨터에 이미 있는 AI가 화면을 보고…', 1300],
      reading: ['…화면이 가리키는 파일을 읽습니다.', 1800],
      answer: ['무엇이 보이는지, 왜 그런지, 무엇을 하면 되는지 알려 줍니다.', 4200],
      marks: ['화면에서 어디인지 표시해 줍니다.', 2400],
      'fix-offer': ['원인이 내 코드에 있으면, 바꿀 내용을 먼저 보여 줍니다.', 3000],
      fixed: ['버튼 하나로 파일을 고칩니다. 백업이 남고, 되돌리기로 원래대로 돌아갑니다.', 3000],
      'look-again': ['새로 고친 뒤 “다시 봐 줘”를 누르면 결과를 확인해 줍니다.', 4200],
    },
    label: '공유한 내 화면',
    foot: (/** @type {any} */ r) => `${r.ai} 실제 실행 기록 · examples/stuck-shop · 기다린 ${r.firstAnswerSeconds}초는 줄였습니다`,
    hero: { title: '', sub: '', label: '' },
  },
};
const words = WORDS[/** @type {'en' | 'ko'} */ (lang)] ?? WORDS.en;

const steps = Object.entries(words.steps)
  .map(([name, [text, ms]]) => ({ name, help: frame(name), text: String(text), ms: Number(ms) }))
  .filter((s) => s.help); // the "reading" line may have gone by too fast to record
const fixedAt = steps.findIndex((s) => s.name === 'look-again');
const frames = steps.map((s, i) => ({ help: s.help, screen: i >= fixedAt ? 'screen-fixed.png' : 'screen-broken.png', text: s.text }));
const data = {
  dir: pathToFileURL(framesDir).href + '/',
  frames,
  label: words.label,
  foot: words.foot(record),
  hero: { help: frame('answer'), screen: 'screen-broken.png', ...words.hero },
};

const work = mkdtempSync(join(tmpdir(), 'unstuck-gif-'));
const page_ = pathToFileURL(join(repo, 'scripts', 'demo.html')).href;
const browser = await launchBrowser({ args: ['--allow-file-access-from-files'] });
try {
  const page = await browser.newPage({ width: 1000, height: 640, scale: 1.5 });
  await page.goto(page_);
  await page.eval(`document.fonts.ready.then(() => demo.setup(${JSON.stringify(data)}))`);
  for (let i = 0; i < frames.length; i++) {
    await page.eval(`demo.show(${i})`);
    writeFileSync(join(work, `f${String(i).padStart(4, '0')}.png`), await page.screenshot());
  }
  writeFileSync(join(work, 'frames.json'), JSON.stringify({ durations: steps.map((s) => s.ms) }));
  if (page.errors.length) throw new Error(page.errors.join('\n'));
  if (lang === 'en') {
    const hero = await browser.newPage({ width: 1280, height: 640, scale: 1 });
    await hero.goto(page_);
    await hero.eval(`document.fonts.ready.then(() => demo.setup(${JSON.stringify(data)})).then(() => demo.hero())`);
    writeFileSync(join(repo, 'docs', 'hero.png'), await hero.screenshot());
    console.log('docs/hero.png: 1280x640');
  }
} finally {
  await browser.close();
}

const gif = join(repo, 'docs', lang === 'en' ? 'demo.gif' : `demo.${lang}.gif`);
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const r = spawnSync(python, [join(repo, 'scripts', 'make-gif.py'), work, gif], { stdio: 'inherit' });
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (r.status !== 0) {
  console.error('The gif was not written. It needs Python with Pillow: pip install pillow');
  process.exit(1);
}
console.log(`${frames.length} frames, ${(steps.reduce((a, s) => a + s.ms, 0) / 1000).toFixed(1)}s`);
