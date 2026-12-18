// @ts-check
import { clip, detectLanguage } from './util.js';

/**
 * @typedef {{ question: string, answer: string, fixed?: 'applied' | 'undone' | null }} Turn
 * @typedef {{ x: number, y: number, w: number, h: number, label: string }} Mark
 * @typedef {{ file: string, find: string, replace: string, create: boolean }} Edit
 * @typedef {{ markdown: string, marks: Mark[], edits: Edit[], need: string[] }} Reply
 */

export const DEFAULT_QUESTION = 'What is wrong on this screen, and what should I do next?';
export const MAX_NEED = 8;

const LANGUAGE_NAMES = /** @type {Record<string, string>} */ ({ ko: 'Korean', ja: 'Japanese', zh: 'Chinese', ru: 'Russian', en: 'English' });

/**
 * Which language the answer should be in: the language of the question, else the language of the help window.
 * @param {string} question
 * @param {string} [uiLang]
 */
export function answerLanguage(question, uiLang) {
  const fromQuestion = detectLanguage(question);
  if (fromQuestion) return LANGUAGE_NAMES[fromQuestion];
  if (/[a-z]{3,}/i.test(question)) return 'the language of the question';
  return LANGUAGE_NAMES[uiLang || 'en'] || 'English';
}

/** The three headings of an answer, for the languages the help window itself speaks. */
const HEADINGS = { ko: ['보이는 것', '원인', '이렇게 하세요'] };

/**
 * An answer in another language should not keep English headings.
 * @param {string} question
 * @param {string} [uiLang]
 */
function headingsRule(question, uiLang) {
  const language = answerLanguage(question, uiLang);
  if (language === 'English') return '';
  const code = detectLanguage(question) || (language === 'the language of the question' ? '' : uiLang || '');
  const own = HEADINGS[/** @type {keyof typeof HEADINGS} */ (code)];
  if (own) return ` Write the three headings in that language too: ${own.map((h) => `**${h}:**`).join(', ')}.`;
  return ' Write the three headings (What I see, Why, Do this) in that language too.';
}

/** @param {Turn[]} history */
function historyBlock(history) {
  const recent = history.slice(-6);
  if (!recent.length) return '';
  const lines = recent.map((t, i) => {
    const fixed = t.fixed === 'applied' ? '\n(The developer pressed "Fix it" and your change was applied to their files.)' : t.fixed === 'undone' ? '\n(Your change was applied and then undone by the developer.)' : '';
    return `Question ${i + 1}: ${clip(t.question, 12, 800)}\nYour answer ${i + 1}:\n${clip(t.answer, 40, 2500)}${fixed}`;
  });
  return `\n## Earlier in this conversation\n\n${lines.join('\n\n')}\n`;
}

/** @param {string | null} imagePath */
function screenBlock(imagePath) {
  if (!imagePath) return 'There is no screenshot this time. Work from the question, the conversation and the project files.';
  return `A screenshot of the developer's screen, taken a moment ago, is attached to this message.
It is also saved here: ${imagePath}
If you do not see an attached image, open that file first (it is a picture; use the tool you have for viewing images or reading files).`;
}

/**
 * The prompt for "look at my screen and tell me what to do".
 * `sent` holds the project files the AI asked for in an earlier round; `lastRound` tells it to answer with what it has.
 * @param {{ question: string, history?: Turn[], projectFacts: string, fileList: string, imagePath: string | null, note?: string, platform?: string, uiLang?: string, sent?: string, lastRound?: boolean }} o
 */
export function buildAskPrompt(o) {
  const question = o.question.trim() || DEFAULT_QUESTION;
  const note = o.note?.trim() ? `\n## Text the developer pasted\n\n${clip(o.note.trim(), 120, 8000)}\n` : '';
  const sent = o.sent ? `\n## Files you asked for\n\nIn each file, the number and the bar at the start of a line ("  12| ") show the line number. They are not part of the file.\n\n${o.sent}\n` : '';
  const needRule = o.lastRound
    ? 'You cannot ask for more files now. Answer with what you have, and say what you could not check.'
    : `If you need project files and you have no working tool to read them, reply with only this block and nothing else, and the files will be sent to you:

<need>
one path per line, at most ${MAX_NEED}, relative to the project folder
a folder path ending in / lists that folder
search: some text   finds the lines that contain that text
</need>`;
  return `You are helping a developer who is stuck. They shared their screen with you and asked a question.
You are looking at their project folder. You may read files in it. You must not change, create or delete anything, and you must not run commands that change anything.

## The screen

${screenBlock(o.imagePath)}

## The project

${o.projectFacts}

Files:
${o.fileList}
${historyBlock(o.history ?? [])}${note}${sent}
## The question

${question}

## How to work

1. Look at the screenshot first. Find the exact words that matter: the error message, file names, line numbers, addresses, button and menu labels.
2. Then read the project files the screen points to. Do not guess what a file contains. Do not open files that hold secrets (.env, keys, tokens); the names of the settings are enough.
3. Say only what the screen or the files back up. If you cannot tell, say what you would need to see (for example "share the terminal window").
4. The developer wants the next action, not a lecture. Be short and exact.

${needRule}

## How to reply

When you are ready to answer, reply in exactly this form:

<answer>
**What I see:** one sentence that quotes what on the screen shows the problem.

**Why:** one or two sentences with the cause. Name the file and line when the cause is in the project.

**Do this:**
1. Numbered steps the developer can follow right now, one action per step.
2. Put every command and every piece of code in a fenced code block. Say where to click by the label written on the screen.
</answer>
<marks>
A JSON array with up to 3 places on the screenshot worth pointing at, each {"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.05, "label": "a few words"}. x, y, w and h are fractions of the picture's width and height, measured from its top left corner. Write [] when there is nothing to point at or there is no screenshot.
</marks>
<edits>
Only when the solution is a small change to files in this project and you have read the current content of those files: write the change here, so the developer can apply it with one button. Use one block per place to change:

<edit file="path/from/the/project/folder.js">
<find>
lines copied exactly from the file, enough of them to appear only once in it
</find>
<replace>
the lines that should be there instead
</replace>
</edit>

To create a file, write <edit file="path" create="yes"> with only a <replace> part. Leave this part empty when the developer has to do something else (run a command, click something, change a setting outside the project), or when you are not sure.
</edits>

Write the answer in ${answerLanguage(o.question, o.uiLang)}.${headingsRule(o.question, o.uiLang)} The developer uses ${platformName(o.platform)}; give commands that work there.`;
}

/** @param {string} [platform] */
function platformName(platform) {
  const p = platform || process.platform;
  return p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p === 'linux' ? 'Linux' : p;
}

/**
 * Pull the parts out of the AI's reply. A reply without the tags is taken as the answer text.
 * @param {string} text
 * @returns {Reply}
 */
export function parseReply(text) {
  const reply = text.replace(/\r\n/g, '\n').trim();
  const part = (/** @type {string} */ tag) => {
    const all = [...reply.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi'))];
    return all.length ? all[all.length - 1][1] : null;
  };
  const answer = part('answer');
  const needText = part('need');
  // A request for files counts only when there is no answer yet.
  const need = answer == null && needText != null ? parseNeed(needText) : [];
  let markdown = answer?.trim() ?? null;
  if (markdown == null) {
    // No closing tag (cut off) or no tags at all: keep everything that is not one of the other parts.
    markdown = reply
      .replace(/<marks>[\s\S]*?(<\/marks>|$)/gi, '')
      .replace(/<edits>[\s\S]*?(<\/edits>|$)/gi, '')
      .replace(/<need>[\s\S]*?(<\/need>|$)/gi, '')
      .replace(/<\/?answer>/gi, '')
      .trim();
  }
  return { markdown, marks: parseMarks(part('marks')), edits: parseEdits(part('edits') ?? ''), need };
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function parseNeed(text) {
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/^`+|`+$/g, '').trim();
    if (!line || line.length > 300) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
    if (out.length === MAX_NEED) break;
  }
  return out;
}

/**
 * @param {string | null} text
 * @returns {Mark[]}
 */
export function parseMarks(text) {
  if (!text) return [];
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let list;
  try {
    list = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  /** @type {Mark[]} */
  const marks = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const n = [m.x, m.y, m.w, m.h].map(Number);
    if (n.some((v) => !Number.isFinite(v) || v < 0)) continue;
    let [x, y, w, h] = n;
    // Some models answer in percent or on a 0-1000 grid; fractions are what was asked for.
    if (n.some((v) => v > 1)) {
      const scale = n.some((v) => v > 100) ? 1000 : 100;
      [x, y, w, h] = n.map((v) => v / scale);
    }
    x = Math.min(x, 1);
    y = Math.min(y, 1);
    w = Math.min(w, 1 - x);
    h = Math.min(h, 1 - y);
    if (w < 0.005 || h < 0.005) continue;
    marks.push({ x, y, w, h, label: String(m.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) });
    if (marks.length === 3) break;
  }
  return marks;
}

/**
 * The <edit> blocks of a reply. Blocks that are not complete are dropped.
 * @param {string} text
 * @returns {Edit[]}
 */
export function parseEdits(text) {
  /** @type {Edit[]} */
  const edits = [];
  for (const m of text.matchAll(/<edit\b([^>]*)>([\s\S]*?)<\/edit>/gi)) {
    const file = /\bfile\s*=\s*(["'])(.*?)\1/i.exec(m[1])?.[2]?.trim();
    if (!file) continue;
    const create = /\bcreate\s*=\s*(["'])(yes|true|1)\1/i.test(m[1]);
    const body = m[2];
    const find = inner(body, 'find');
    const replace = inner(body, 'replace');
    if (replace == null) continue;
    if (!create && (find == null || !find.trim())) continue;
    edits.push({ file, find: create ? '' : /** @type {string} */ (find), replace, create });
  }
  return edits;
}

/**
 * The text between <tag> and </tag>, without the one line break after the opening and before the closing tag.
 * @param {string} body
 * @param {string} tag
 */
function inner(body, tag) {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(body);
  if (!m) return null;
  return m[1].replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '');
}
