// A stand-in for an AI, for tests: it reads the prompt on stdin and prints a reply.
// FAKE_AI_MODE picks the behaviour; FAKE_AI_LOG is a folder where each prompt it got is saved.
import { existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fakeReply } from './fake-reply.js';

let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

const mode = process.env.FAKE_AI_MODE || 'shop';
const log = process.env.FAKE_AI_LOG;
if (log) {
  mkdirSync(log, { recursive: true });
  const n = readdirSync(log).filter((f) => f.endsWith('.json')).length + 1;
  const image = process.env.UNSTUCK_IMAGE || '';
  writeFileSync(join(log, `${String(n).padStart(2, '0')}.json`), JSON.stringify({ prompt, image, imageExists: !!image && existsSync(image), argv: process.argv.slice(2) }));
}

process.stdout.write(await fakeReply(prompt, mode));
