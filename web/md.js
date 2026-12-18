// Turns the small part of Markdown an answer uses into HTML. Everything is escaped first,
// so text from the AI can never become a tag, a script or an attribute.
// Supported: paragraphs, headings, numbered and bulleted lists (nested), fenced code, inline code,
// bold, italic and links to http(s) addresses.

/** @param {string} s */
export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Inline marks in one piece of text.
 * @param {string} text
 */
export function renderInline(text) {
  /** @type {string[]} */
  const codes = [];
  // Take code spans out first so nothing inside them is read as bold or a link.
  let s = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code) => {
    codes.push(`<code>${escapeHtml(code.trim())}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  s = s.replace(/\*\*([^*\n]+(?:\*[^*\n]+)*)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

/** @param {string} line */
const indentOf = (line) => /^[ \t]*/.exec(line)?.[0].replace(/\t/g, '    ').length ?? 0;
const LIST = /^([ \t]*)(\d{1,3}[.)]|[-*+])[ \t]+(.*)$/;
// After the opening fence anything may follow ("```js title=x"); only a plain first word is kept as the language.
const FENCE = /^([ \t]*)(```+|~~~+)[ \t]*([^`]*)$/;

/**
 * @param {string} source
 * @returns {string} HTML
 */
export function renderMarkdown(source) {
  return blocks(String(source ?? '').replace(/\r\n?/g, '\n').split('\n'));
}

/**
 * @param {string[]} lines
 * @returns {string}
 */
function blocks(lines) {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  let para = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(renderInline).join('<br>')}</p>`);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const indent = indentOf(line);
      /** @type {string[]} */
      const code = [];
      i++;
      while (i < lines.length && !new RegExp(`^[ \\t]*${fence[2][0]}{${fence[2].length},}[ \\t]*$`).test(lines[i])) {
        // Code inside a list step is indented with the step: take that indentation off.
        code.push(indentOf(lines[i]) >= indent ? lines[i].replace(/\t/g, '    ').slice(indent) : lines[i].trimStart());
        i++;
      }
      i++; // the closing fence
      const word = /^[\w+#.-]+/.exec(fence[3].trim())?.[0];
      const lang = word ? ` data-lang="${word}"` : '';
      out.push(`<pre${lang}><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const heading = /^[ \t]{0,3}(#{1,4})[ \t]+(.*?)[ \t]*#*$/.exec(line);
    if (heading) {
      flush();
      const level = Math.min(heading[1].length + 2, 6); // an answer's "# title" is small inside the window
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    const item = LIST.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[2]);
      const base = indentOf(line);
      /** @type {string[][]} */
      const items = [];
      let start = 1;
      while (i < lines.length) {
        const m = LIST.exec(lines[i]);
        if (!m || indentOf(lines[i]) !== base || /\d/.test(m[2]) !== ordered) break;
        if (!items.length && ordered) start = parseInt(m[2], 10) || 1;
        const inner = base + m[2].length + 1;
        /** @type {string[]} */
        const body = [m[3]];
        i++;
        // The step goes on while lines are indented under it (blank lines in between belong to it too).
        while (i < lines.length) {
          if (!lines[i].trim()) {
            let k = i + 1;
            while (k < lines.length && !lines[k].trim()) k++;
            if (k < lines.length && indentOf(lines[k]) > base) {
              body.push('');
              i++;
              continue;
            }
            break;
          }
          if (indentOf(lines[i]) <= base) break;
          body.push(lines[i].replace(/\t/g, '    ').slice(Math.min(inner, indentOf(lines[i]))));
          i++;
        }
        items.push(body);
        // Blank lines between two steps of the same list do not end the list.
        let k = i;
        while (k < lines.length && !lines[k].trim()) k++;
        const next = k < lines.length ? LIST.exec(lines[k]) : null;
        if (next && indentOf(lines[k]) === base && /\d/.test(next[2]) === ordered) i = k;
      }
      const tag = ordered ? 'ol' : 'ul';
      const attr = ordered && start !== 1 ? ` start="${start}"` : '';
      out.push(`<${tag}${attr}>${items.map((b) => `<li>${listItem(b)}</li>`).join('')}</${tag}>`);
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return out.join('\n');
}

/**
 * A list step with one line of text stays one line; anything more is laid out as blocks.
 * @param {string[]} body
 */
function listItem(body) {
  const html = blocks(body);
  const single = /^<p>([\s\S]*)<\/p>$/.exec(html);
  return single && !single[1].includes('</p>') ? single[1] : html;
}
