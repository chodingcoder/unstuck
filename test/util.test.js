import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectLanguage, splitWords, tildePath } from '../src/util.js';

test('paths under the home folder are shown with ~', () => {
  const home = process.platform === 'win32' ? 'C:\\Users\\sam' : '/home/sam';
  const env = process.platform === 'win32' ? { USERPROFILE: home } : { HOME: home };
  assert.equal(tildePath(join(home, '.unstuck', 'backups', 'x'), env), join('~', '.unstuck', 'backups', 'x'));
  assert.equal(tildePath(home, env), '~');
  assert.equal(tildePath(home + 'antha', env), home + 'antha', 'another folder that only starts with the same letters');
  const other = process.platform === 'win32' ? 'D:\\work\\x' : '/srv/x';
  assert.equal(tildePath(other, env), other);
  if (process.platform === 'win32') assert.equal(tildePath('c:\\users\\SAM\\x', env), '~\\x');
});

test('a command line is split into words, quotes kept together', () => {
  assert.deepEqual(splitWords('node "my ai.js" --model \'big one\' x'), ['node', 'my ai.js', '--model', 'big one', 'x']);
  assert.deepEqual(splitWords('  a   "" b '), ['a', '', 'b']);
  assert.deepEqual(splitWords(''), []);
});

test('the language of a question is recognised by its letters', () => {
  assert.equal(detectLanguage('왜 안 돼?'), 'ko');
  assert.equal(detectLanguage('なぜ?'), 'ja');
  assert.equal(detectLanguage('为什么'), 'zh');
  assert.equal(detectLanguage('почему'), 'ru');
  assert.equal(detectLanguage('why?'), '');
});
