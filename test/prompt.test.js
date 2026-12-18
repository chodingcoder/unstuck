import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerLanguage, buildAskPrompt, DEFAULT_QUESTION, parseEdits, parseMarks, parseNeed, parseReply } from '../src/prompt.js';

const base = { projectFacts: 'Folder: shop', fileList: './ package.json  server.js', imagePath: null };

test('the prompt carries the question, the project and the screenshot path', () => {
  const p = buildAskPrompt({ ...base, question: 'Why is my cart empty?', imagePath: 'C:/tmp/screen-1.png', platform: 'win32' });
  assert.match(p, /## The question\n\nWhy is my cart empty\?/);
  assert.match(p, /Folder: shop/);
  assert.match(p, /\.\/ package\.json {2}server\.js/);
  assert.match(p, /It is also saved here: C:\/tmp\/screen-1\.png/);
  assert.match(p, /The developer uses Windows/);
  assert.match(p, /You must not change, create or delete anything/);
});

test('an empty question becomes "what is wrong on this screen"', () => {
  const p = buildAskPrompt({ ...base, question: '   ' });
  assert.ok(p.includes(DEFAULT_QUESTION));
  assert.match(p, /There is no screenshot this time/);
});

test('the answer language follows the question, then the window', () => {
  assert.equal(answerLanguage('장바구니가 왜 비어 있어?'), 'Korean');
  assert.equal(answerLanguage('Why?', 'ko'), 'the language of the question');
  assert.equal(answerLanguage('', 'ko'), 'Korean');
  assert.equal(answerLanguage('??'), 'English');
  assert.match(buildAskPrompt({ ...base, question: '왜 안 돼?' }), /Write the answer in Korean\./);
  assert.match(buildAskPrompt({ ...base, question: '', uiLang: 'ko' }), /Write the answer in Korean\./);
});

test('an answer in another language gets its headings in that language', () => {
  const korean = / Write the three headings in that language too: \*\*보이는 것:\*\*, \*\*원인:\*\*, \*\*이렇게 하세요:\*\*\./;
  assert.match(buildAskPrompt({ ...base, question: '왜 안 돼?' }), korean);
  assert.match(buildAskPrompt({ ...base, question: '', uiLang: 'ko' }), korean);
  assert.match(buildAskPrompt({ ...base, question: 'なぜ動かない?' }), /Write the answer in Japanese\. Write the three headings \(What I see, Why, Do this\) in that language too\./);
  // A question in Latin letters may be English or not: the AI can tell, unstuck cannot.
  assert.match(buildAskPrompt({ ...base, question: 'Pourquoi?', uiLang: 'ko' }), /in the language of the question\. Write the three headings \(What I see, Why, Do this\) in that language too\./);
  assert.doesNotMatch(buildAskPrompt({ ...base, question: '??' }), /three headings/);
});

test('the AI may ask for files, except in the last round', () => {
  const first = buildAskPrompt({ ...base, question: 'q' });
  assert.match(first, /reply with only this block[\s\S]*<need>/);
  const last = buildAskPrompt({ ...base, question: 'q', lastRound: true });
  assert.doesNotMatch(last, /<need>/);
  assert.match(last, /You cannot ask for more files now/);
});

test('files that were asked for, pasted text and the conversation are passed along', () => {
  const p = buildAskPrompt({
    ...base,
    question: 'and now?',
    sent: '### server.js\n1| const a = 1;',
    note: 'Error: boom\n  at x.js:1',
    history: [
      { question: 'first', answer: 'do A', fixed: 'applied' },
      { question: 'second', answer: 'do B', fixed: 'undone' },
    ],
  });
  assert.match(p, /## Files you asked for[\s\S]*### server\.js\n1\| const a = 1;/);
  assert.match(p, /## Text the developer pasted\n\nError: boom/);
  assert.match(p, /Question 1: first\nYour answer 1:\ndo A\n\(The developer pressed "Fix it" and your change was applied/);
  assert.match(p, /Question 2: second[\s\S]*applied and then undone/);
});

test('only the last six turns are passed along', () => {
  const history = Array.from({ length: 9 }, (_, i) => ({ question: `q${i}`, answer: `a${i}` }));
  const p = buildAskPrompt({ ...base, question: 'now', history });
  assert.doesNotMatch(p, /: q2\n/);
  assert.match(p, /Question 1: q3\n/);
  assert.match(p, /Question 6: q8\n/);
});

test('a full reply is split into answer, marks and edits', () => {
  const r = parseReply(`<answer>
**What I see:** an error.
</answer>
<marks>
[{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.05, "label": "The error"}]
</marks>
<edits>
<edit file="public/cart.js">
<find>
const rows = cart.items.map(
</find>
<replace>
const rows = cart.products.map(
</replace>
</edit>
</edits>`);
  assert.equal(r.markdown, '**What I see:** an error.');
  assert.deepEqual(r.marks, [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05, label: 'The error' }]);
  assert.deepEqual(r.edits, [{ file: 'public/cart.js', find: 'const rows = cart.items.map(', replace: 'const rows = cart.products.map(', create: false }]);
  assert.deepEqual(r.need, []);
});

test('a reply without tags is the answer', () => {
  const r = parseReply('Restart the dev server.\r\n\r\n```sh\r\nnpm start\r\n```');
  assert.equal(r.markdown, 'Restart the dev server.\n\n```sh\nnpm start\n```');
  assert.deepEqual([r.marks, r.edits, r.need], [[], [], []]);
});

test('a reply that was cut off keeps its text and loses the half-written parts', () => {
  const r = parseReply('<answer>\nDo this first.\n<marks>[{"x":0.1');
  assert.equal(r.markdown, 'Do this first.');
  assert.deepEqual(r.marks, []);
});

test('a request for files counts only when there is no answer', () => {
  assert.deepEqual(parseReply('<need>\nserver.js\npublic/\nsearch: cart.items\n</need>').need, ['server.js', 'public/', 'search: cart.items']);
  assert.equal(parseReply('<need>\nserver.js\n</need>').markdown, '');
  const both = parseReply('<need>\nserver.js\n</need>\n<answer>\nDone.\n</answer>');
  assert.deepEqual(both.need, []);
  assert.equal(both.markdown, 'Done.');
});

test('the list of needed files is cleaned up and capped', () => {
  assert.deepEqual(parseNeed('- `src/a.js`\n2. src/b.js\n\nsrc/A.js\n* src/c.js'), ['src/a.js', 'src/b.js', 'src/c.js']);
  assert.equal(parseNeed(Array.from({ length: 20 }, (_, i) => `f${i}.js`).join('\n')).length, 8);
});

test('marks are accepted as fractions, percent or a 0-1000 grid, and kept inside the picture', () => {
  const close = (/** @type {any} */ a, /** @type {any} */ b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  const pct = parseMarks('[{"x":10,"y":20,"w":30,"h":5,"label":"a"}]')[0];
  close(pct.x, 0.1), close(pct.y, 0.2), close(pct.w, 0.3), close(pct.h, 0.05);
  const grid = parseMarks('here: [{"x":100,"y":200,"w":300,"h":50}] done')[0];
  close(grid.x, 0.1), close(grid.w, 0.3);
  const edge = parseMarks('[{"x":0.9,"y":0.5,"w":0.5,"h":0.9}]')[0];
  close(edge.w, 0.1), close(edge.h, 0.5);
});

test('marks that make no sense are dropped, and there are at most three', () => {
  assert.deepEqual(parseMarks('not json'), []);
  assert.deepEqual(parseMarks('[{"x":-1,"y":0,"w":0.1,"h":0.1}]'), []);
  assert.deepEqual(parseMarks('[{"x":"a","y":0,"w":0.1,"h":0.1}]'), []);
  assert.deepEqual(parseMarks('[{"x":0.5,"y":0.5,"w":0.001,"h":0.2}]'), []);
  assert.deepEqual(parseMarks('{"x":0.1}'), []);
  const many = parseMarks(JSON.stringify(Array.from({ length: 5 }, () => ({ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }))));
  assert.equal(many.length, 3);
  assert.equal(parseMarks(JSON.stringify([{ x: 0.1, y: 0.1, w: 0.1, h: 0.1, label: 'a\n  b ' + 'x'.repeat(100) }]))[0].label.length, 60);
});

test('edit blocks: new files, quotes, and incomplete blocks', () => {
  const edits = parseEdits(`
<edit file='a.js' create="yes">
<replace>
export const a = 1;
</replace>
</edit>
<edit file="b.js">
<replace>
no find part
</replace>
</edit>
<edit>
<find>x</find><replace>y</replace>
</edit>
<edit file="c.js">
<find>
  keep
    my indentation
</find>
<replace>
</replace>
</edit>`);
  assert.deepEqual(edits, [
    { file: 'a.js', find: '', replace: 'export const a = 1;', create: true },
    { file: 'c.js', find: '  keep\n    my indentation', replace: '', create: false },
  ]);
});
