import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickLanguage, translator, WORDS } from '../web/i18n.js';
import { escapeHtml, renderInline, renderMarkdown } from '../web/md.js';

test('an answer in the asked-for form becomes paragraphs, a numbered list and code', () => {
  const html = renderMarkdown(`**What I see:** The screen shows "Cannot read 'map'".

**Do this:**
1. In public/cart.js, replace line 7 with:
   \`\`\`js
   const rows = cart.products.map(
     (p) => p.name,
   \`\`\`
2. Save the file and reload the page.`);
  assert.equal(
    html,
    [
      '<p><strong>What I see:</strong> The screen shows &quot;Cannot read &#39;map&#39;&quot;.</p>',
      '<p><strong>Do this:</strong></p>',
      '<ol><li><p>In public/cart.js, replace line 7 with:</p>\n<pre data-lang="js"><code>const rows = cart.products.map(\n  (p) =&gt; p.name,</code></pre></li><li>Save the file and reload the page.</li></ol>',
    ].join('\n'),
  );
});

test('whatever the AI writes stays text: no tags, no scripts, no handlers', () => {
  const html = renderMarkdown(`<img src=x onerror="alert(1)"> <script>alert(1)</script>

[click](javascript:alert(1)) [data](data:text/html,<script>alert(1)</script>) [ok](https://example.com/a?b=1&c=2)

\`<b onclick="x">\` and **<i>bold</i>**

\`\`\`html" onload="alert(1)
<script>alert(2)</script>
\`\`\`

# <u>title</u>
- <s>item</s>`);
  assert.doesNotMatch(html, /<(img|script|b|i|u|s)[\s>]/);
  assert.doesNotMatch(html, /href="(?!https:\/\/example\.com)/);
  assert.match(html, /\[click\]\(javascript:alert\(1\)\)/, 'a link that is not http(s) stays as written');
  assert.match(html, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.match(html, /<code>&lt;b onclick=&quot;x&quot;&gt;<\/code>/);
  assert.match(html, /<strong>&lt;i&gt;bold&lt;\/i&gt;<\/strong>/);
  assert.match(html, /<h3>&lt;u&gt;title&lt;\/u&gt;<\/h3>/);
  // Every tag in the output is one the renderer wrote itself.
  const tags = new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map((m) => m[1]));
  assert.deepEqual([...tags].sort(), ['a', 'code', 'h3', 'li', 'p', 'pre', 'strong', 'ul']);
  assert.match(html, /<pre data-lang="html"><code>&lt;script&gt;alert\(2\)&lt;\/script&gt;<\/code><\/pre>/, 'odd words after the fence are dropped, not written into the page');
  // Every attribute too.
  for (const m of html.matchAll(/<[a-z0-9]+\s([^>]*)>/g)) assert.match(m[1], /^(href="https:\/\/[^"]*" target="_blank" rel="noopener noreferrer"|data-lang="[\w+#.-]*")$/);
});

test('a link address cannot break out of its attribute', () => {
  const html = renderInline('[x](https://a.example/"onmouseover="alert(1))');
  assert.doesNotMatch(html, /"onmouseover="/);
  assert.match(html, /href="https:\/\/a\.example\/&quot;onmouseover=&quot;alert\(1"/);
});

test('inline marks', () => {
  assert.equal(renderInline('run `npm test` then **stop** and *wait*'), 'run <code>npm test</code> then <strong>stop</strong> and <em>wait</em>');
  assert.equal(renderInline('a * b * c and 2*3*4'), 'a * b * c and 2*3*4', 'stars in arithmetic are left alone');
  assert.equal(renderInline('`**not bold**` and ``a`b``'), '<code>**not bold**</code> and <code>a`b</code>');
  assert.equal(renderInline('snake_case_name and __init__'), 'snake_case_name and __init__');
  assert.equal(escapeHtml(`<&>"'`), '&lt;&amp;&gt;&quot;&#39;');
});

test('lists: bullets, nesting, numbers that do not start at 1, blank lines between steps', () => {
  assert.equal(renderMarkdown('- a\n- b\n  - b1\n  - b2\n- c'), '<ul><li>a</li><li><p>b</p>\n<ul><li>b1</li><li>b2</li></ul></li><li>c</li></ul>');
  assert.equal(renderMarkdown('3. three\n\n4. four\n\nafter'), '<ol start="3"><li>three</li><li>four</li></ol>\n<p>after</p>');
  assert.equal(renderMarkdown('1. one\n- bullet'), '<ol><li>one</li></ol>\n<ul><li>bullet</li></ul>');
  assert.equal(renderMarkdown('1) one\n2) two'), '<ol><li>one</li><li>two</li></ol>');
});

test('code blocks keep their text exactly, also when the closing fence is missing', () => {
  assert.equal(renderMarkdown('```\n  indented\n\n# not a heading\n- not a list\n```'), '<pre><code>  indented\n\n# not a heading\n- not a list</code></pre>');
  assert.equal(renderMarkdown('~~~sh\nnpm i\n~~~\ntext'), '<pre data-lang="sh"><code>npm i</code></pre>\n<p>text</p>');
  assert.equal(renderMarkdown('```js\nconst a = 1;'), '<pre data-lang="js"><code>const a = 1;</code></pre>');
  assert.equal(renderMarkdown('````md\n```js\nx\n```\n````'), '<pre data-lang="md"><code>```js\nx\n```</code></pre>');
});

test('headings are small, line breaks inside a paragraph are kept, Windows line ends are fine', () => {
  assert.equal(renderMarkdown('# A\n## B ##\n##### C'), '<h3>A</h3>\n<h4>B</h4>\n<p>##### C</p>');
  assert.equal(renderMarkdown('one\r\ntwo\r\n\r\nthree'), '<p>one<br>two</p>\n<p>three</p>');
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown(/** @type {any} */ (null)), '');
});

test('Korean has every sentence English has', () => {
  assert.deepEqual(Object.keys(WORDS.ko).sort(), Object.keys(WORDS.en).sort());
  for (const key of Object.keys(WORDS.en)) {
    const holes = (/** @type {string} */ s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(holes(WORDS.ko[key]), holes(WORDS.en[key]), `{…} in "${key}"`);
  }
});

test('the window picks its language from the address, the last choice, then the browser', () => {
  assert.equal(pickLanguage('ko', ['en-US']), 'ko');
  assert.equal(pickLanguage(null, ['fr-FR', 'ko-KR', 'en']), 'ko');
  assert.equal(pickLanguage('xx', ['de']), 'en');
  assert.equal(pickLanguage(undefined), 'en');
  const t = translator('ko');
  assert.equal(t('privacy', { ai: 'Codex' }), '화면 사진은 Codex에게만 보냅니다.');
  assert.equal(translator('en')('seconds', { n: 24 }), '24s');
  assert.equal(translator('zz')('ask'), 'Ask');
  assert.equal(t('no-such-key'), 'no-such-key');
});
