// @ts-check
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { clip, isDir, isFile, readJson } from './util.js';
import { SKIP_DIRS } from './files.js';

/**
 * A few facts about the project, so the AI knows where it is before it opens a file.
 * @param {string} root
 * @returns {{ name: string, facts: string }}
 */
export function describeProject(root) {
  const pkg = readJson(join(root, 'package.json'));
  const name = (pkg && typeof pkg.name === 'string' && pkg.name) || basename(root);
  /** @type {string[]} */
  const lines = [`Folder: ${root}`];

  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((e) => !SKIP_DIRS.has(e.name) && e.name !== '.DS_Store')
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {
    /* unreadable folder: the AI will find out */
  }
  if (entries.length) lines.push(`Top level: ${entries.slice(0, 60).join('  ')}${entries.length > 60 ? `  … (${entries.length - 60} more)` : ''}`);

  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? Object.entries(pkg.scripts).slice(0, 12) : [];
    if (scripts.length) lines.push(`package.json scripts: ${scripts.map(([k, v]) => `${k} = ${String(v).slice(0, 80)}`).join('; ')}`);
    const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
    if (deps.length) lines.push(`Dependencies: ${deps.slice(0, 40).join(', ')}${deps.length > 40 ? ', …' : ''}`);
  }
  const kinds = [
    ['pyproject.toml', 'Python (pyproject.toml)'],
    ['requirements.txt', 'Python (requirements.txt)'],
    ['Cargo.toml', 'Rust (Cargo.toml)'],
    ['go.mod', 'Go (go.mod)'],
    ['pom.xml', 'Java (Maven)'],
    ['build.gradle', 'Java/Kotlin (Gradle)'],
    ['Gemfile', 'Ruby (Gemfile)'],
    ['composer.json', 'PHP (composer.json)'],
    ['pubspec.yaml', 'Dart/Flutter (pubspec.yaml)'],
  ]
    .filter(([file]) => isFile(join(root, file)))
    .map(([, label]) => label);
  if (kinds.length) lines.push(`Also: ${kinds.join(', ')}`);

  const changed = gitChanges(root);
  if (changed) lines.push(`Files changed since the last commit (git status):\n${changed}`);
  return { name, facts: lines.join('\n') };
}

/**
 * What the developer touched last is often where the problem is.
 * @param {string} root
 */
function gitChanges(root) {
  if (!isDir(join(root, '.git'))) return '';
  try {
    const r = spawnSync('git', ['status', '--short'], { cwd: root, encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (r.status !== 0 || !r.stdout.trim()) return '';
    return clip(r.stdout.replace(/\s+$/, ''), 30, 2000);
  } catch {
    return '';
  }
}
