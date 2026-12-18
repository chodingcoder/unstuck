// @ts-check
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { toPosix } from './util.js';

/** Folders that are never the developer's own code. */
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.svelte-kit', 'target', '.gradle', 'Pods', '.dart_tool', '.cache', '.idea', '.vs', '.tox', '.mypy_cache', '.pytest_cache', '.turbo', '.parcel-cache', 'coverage']);

const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.icns', '.mp3', '.mp4', '.wav', '.ogg', '.mov', '.webm', '.zip', '.gz', '.tgz', '.7z', '.rar', '.jar', '.exe', '.dll', '.so', '.dylib', '.bin', '.dat', '.pdf', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.psd', '.fbx', '.glb', '.blend', '.pyc', '.class', '.o', '.wasm', '.sqlite', '.db']);

const MAX_FILE_BYTES = 60_000;
const MAX_TOTAL_BYTES = 200_000;

/**
 * @typedef {{ path: string, size: number, mtimeMs: number }} FileInfo
 */

/**
 * The project's files, nearest to the top first, so a big project still shows its shape.
 * @param {string} root
 * @param {{ max?: number }} [opts]
 * @returns {{ files: FileInfo[], more: number }}
 */
export function listProjectFiles(root, opts = {}) {
  const max = opts.max ?? 400;
  /** @type {FileInfo[]} */
  const files = [];
  let more = 0;
  let scanned = 0;
  let level = [''];
  while (level.length && scanned < 20_000) {
    /** @type {string[]} */
    const next = [];
    for (const dir of level) {
      let entries;
      try {
        entries = readdirSync(join(root, dir), { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        scanned++;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name) && !(e.name.startsWith('.') && e.name !== '.github')) next.push(rel);
        } else if (e.isFile()) {
          if (e.name === '.DS_Store' || BINARY_EXT.has(extname(e.name).toLowerCase())) continue;
          if (files.length >= max) {
            more++;
            continue;
          }
          try {
            const st = statSync(join(root, rel));
            files.push({ path: rel, size: st.size, mtimeMs: st.mtimeMs });
          } catch {
            /* vanished */
          }
        }
      }
    }
    level = next;
  }
  return { files, more };
}

/**
 * The file list as the AI reads it: one line per folder, plus the files edited last.
 * @param {FileInfo[]} files
 * @param {number} more
 * @param {number} [now]
 */
export function formatFileList(files, more, now = Date.now()) {
  if (!files.length) return '(no files found)';
  /** @type {Map<string, string[]>} */
  const byDir = new Map();
  for (const f of files) {
    const i = f.path.lastIndexOf('/');
    const dir = i < 0 ? './' : f.path.slice(0, i + 1);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir)?.push(f.path.slice(i + 1));
  }
  const lines = [...byDir].map(([dir, names]) => `${dir} ${names.join('  ')}`);
  if (more) lines.push(`… and ${more} more files that are not listed. Ask for a folder (a path ending in /) to see inside it.`);
  const recent = files
    .filter((f) => now - f.mtimeMs < 24 * 3600_000 && !/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(f.path))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 6);
  if (recent.length) lines.push(`Edited last: ${recent.map((f) => `${f.path} (${ago(now - f.mtimeMs)})`).join(', ')}`);
  return lines.join('\n');
}

/** @param {number} ms */
function ago(ms) {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

/**
 * A path from the AI, made safe: inside the project (also through links), not in a skipped folder.
 * @param {string} root
 * @param {string} requested
 * @returns {{ ok: true, abs: string, rel: string } | { ok: false, reason: string }}
 */
export function resolveInside(root, requested) {
  const cleaned = requested.trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cleaned) return { ok: false, reason: 'empty path' };
  const base = resolve(root);
  const abs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(base, cleaned);
  const within = (/** @type {string} */ child, /** @type {string} */ parent) => {
    const r = relative(parent, child);
    return r === '' || (!r.startsWith('..') && !isAbsolute(r));
  };
  if (!within(abs, base)) return { ok: false, reason: 'outside the project folder' };
  let real = abs;
  try {
    real = realpathSync(abs);
    if (!within(real, realpathSync(base))) return { ok: false, reason: 'outside the project folder' };
  } catch {
    /* does not exist yet: the path itself was checked above */
  }
  const rel = toPosix(relative(base, abs));
  if (rel.split('/').some((part) => SKIP_DIRS.has(part))) return { ok: false, reason: 'in a folder unstuck does not open' };
  return { ok: true, abs, rel };
}

/** A file whose content should not leave the computer. @param {string} rel */
export function looksSecret(rel) {
  const name = basename(rel).toLowerCase();
  return (
    /^\.env(\..+)?$/.test(name) ||
    /\.(pem|key|p12|pfx|jks|keystore)$/.test(name) ||
    /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) ||
    /^(credentials|secrets?)(\.|$)/.test(name) ||
    /^\.(npmrc|netrc|pypirc)$/.test(name) ||
    /service[-_]?account.*\.json$/.test(name)
  );
}

/** A .env file with the values hidden: the names are what the AI needs. @param {string} text */
export function maskEnv(text) {
  return text
    .split('\n')
    .map((line) => {
      const m = /^(\s*(?:export\s+)?[A-Za-z_][\w.-]*\s*=)(.*)$/.exec(line);
      return m ? `${m[1]}${m[2].trim() ? '<hidden>' : ''}` : line;
    })
    .join('\n');
}

/** @param {Buffer} buf */
function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

/** @param {string} text @param {number} [from] */
export function numberLines(text, from = 1) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const width = String(from + lines.length - 1).length;
  return lines.map((l, i) => `${String(from + i).padStart(width)}| ${l}`).join('\n');
}

/**
 * Answer the AI's request for files, folders and searches.
 * @param {string} root
 * @param {string[]} requests
 * @returns {{ text: string, sent: string[], refused: { request: string, reason: string }[] }}
 */
export function readForAI(root, requests) {
  /** @type {string[]} */
  const blocks = [];
  /** @type {string[]} */
  const sent = [];
  /** @type {{ request: string, reason: string }[]} */
  const refused = [];
  let total = 0;
  /** @type {FileInfo[] | null} */
  let all = null;
  const everyFile = () => (all ??= listProjectFiles(root, { max: 5000 }).files);

  for (const request of requests) {
    const search = /^search:\s*(.+)$/i.exec(request);
    if (search) {
      const hits = searchProject(root, everyFile(), search[1].trim());
      blocks.push(`### search: ${search[1].trim()}\n${hits.length ? hits.join('\n') : '(no line in the project contains this text)'}`);
      sent.push(request);
      continue;
    }
    let where = resolveInside(root, request);
    if (where.ok && !exists(where.abs)) {
      // "cart.js" when the file is public/cart.js: accept it when only one file has that name.
      const name = basename(where.rel);
      const same = everyFile().filter((f) => basename(f.path) === name);
      if (same.length === 1) where = resolveInside(root, same[0].path);
    }
    if (!where.ok) {
      refused.push({ request, reason: where.reason });
      blocks.push(`### ${request}\n(not sent: ${where.reason})`);
      continue;
    }
    const { abs, rel } = where;
    let st;
    try {
      st = statSync(abs);
    } catch {
      refused.push({ request, reason: 'no such file' });
      blocks.push(`### ${rel}\n(there is no such file or folder in the project)`);
      continue;
    }
    if (st.isDirectory()) {
      let names = [];
      try {
        names = readdirSync(abs, { withFileTypes: true })
          .filter((e) => !SKIP_DIRS.has(e.name))
          .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      } catch {
        /* unreadable */
      }
      blocks.push(`### ${rel || '.'}/ (folder)\n${names.slice(0, 200).join('\n') || '(empty)'}${names.length > 200 ? `\n… ${names.length - 200} more` : ''}`);
      sent.push(`${rel || '.'}/`);
      continue;
    }
    if (total >= MAX_TOTAL_BYTES) {
      refused.push({ request, reason: 'too much was already sent this round' });
      blocks.push(`### ${rel}\n(not sent: too much was already sent this round; ask again for just this file)`);
      continue;
    }
    let buf;
    try {
      buf = readFileSync(abs);
    } catch {
      refused.push({ request, reason: 'could not be read' });
      blocks.push(`### ${rel}\n(could not be read)`);
      continue;
    }
    if (BINARY_EXT.has(extname(rel).toLowerCase()) || isBinary(buf)) {
      refused.push({ request, reason: 'not a text file' });
      blocks.push(`### ${rel}\n(not sent: not a text file, ${buf.length} bytes)`);
      continue;
    }
    let text = buf.toString('utf8').replace(/^﻿/, '');
    let note = '';
    if (looksSecret(rel)) {
      if (/^\.env/.test(basename(rel).toLowerCase())) {
        text = maskEnv(text);
        note = ' (the values are hidden; only the names are shown)';
      } else {
        refused.push({ request, reason: 'looks like a secret' });
        blocks.push(`### ${rel}\n(not sent: this file looks like it holds a secret)`);
        continue;
      }
    }
    if (text.length > MAX_FILE_BYTES) {
      text = text.slice(0, MAX_FILE_BYTES);
      text = text.slice(0, text.lastIndexOf('\n') + 1 || text.length);
      note += ` (only the first ${text.split('\n').length - 1} lines; the file is longer)`;
    }
    total += text.length;
    blocks.push(`### ${rel}${note}\n${numberLines(text)}`);
    sent.push(rel);
  }
  return { text: blocks.join('\n\n'), sent, refused };
}

/** @param {string} abs */
function exists(abs) {
  try {
    statSync(abs);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lines of the project's text files that contain `needle` (case is ignored).
 * @param {string} root
 * @param {FileInfo[]} files
 * @param {string} needle
 */
function searchProject(root, files, needle) {
  const want = needle.toLowerCase();
  /** @type {string[]} */
  const hits = [];
  if (!want) return hits;
  for (const f of files) {
    if (f.size > 1_000_000 || looksSecret(f.path)) continue;
    let buf;
    try {
      buf = readFileSync(join(root, f.path.split('/').join(sep)));
    } catch {
      continue;
    }
    if (isBinary(buf)) continue;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].toLowerCase().includes(want)) continue;
      hits.push(`${f.path}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
      if (hits.length >= 40) return [...hits, '… more matches not shown'];
    }
  }
  return hits;
}
