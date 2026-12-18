// @ts-check
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StoppedError } from './ai.js';
import { applyPlan, planEdits, undoApplied } from './edits.js';
import { formatFileList, listProjectFiles, readForAI } from './files.js';
import { describeProject } from './project.js';
import { buildAskPrompt, parseReply } from './prompt.js';
import { tildePath, UnstuckError } from './util.js';

/**
 * @typedef {import('./ai.js').Provider} Provider
 * @typedef {import('./edits.js').PlannedFile} PlannedFile
 * @typedef {import('./edits.js').Applied} Applied
 * @typedef {{
 *   id: number, question: string, markdown: string, marks: import('./prompt.js').Mark[], ai: string, ms: number, readFiles: string[],
 *   hasScreen: boolean, fixProblem: string | null,
 *   fix: { status: 'ready' | 'applied' | 'undone', files: PlannedFile[], applied?: Applied } | null,
 * }} Turn
 * @typedef {{ onActivity?: (text: string) => void, onFiles?: (files: string[]) => void, onFallback?: (failed: string, error: string, next: string) => void }} AskHooks
 */

const MAX_IMAGE_BYTES = 20_000_000;
const MAX_ROUNDS = 3;

/**
 * A screenshot as the help window sends it (a data: URL), checked and decoded.
 * @param {unknown} dataUrl
 * @returns {{ buf: Buffer, ext: 'png' | 'jpg' } | null}
 */
export function decodeImage(dataUrl) {
  if (dataUrl == null || dataUrl === '') return null;
  if (typeof dataUrl !== 'string') throw new UnstuckError('the screenshot is not in a form unstuck understands');
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new UnstuckError('the screenshot is not a PNG or JPEG picture');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_IMAGE_BYTES) throw new UnstuckError('the screenshot is too large');
  const png = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const jpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if ((m[1] === 'png' && !png) || (m[1] === 'jpeg' && !jpg)) throw new UnstuckError('the screenshot is not a PNG or JPEG picture');
  return { buf, ext: m[1] === 'png' ? 'png' : 'jpg' };
}

/**
 * One help window's conversation about one project.
 * @param {{ root: string, provider: Provider, model?: string, tmpDir: string, env?: NodeJS.ProcessEnv }} o
 */
export function createSession(o) {
  /** @type {Turn[]} */
  const turns = [];
  /** @type {AbortController | null} */
  let running = null;
  let nextId = 1;

  /** What the help window gets to see of a turn: no file contents beyond the changed lines. */
  const publicTurn = (/** @type {Turn} */ t) => ({
    id: t.id,
    question: t.question,
    markdown: t.markdown,
    marks: t.marks,
    ai: t.ai,
    ms: t.ms,
    readFiles: t.readFiles,
    hasScreen: t.hasScreen,
    fixProblem: t.fixProblem,
    fix: t.fix && {
      status: t.fix.status,
      backupDir: t.fix.applied?.backupDir ?? null,
      backupShown: t.fix.applied ? tildePath(t.fix.applied.backupDir, o.env) : null,
      files: t.fix.files.map((f) => ({ path: f.path, isNew: f.isNew, added: f.added, removed: f.removed, lines: f.lines })),
    },
  });

  const find = (/** @type {unknown} */ id) => {
    const turn = turns.find((t) => t.id === Number(id));
    if (!turn) throw new UnstuckError('that answer is no longer here');
    return turn;
  };

  return {
    get busy() {
      return running != null;
    },
    get provider() {
      return o.provider;
    },
    project() {
      return describeProject(o.root).name;
    },
    turns() {
      return turns.map(publicTurn);
    },

    /**
     * Look at the screen, read what is needed, answer.
     * @param {{ question?: string, image?: unknown, note?: string, uiLang?: string }} input
     * @param {AskHooks} [hooks]
     */
    async ask(input, hooks = {}) {
      if (running) throw new UnstuckError('the AI is still working on the last question');
      const question = String(input.question ?? '').slice(0, 4000);
      const note = String(input.note ?? '').slice(0, 20_000);
      const image = decodeImage(input.image);
      const controller = new AbortController();
      running = controller;
      const started = Date.now();
      try {
        const id = nextId++;
        let imagePath = null;
        if (image) {
          imagePath = join(o.tmpDir, `screen-${id}.${image.ext}`);
          writeFileSync(imagePath, image.buf);
          cleanScreens(o.tmpDir, id);
        }
        const { facts } = describeProject(o.root);
        const { files, more } = listProjectFiles(o.root);
        const fileList = formatFileList(files, more);
        const history = turns.map((t) => ({ question: t.question, answer: t.markdown, fixed: t.fix?.status === 'applied' ? /** @type {const} */ ('applied') : t.fix?.status === 'undone' ? /** @type {const} */ ('undone') : null }));
        /** @type {string[]} */
        const readFiles = [];
        let sent = '';
        let reply = parseReply('');
        for (let round = 1; round <= MAX_ROUNDS; round++) {
          const prompt = buildAskPrompt({ question, history, projectFacts: facts, fileList, imagePath, note, uiLang: input.uiLang, sent, lastRound: round === MAX_ROUNDS });
          let text;
          try {
            text = await o.provider.run({ prompt, cwd: o.root, image: imagePath }, { model: o.model, signal: controller.signal, onActivity: hooks.onActivity, onFallback: hooks.onFallback });
          } catch (e) {
            if (e instanceof StoppedError) throw new UnstuckError('stopped');
            throw e;
          }
          reply = parseReply(text);
          if (!reply.need.length || round === MAX_ROUNDS) break;
          const got = readForAI(o.root, reply.need);
          for (const f of got.sent) if (!readFiles.includes(f)) readFiles.push(f);
          hooks.onFiles?.(got.sent);
          sent += (sent ? '\n\n' : '') + got.text;
        }
        if (!reply.markdown) throw new UnstuckError('the AI did not give an answer. Ask again, or say more about where you are stuck.');
        const plan = reply.edits.length ? planEdits(o.root, reply.edits) : null;
        /** @type {Turn} */
        const turn = {
          id,
          question,
          markdown: reply.markdown,
          marks: imagePath ? reply.marks : [],
          ai: o.provider.label,
          ms: Date.now() - started,
          readFiles,
          hasScreen: imagePath != null,
          fixProblem: plan && !plan.ok ? plan.reason : null,
          fix: plan?.ok ? { status: 'ready', files: plan.files } : null,
        };
        turns.push(turn);
        return publicTurn(turn);
      } finally {
        running = null;
      }
    },

    /** Stop the AI that is working now. */
    stop() {
      running?.abort();
    },

    /**
     * Apply the change an answer proposed. The developer pressed the button.
     * @param {unknown} id
     */
    fix(id) {
      const turn = find(id);
      if (!turn.fix) throw new UnstuckError('this answer has no change to apply');
      if (turn.fix.status === 'applied') throw new UnstuckError('this change is already applied');
      turn.fix.applied = applyPlan(o.root, turn.fix.files, { name: describeProject(o.root).name, env: o.env });
      turn.fix.status = 'applied';
      return publicTurn(turn);
    },

    /**
     * Put the files back the way they were before the change.
     * @param {unknown} id
     */
    undo(id) {
      const turn = find(id);
      if (!turn.fix?.applied || turn.fix.status !== 'applied') throw new UnstuckError('there is no applied change to undo here');
      const result = undoApplied(o.root, turn.fix.applied);
      if (!result.skipped.length) turn.fix.status = 'undone';
      return { turn: publicTurn(turn), ...result, backupDir: turn.fix.applied.backupDir, backupShown: tildePath(turn.fix.applied.backupDir, o.env) };
    },

    /** Start a new conversation. Applied changes stay applied. */
    reset() {
      if (running) throw new UnstuckError('the AI is still working');
      turns.length = 0;
    },
  };
}

/**
 * Keep the newest screenshots only: the picture of a screen should not pile up on disk.
 * @param {string} dir
 * @param {number} newest
 */
function cleanScreens(dir, newest) {
  try {
    for (const name of readdirSync(dir)) {
      const n = Number(/^screen-(\d+)\./.exec(name)?.[1]);
      if (n && n < newest - 1) rmSync(join(dir, name), { force: true });
    }
  } catch {
    /* nothing to clean */
  }
}
