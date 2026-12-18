// @ts-check
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, sep } from 'node:path';
import { diffLines } from './diff.js';
import { looksSecret, resolveInside } from './files.js';
import { UnstuckError } from './util.js';

/**
 * @typedef {import('./prompt.js').Edit} Edit
 * @typedef {{ op: ' ' | '+' | '-' | '…', text: string, oldNo?: number, newNo?: number }} DiffLine
 * @typedef {{ path: string, isNew: boolean, before: string, after: string, added: number, removed: number, lines: DiffLine[] }} PlannedFile
 * @typedef {{ ok: true, files: PlannedFile[] } | { ok: false, reason: string }} Plan
 * @typedef {{ backupDir: string, files: { path: string, isNew: boolean, hash: string }[] }} Applied
 */

const MAX_FILES = 10;
const MAX_EDITS = 30;
const MAX_BYTES = 1_000_000;
const KEEP_BACKUPS = 30;

/** @param {string | Buffer} data */
const sha = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Work out what the AI's edits would do to the files, without touching them.
 * Every `find` has to match exactly one place; if anything does not fit, nothing is offered.
 * @param {string} root
 * @param {Edit[]} edits
 * @returns {Plan}
 */
export function planEdits(root, edits) {
  if (!edits.length) return { ok: false, reason: 'no change was proposed' };
  if (edits.length > MAX_EDITS) return { ok: false, reason: 'the proposed change is too large to apply with one button' };
  /** @type {Map<string, { abs: string, isNew: boolean, original: string, text: string }>} */
  const files = new Map();
  for (const edit of edits) {
    const where = resolveInside(root, edit.file);
    if (!where.ok) return { ok: false, reason: `${edit.file}: ${where.reason}` };
    const { abs, rel } = where;
    if (looksSecret(rel)) return { ok: false, reason: `${rel} holds secrets, so unstuck does not edit it` };
    let state = files.get(rel);
    if (!state) {
      if (files.size >= MAX_FILES) return { ok: false, reason: 'the proposed change touches too many files to apply with one button' };
      if (existsSync(abs)) {
        if (edit.create) return { ok: false, reason: `${rel} already exists` };
        let buf;
        try {
          if (!statSync(abs).isFile()) return { ok: false, reason: `${rel} is not a file` };
          buf = readFileSync(abs);
        } catch {
          return { ok: false, reason: `${rel} could not be read` };
        }
        if (buf.length > MAX_BYTES || buf.subarray(0, 8000).includes(0)) return { ok: false, reason: `${rel} is too large or not a text file` };
        const original = buf.toString('utf8');
        state = { abs, isNew: false, original, text: original.replace(/^﻿/, '').replace(/\r\n/g, '\n') };
      } else {
        if (!edit.create) return { ok: false, reason: `${rel} does not exist` };
        if (extname(rel) === '' && !/(^|\/)(Dockerfile|Makefile|Procfile|LICENSE|\.[\w.-]+)$/.test(rel)) return { ok: false, reason: `${rel} does not look like a file name` };
        state = { abs, isNew: true, original: '', text: '' };
      }
      files.set(rel, state);
    }
    if (edit.create) {
      if (state.text) return { ok: false, reason: `${rel} is created twice` };
      state.text = unnumber(edit.replace.replace(/\r\n/g, '\n')).replace(/\n*$/, '\n');
      continue;
    }
    const next = replaceOnce(state.text, unnumber(edit.find.replace(/\r\n/g, '\n')), unnumber(edit.replace.replace(/\r\n/g, '\n')));
    if (!next.ok) return { ok: false, reason: `${rel}: ${next.reason}` };
    state.text = next.text;
  }

  /** @type {PlannedFile[]} */
  const planned = [];
  for (const [rel, s] of files) {
    const after = s.isNew ? s.text : restoreStyle(s.original, s.text);
    if (after === s.original) continue;
    const lines = diffView(s.original, after);
    planned.push({ path: rel, isNew: s.isNew, before: s.original, after, added: lines.filter((l) => l.op === '+').length, removed: lines.filter((l) => l.op === '-').length, lines });
  }
  if (!planned.length) return { ok: false, reason: 'your files already contain this change' };
  return { ok: true, files: planned };
}

/**
 * Line numbers ("  12| code") are how files are shown to the AI; if it copied them, take them off.
 * @param {string} text
 */
function unnumber(text) {
  const lines = text.split('\n');
  const filled = lines.filter((l) => l.trim());
  if (!filled.length || !filled.every((l) => /^\s*\d+\|( |$)/.test(l))) return text;
  return lines.map((l) => l.replace(/^\s*\d+\|( |$)/, '')).join('\n');
}

/**
 * Replace the one place where `find` occurs. Exact first; then ignoring spaces at line ends;
 * then ignoring indentation (the replacement is shifted to the file's indentation).
 * @param {string} text
 * @param {string} find
 * @param {string} replace
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }}
 */
export function replaceOnce(text, find, replace) {
  if (!find.trim()) return { ok: false, reason: 'the change does not say which lines to replace' };
  const first = text.indexOf(find);
  if (first >= 0) {
    if (text.indexOf(find, first + 1) >= 0) return { ok: false, reason: 'the lines to replace appear more than once' };
    let start = first;
    let end = first + find.length;
    if (replace.trim() === '') {
      // Whole lines are taken out together with their line break, so no empty line is left behind.
      const lineStart = text.lastIndexOf('\n', start - 1) + 1;
      const atBreak = text[end - 1] === '\n';
      let lineEnd = atBreak ? end : text.indexOf('\n', end);
      if (lineEnd < 0) lineEnd = text.length;
      if (!text.slice(lineStart, start).trim() && !text.slice(end, lineEnd).trim()) {
        start = lineStart;
        if (!atBreak) end = Math.min(lineEnd + 1, text.length);
        // The last line of a file without a final line break: take the break before it instead.
        if (!atBreak && lineEnd === text.length && start > 0) start--;
        return { ok: true, text: text.slice(0, start) + text.slice(end) };
      }
    }
    return { ok: true, text: text.slice(0, start) + replace + text.slice(end) };
  }
  const fileLines = text.split('\n');
  const findLines = find.replace(/^\n+|\n+$/g, '').split('\n');
  const replaceLines = replace.replace(/^\n+|\n+$/g, '').split('\n');
  for (const loose of [false, true]) {
    const norm = (/** @type {string} */ l) => (loose ? l.trim() : l.trimEnd());
    const want = findLines.map(norm);
    /** @type {number[]} */
    const at = [];
    for (let i = 0; i + want.length <= fileLines.length; i++) {
      let same = true;
      for (let k = 0; k < want.length; k++) {
        if (norm(fileLines[i + k]) !== want[k]) {
          same = false;
          break;
        }
      }
      if (same) at.push(i);
    }
    if (at.length > 1) return { ok: false, reason: 'the lines to replace appear more than once' };
    if (at.length === 1) {
      const shifted = loose ? reindent(replaceLines, findLines, fileLines.slice(at[0], at[0] + want.length)) : replaceLines;
      const out = [...fileLines.slice(0, at[0]), ...(replace.trim() === '' ? [] : shifted), ...fileLines.slice(at[0] + want.length)];
      return { ok: true, text: out.join('\n') };
    }
  }
  return { ok: false, reason: 'the lines to replace were not found in the file' };
}

/**
 * The AI wrote the lines with another indentation than the file has: move the replacement by the same amount.
 * @param {string[]} replaceLines
 * @param {string[]} findLines
 * @param {string[]} fileLines
 */
function reindent(replaceLines, findLines, fileLines) {
  const indent = (/** @type {string[]} */ ls) => /^[ \t]*/.exec(ls.find((l) => l.trim()) ?? '')?.[0] ?? '';
  const inFind = indent(findLines);
  const inFile = indent(fileLines);
  if (inFile === inFind) return replaceLines;
  if (inFile.startsWith(inFind)) {
    const add = inFile.slice(inFind.length);
    return replaceLines.map((l) => (l.trim() ? add + l : l));
  }
  if (inFind.startsWith(inFile)) {
    const drop = inFind.slice(inFile.length);
    return replaceLines.map((l) => (l.startsWith(drop) ? l.slice(drop.length) : l));
  }
  return replaceLines;
}

/**
 * Give the edited text the file's own line endings and byte order mark back.
 * @param {string} original
 * @param {string} edited  with \n line endings and no BOM
 */
function restoreStyle(original, edited) {
  const crlf = (original.match(/\r\n/g) || []).length;
  const lf = (original.match(/\n/g) || []).length - crlf;
  let out = crlf > lf ? edited.replace(/\n/g, '\r\n') : edited;
  if (original.startsWith('﻿')) out = '﻿' + out;
  return out;
}

/**
 * The changed lines with a few lines around them, numbered, for showing before the change is applied.
 * @param {string} before
 * @param {string} after
 * @param {number} [context]
 * @returns {DiffLine[]}
 */
export function diffView(before, after, context = 3) {
  const split = (/** @type {string} */ t) => (t === '' ? [] : t.replace(/^﻿/, '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
  const ops = diffLines(split(before), split(after));
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.op === ' ') return;
    for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  /** @type {DiffLine[]} */
  const out = [];
  let oldNo = 0;
  let newNo = 0;
  let skipped = 0;
  ops.forEach((o, i) => {
    if (o.op !== '+') oldNo++;
    if (o.op !== '-') newNo++;
    if (!keep[i]) {
      skipped++;
      return;
    }
    if (skipped) {
      out.push({ op: '…', text: String(skipped) });
      skipped = 0;
    }
    out.push(o.op === '+' ? { op: '+', text: o.text, newNo } : o.op === '-' ? { op: '-', text: o.text, oldNo } : { op: ' ', text: o.text, oldNo, newNo });
  });
  if (skipped) out.push({ op: '…', text: String(skipped) });
  return out;
}

/** Where copies of changed files are kept. @param {NodeJS.ProcessEnv} [env] */
export function backupsHome(env = process.env) {
  return join(env.UNSTUCK_HOME || join(homedir(), '.unstuck'), 'backups');
}

/**
 * Write the planned change. Each file is copied to the backup folder first.
 * If a file is no longer what the AI saw, nothing is written.
 * @param {string} root
 * @param {PlannedFile[]} files
 * @param {{ name?: string, env?: NodeJS.ProcessEnv, now?: Date }} [opts]
 * @returns {Applied}
 */
export function applyPlan(root, files, opts = {}) {
  const targets = files.map((f) => {
    const where = resolveInside(root, f.path);
    if (!where.ok) throw new UnstuckError(`${f.path}: ${where.reason}`);
    return { ...f, abs: where.abs };
  });
  for (const f of targets) {
    if (f.isNew) {
      if (existsSync(f.abs)) throw new UnstuckError(`${f.path} was created since the AI looked. Nothing was changed. Ask again.`);
    } else {
      let now = null;
      try {
        now = readFileSync(f.abs, 'utf8');
      } catch {
        /* gone */
      }
      if (now !== f.before) throw new UnstuckError(`${f.path} changed since the AI looked at it. Nothing was changed. Ask again.`);
    }
  }
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const home = backupsHome(opts.env);
  const base = join(home, `${stamp}-${(opts.name || 'project').replace(/[^\w.-]+/g, '_').slice(0, 40)}`);
  let backupDir = base;
  for (let n = 2; existsSync(backupDir); n++) backupDir = `${base}_${n}`;
  mkdirSync(backupDir, { recursive: true });
  for (const f of targets) {
    if (f.isNew) continue;
    const copy = join(backupDir, f.path.split('/').join(sep));
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, readFileSync(f.abs));
  }
  for (const f of targets) {
    if (f.isNew) mkdirSync(dirname(f.abs), { recursive: true });
    writeFileSync(f.abs, f.after, 'utf8');
  }
  pruneBackups(home);
  return { backupDir, files: targets.map((f) => ({ path: f.path, isNew: f.isNew, hash: sha(Buffer.from(f.after, 'utf8')) })) };
}

/**
 * Put the files back the way they were. A file that was edited again after the fix is left alone.
 * @param {string} root
 * @param {Applied} applied
 * @returns {{ restored: string[], skipped: { path: string, reason: string }[] }}
 */
export function undoApplied(root, applied) {
  /** @type {string[]} */
  const restored = [];
  /** @type {{ path: string, reason: string }[]} */
  const skipped = [];
  for (const f of applied.files) {
    const where = resolveInside(root, f.path);
    if (!where.ok) {
      skipped.push({ path: f.path, reason: where.reason });
      continue;
    }
    let current = null;
    try {
      current = readFileSync(where.abs);
    } catch {
      /* gone */
    }
    if (current == null) {
      if (f.isNew) restored.push(f.path);
      else skipped.push({ path: f.path, reason: 'the file is gone' });
      continue;
    }
    if (sha(current) !== f.hash) {
      skipped.push({ path: f.path, reason: 'it was edited again after the fix' });
      continue;
    }
    if (f.isNew) {
      unlinkSync(where.abs);
    } else {
      const copy = join(applied.backupDir, f.path.split('/').join(sep));
      if (!existsSync(copy)) {
        skipped.push({ path: f.path, reason: 'its backup copy is missing' });
        continue;
      }
      writeFileSync(where.abs, readFileSync(copy));
    }
    restored.push(f.path);
  }
  return { restored, skipped };
}

/** Keep the newest backup folders only. @param {string} home */
function pruneBackups(home) {
  try {
    const dirs = readdirSync(home, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    for (const old of dirs.slice(0, Math.max(0, dirs.length - KEEP_BACKUPS))) rmSync(join(home, old), { recursive: true, force: true });
  } catch {
    /* nothing to prune */
  }
}
