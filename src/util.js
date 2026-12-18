// @ts-check
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, sep } from 'node:path';

/** Thrown for problems the user can fix (bad flag, missing folder, no AI). The CLI prints the message and exits 2. */
export class UnstuckError extends Error {}

/** @param {string} s */
export function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\r(?!\n)/g, '');
}

/**
 * Keep the start and the end of long text.
 * @param {string} text
 * @param {number} [maxLines]
 * @param {number} [maxChars]
 */
export function clip(text, maxLines = 40, maxChars = 3000) {
  let lines = text.replace(/\s+$/, '').split('\n');
  if (lines.length > maxLines) {
    const head = Math.ceil(maxLines * 0.6);
    const tail = maxLines - head;
    lines = [...lines.slice(0, head), `… (${lines.length - maxLines} more lines) …`, ...(tail > 0 ? lines.slice(-tail) : [])];
  }
  let out = lines.join('\n');
  if (out.length > maxChars) out = out.slice(0, Math.floor(maxChars * 0.6)) + '\n…\n' + out.slice(-Math.floor(maxChars * 0.4));
  return out;
}

/** @param {string} path */
export function readText(path) {
  try {
    return readFileSync(path, 'utf8').replace(/^﻿/, '');
  } catch {
    return null;
  }
}

/** @param {string} path */
export function readJson(path) {
  const t = readText(path);
  if (t == null) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

/** @param {string} path */
export function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** @param {string} path */
export function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Find a program on PATH the way the shell would (PATHEXT on Windows).
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 */
export function which(name, env = process.env) {
  const dirs = (env.PATH || env.Path || '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.toLowerCase()) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (isFile(p)) return p;
    }
  }
  return null;
}

/** @param {number} ms */
export function formatMs(ms) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(Math.round(s % 60)).padStart(2, '0')}s`;
}

/** Quote one word for the shell this process starts commands in (cmd.exe on Windows, sh elsewhere). @param {string} s */
export function shellQuote(s) {
  if (/^[\w@%+=:,./\\-]+$/.test(s)) return s;
  return process.platform === 'win32' ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Split a command line into words, honouring simple quotes.
 * @param {string} cmd
 */
export function splitWords(cmd) {
  /** @type {string[]} */
  const out = [];
  let cur = '';
  let quote = '';
  let has = false;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

/**
 * A path for people to read: the home folder becomes "~".
 * @param {string} p
 * @param {NodeJS.ProcessEnv} [env]
 */
export function tildePath(p, env = process.env) {
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();
  if (!home || home.length < 2) return p;
  const same = process.platform === 'win32' ? p.toLowerCase().startsWith(home.toLowerCase()) : p.startsWith(home);
  if (!same) return p;
  const rest = p.slice(home.length);
  return rest === '' || rest.startsWith(sep) || rest.startsWith('/') ? `~${rest}` : p;
}

/** @param {string} p */
export function toPosix(p) {
  return p.replace(/\\/g, '/');
}

/** Hangul, kana, CJK or Cyrillic in a short text tells which language to answer in. @param {string} text */
export function detectLanguage(text) {
  if (/[가-힣]/.test(text)) return 'ko';
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[一-鿿]/.test(text)) return 'zh';
  if (/[Ѐ-ӿ]/.test(text)) return 'ru';
  return '';
}
