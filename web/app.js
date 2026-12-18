// The help window. Plain browser JavaScript: no framework, no build step.
import { renderMarkdown } from './md.js';
import { pickLanguage, translator } from './i18n.js';

const params = new URLSearchParams(location.search);
const token = params.get('t') || sessionStorage.getItem('unstuck-token') || '';
sessionStorage.setItem('unstuck-token', token);
// Keep the secret out of the address bar, so it is not in a screenshot of this window.
if (params.has('t')) history.replaceState(null, '', location.pathname);

let lang = pickLanguage(params.get('lang') || localStorage.getItem('unstuck-lang'), navigator.languages);
let t = translator(lang);

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);
/**
 * @param {string} tag
 * @param {Record<string, any>} [props]
 * @param {(Node | string | null | undefined | false)[]} [children]
 * @returns {any}
 */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

const MAX_SIDE = 2560; // longest side of a screenshot that is sent
const state = {
  ai: '',
  /** @type {string[]} the AIs that are asked next when that one does not answer */
  backups: [],
  project: '',
  busy: false,
  /** @type {any[]} answers and errors, oldest first */
  turns: [],
  /** @type {Map<any, string>} the screenshot sent with each question (kept in this window only) */
  shots: new Map(),
  /** @type {{ stream: MediaStream, track: MediaStreamTrack, surface: string } | null} */
  share: null,
  /** @type {HTMLCanvasElement | null} the screen as it was while this window was not in front */
  awayFrame: null,
  /** @type {{ question: string, image: string, status: string, started: number } | null} */
  pending: null,
  noteOpen: false,
  errors: 0,
};
/** @type {HTMLVideoElement} */
const video = $('video');

// ---------- talking to unstuck ----------

/**
 * @param {string} path
 * @param {object} [body]
 */
async function api(path, body) {
  let res;
  try {
    res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-unstuck-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    showBanner(t('connectionLost'));
    throw new Error(t('connectionLost'));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/** @param {string} text */
function showBanner(text) {
  $('banner').textContent = text;
  $('banner').hidden = !text;
}

// ---------- sharing the screen ----------

async function startShare() {
  $('share-error').hidden = true;
  if (!navigator.mediaDevices?.getDisplayMedia) {
    $('share-error').textContent = t('shareUnsupported');
    $('share-error').hidden = false;
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 5, max: 10 } }, audio: false });
  } catch {
    if (!state.share) {
      $('share-error').textContent = t('shareDenied');
      $('share-error').hidden = false;
    }
    return;
  }
  stopShare();
  const track = stream.getVideoTracks()[0];
  video.srcObject = stream;
  await video.play().catch(() => {});
  // "monitor" = the whole screen, "window" = one window, "browser" = one tab.
  state.share = { stream, track, surface: track.getSettings().displaySurface || 'window' };
  state.awayFrame = null;
  track.addEventListener('ended', () => {
    if (state.share?.track !== track) return;
    stopShare();
    $('share-error').textContent = t('endedWarn');
    $('share-error').hidden = false;
  });
  renderScreen();
  renderComposer();
  $('question').focus();
}

function stopShare() {
  if (!state.share) return;
  const { stream } = state.share;
  state.share = null;
  state.awayFrame = null;
  for (const tr of stream.getTracks()) tr.stop();
  video.srcObject = null;
  renderScreen();
  renderComposer();
}

/** The screen right now, as a canvas no larger than MAX_SIDE. */
function grabLive() {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!state.share || !w || !h) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const inFront = () => document.hasFocus() && document.visibilityState === 'visible';

/**
 * What a question would be sent with. When the whole screen is shared and this window is in front,
 * the live picture shows this window, not the problem: use the picture from just before.
 */
function frameToSend() {
  if (!state.share) return null;
  if (state.share.surface === 'monitor' && state.awayFrame) return state.awayFrame;
  return grabLive();
}

let lastTick = 0;
function tickScreen() {
  if (!state.share) return;
  // Two clocks call this (see the end of this file); one call in a short while is enough.
  if (performance.now() - lastTick < 200) return;
  lastTick = performance.now();
  if (state.share.surface === 'monitor' && !inFront()) {
    const frame = grabLive();
    if (frame) state.awayFrame = frame;
    if (document.visibilityState !== 'visible') return; // behind other windows: nobody sees the preview
  }
  const frozen = state.share.surface === 'monitor' && state.awayFrame != null && inFront();
  const source = frozen ? state.awayFrame : video;
  const w = frozen ? state.awayFrame?.width : video.videoWidth;
  const h = frozen ? state.awayFrame?.height : video.videoHeight;
  if (!source || !w || !h) return;
  /** @type {HTMLCanvasElement} */
  const preview = $('preview');
  const pw = Math.min(960, w);
  const ph = Math.round((pw * h) / w);
  if (preview.width !== pw || preview.height !== ph) {
    preview.width = pw;
    preview.height = ph;
  }
  const ctx = preview.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  ctx.drawImage(source, 0, 0, pw, ph);
  $('live').textContent = frozen ? t('frozen') : t('live');
  $('live').classList.toggle('live', !frozen);
  $('screen-warn').hidden = !looksBlank(ctx, pw, ph);
  if (!$('screen-warn').hidden) $('screen-warn').textContent = t('blankWarn');
}

/**
 * A minimized or protected window is captured as a black picture.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 */
function looksBlank(ctx, w, h) {
  let max = 0;
  for (let y = 0; y < 6; y++) {
    for (let x = 0; x < 8; x++) {
      const [r, g, b] = ctx.getImageData(Math.floor(((x + 0.5) * w) / 8), Math.floor(((y + 0.5) * h) / 6), 1, 1).data;
      max = Math.max(max, r, g, b);
    }
  }
  return max < 10;
}

/** @param {HTMLCanvasElement} canvas */
function toDataUrl(canvas) {
  const png = canvas.toDataURL('image/png');
  // A busy screen can be several megabytes as PNG; a good JPEG is easier to send and still readable.
  return png.length > 3_500_000 ? canvas.toDataURL('image/jpeg', 0.92) : png;
}

function renderScreen() {
  const on = state.share != null;
  $('screen-off').hidden = on;
  $('screen-on').hidden = !on;
  if (on && state.share) {
    const key = state.share.surface === 'monitor' ? 'surfaceMonitor' : state.share.surface === 'browser' ? 'surfaceBrowser' : 'surfaceWindow';
    $('surface').textContent = t(key);
    tickScreen();
  }
}

// ---------- asking ----------

/** @param {string} question */
async function ask(question) {
  if (state.busy) return;
  const frame = frameToSend();
  const image = frame ? toDataUrl(frame) : '';
  const note = state.noteOpen ? $('note').value : '';
  state.busy = true;
  state.pending = { question, image, status: image ? t('looking') : t('thinking'), started: Date.now() };
  $('question').value = '';
  autosize();
  renderTurns();
  renderComposer();
  try {
    let res;
    try {
      res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'x-unstuck-token': token, 'content-type': 'application/json' },
        body: JSON.stringify({ question, image, note, uiLang: lang }),
      });
    } catch {
      showBanner(t('connectionLost'));
      throw new Error(t('connectionLost'));
    }
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.trim()) finished = onAskEvent(JSON.parse(line), question, image) || finished;
      }
    }
    if (!finished) throw new Error(t('connectionLost'));
    if (state.noteOpen) toggleNote();
  } catch (e) {
    addError(question, image, e instanceof Error ? e.message : String(e), false);
  } finally {
    state.busy = false;
    state.pending = null;
    renderTurns();
    renderComposer();
    $('question').focus();
  }
}

/**
 * @param {any} event
 * @param {string} question
 * @param {string} image
 * @returns {boolean} true when this event ends the question
 */
function onAskEvent(event, question, image) {
  if (event.type === 'activity') setStatus(event.text === 'working' ? t('thinking') : event.text);
  else if (event.type === 'files') setStatus(t('reading', { files: event.files.join(', ') }));
  else if (event.type === 'fallback') {
    setStatus(t('fallback', { failed: event.failed, next: event.next }));
    // From here on another AI gets the screenshot: say so.
    state.ai = event.next;
    state.backups = state.backups.filter((b) => b !== event.next);
    renderComposer();
  } else if (event.type === 'turn') {
    state.turns.push(event.turn);
    if (event.turn.ai && event.turn.ai !== state.ai) state.ai = event.turn.ai;
    state.backups = []; // the AI that answered is kept for the rest of the conversation
    if (image) state.shots.set(event.turn.id, image);
    return true;
  } else if (event.type === 'error') {
    addError(question, image, event.stopped ? t('stopped') : event.message, !!event.stopped);
    return true;
  }
  return false;
}

/** @param {string} text */
function setStatus(text) {
  if (!state.pending) return;
  state.pending.status = text;
  const node = document.querySelector('.working .status');
  if (node) node.textContent = text;
}

/**
 * @param {string} question
 * @param {string} image
 * @param {string} message
 * @param {boolean} stopped
 */
function addError(question, image, message, stopped) {
  const id = `e${++state.errors}`;
  state.turns.push({ id, question, error: message, stopped });
  if (image) state.shots.set(id, image);
}

// ---------- showing the conversation ----------

/** @type {Map<any, HTMLElement>} */
const turnNodes = new Map();
/** @type {HTMLElement | null} */
let lastShown = null;

function renderTurns() {
  const box = $('turns');
  for (const turn of state.turns) {
    if (!turnNodes.has(turn.id)) {
      const node = buildTurn(turn);
      turnNodes.set(turn.id, node);
      box.append(node);
    }
  }
  for (const [id, node] of turnNodes) {
    if (!state.turns.some((x) => x.id === id)) {
      node.remove();
      turnNodes.delete(id);
    }
  }
  document.getElementById('pending')?.remove();
  if (state.pending) box.append(buildPending(state.pending));
  $('new-chat').hidden = !state.turns.length || state.busy;
  $('screen').classList.toggle('compact', state.turns.length > 0 || state.pending != null);
  // A new answer is read from its top: bring the question it belongs to to the top of the window.
  const newest = /** @type {HTMLElement | null} */ (box.lastElementChild);
  if (newest && newest !== lastShown) {
    lastShown = newest;
    $('main').scrollTop = newest.offsetTop - $('main').offsetTop - 8;
  }
}

/** @param {any} turn */
function refreshTurn(turn) {
  const i = state.turns.findIndex((x) => x.id === turn.id);
  if (i >= 0) state.turns[i] = turn;
  const old = turnNodes.get(turn.id);
  const node = buildTurn(turn);
  turnNodes.set(turn.id, node);
  if (old) old.replaceWith(node);
  if (old && old === lastShown) lastShown = node;
}

/**
 * @param {string} question
 * @param {string | undefined} shot
 * @param {any[]} [marks]
 */
function buildQuestion(question, shot, marks = []) {
  return el('div', { class: 'q' }, [
    el('div', { class: 'q-text', text: question.trim() || t('whatsWrong') }),
    shot && el('button', { class: 'thumb', title: t('screenAlt'), onclick: () => openLightbox(shot, marks) }, [el('img', { src: shot, alt: t('screenAlt') })]),
  ]);
}

/** @param {NonNullable<typeof state.pending>} pending */
function buildPending(pending) {
  const seconds = el('span', { class: 'muted', text: t('seconds', { n: Math.round((Date.now() - pending.started) / 1000) }) });
  seconds.dataset.started = String(pending.started);
  return el('article', { class: 'turn', id: 'pending' }, [
    buildQuestion(pending.question, pending.image),
    el('div', { class: 'a card working' }, [el('span', { class: 'spinner' }), el('span', { class: 'status', text: pending.status }), seconds]),
  ]);
}

/** @param {any} turn */
function buildTurn(turn) {
  const shot = state.shots.get(turn.id);
  if (turn.error) {
    return el('article', { class: 'turn' }, [
      buildQuestion(turn.question, shot),
      el('div', { class: `a card${turn.stopped ? '' : ' error'}` }, [el('div', { class: 'md' }, [turn.stopped ? null : el('strong', { text: `${t('errorTitle')}: ` }), turn.error])]),
    ]);
  }
  const md = el('div', { class: 'md' });
  md.innerHTML = renderMarkdown(turn.markdown); // renderMarkdown escapes everything it is given
  for (const pre of md.querySelectorAll('pre')) {
    const button = el('button', { class: 'copy', text: t('copy') });
    button.addEventListener('click', async () => {
      await navigator.clipboard.writeText(pre.querySelector('code')?.textContent ?? '').catch(() => {});
      button.textContent = t('copied');
      button.classList.add('done');
      setTimeout(() => {
        button.textContent = t('copy');
        button.classList.remove('done');
      }, 1400);
    });
    pre.append(button);
  }
  const files = turn.readFiles?.length ? ` · ${t('readFiles', { files: turn.readFiles.join(', ') })}` : '';
  return el('article', { class: 'turn', 'data-id': turn.id }, [
    buildQuestion(turn.question, shot, turn.marks),
    el('div', { class: 'a card' }, [
      md,
      shot && turn.marks?.length ? buildMarkedShot(shot, turn.marks, true) : null,
      turn.fix ? buildFix(turn) : null,
      turn.fixProblem ? el('div', { class: 'fix-note', text: t('fixProblem', { reason: turn.fixProblem }) }) : null,
      el('div', { class: 'meta', text: t('answeredBy', { ai: turn.ai, time: t('seconds', { n: Math.round(turn.ms / 1000) }) }) + files }),
    ]),
  ]);
}

/**
 * The screenshot with numbered boxes around the places the AI points at.
 * @param {string} shot
 * @param {any[]} marks
 * @param {boolean} clickable
 */
function buildMarkedShot(shot, marks, clickable) {
  const box = el(clickable ? 'button' : 'div', { class: 'shot-box', title: clickable ? t('pointsAt') : null }, [el('img', { src: shot, alt: t('screenAlt') })]);
  marks.forEach((m, i) => {
    // The number sits beside the box, not on what the box shows: to its left, or above it at the picture's left edge.
    const where = m.x >= 0.07 ? 'side' : m.y >= 0.08 ? 'above' : 'inside';
    const mark = el('div', { class: `mark ${where}` }, [el('span', { text: String(i + 1) })]);
    mark.style.left = `${m.x * 100}%`;
    mark.style.top = `${m.y * 100}%`;
    mark.style.width = `${m.w * 100}%`;
    mark.style.height = `${m.h * 100}%`;
    box.append(mark);
  });
  if (clickable) box.addEventListener('click', () => openLightbox(shot, marks));
  const caption = el(
    'figcaption',
    {},
    marks.filter((m) => m.label).map((m) => el('span', {}, [el('b', { text: String(marks.indexOf(m) + 1) }), m.label])),
  );
  return el('figure', { class: 'shot' }, [box, caption]);
}

/** @param {any} turn */
function buildFix(turn) {
  const fix = turn.fix;
  const files = fix.files.map((/** @type {any} */ f) =>
    el('div', { class: 'file' }, [
      el('div', { class: 'file-name' }, [
        el('span', { text: f.path }),
        f.isNew ? el('span', { class: 'new', text: t('newFile') }) : null,
        f.added ? el('span', { class: 'plus', text: `+${f.added}` }) : null,
        f.removed ? el('span', { class: 'minus', text: `−${f.removed}` }) : null,
      ]),
      el(
        'div',
        { class: 'diff' },
        f.lines.map((/** @type {any} */ l) =>
          l.op === '…'
            ? el('div', { class: 'dl gap', text: t('unchanged', { n: l.text }) })
            : el('div', { class: `dl ${l.op === '+' ? 'add' : l.op === '-' ? 'del' : 'ctx'}` }, [
                el('span', { class: 'no', text: String(l.op === '-' ? l.oldNo : l.newNo) }),
                el('span', { class: 'sign', text: l.op === ' ' ? '' : l.op === '-' ? '−' : '+' }),
                el('code', { text: l.text || ' ' }),
              ]),
        ),
      ),
    ]),
  );
  const state_ = el('div', { class: 'fix-state', hidden: true });
  const button = el('button', { class: 'primary fix-btn', text: t('fixButton') });
  const undo = el('button', { class: 'link undo-btn', text: t('undo') });
  const say = (/** @type {string} */ cls, /** @type {string} */ text, /** @type {string} */ path = '') => {
    state_.className = `fix-state ${cls}`;
    withPath(state_, text, path);
    state_.hidden = false;
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      refreshTurn((await api('/api/fix', { turn: turn.id })).turn);
      renderComposer();
    } catch (e) {
      button.disabled = false;
      say('problem', e instanceof Error ? e.message : String(e));
    }
  });
  undo.addEventListener('click', async () => {
    undo.disabled = true;
    try {
      const result = await api('/api/undo', { turn: turn.id });
      const node = (refreshTurn(result.turn), turnNodes.get(turn.id));
      if (result.skipped.length) {
        const note = node?.querySelector('.fix-state');
        if (note) {
          note.className = 'fix-state problem';
          withPath(note, t('undoSkipped', { files: result.skipped.map((/** @type {any} */ s) => s.path).join(', '), dir: PATH_MARK }), result.backupShown || result.backupDir);
          /** @type {HTMLElement} */ (note).title = result.backupDir;
        }
      }
      renderComposer();
    } catch (e) {
      undo.disabled = false;
      say('problem', e instanceof Error ? e.message : String(e));
    }
  });
  const actions =
    fix.status === 'applied'
      ? el('div', { class: 'fix-actions' }, [undo])
      : el('div', { class: 'fix-actions' }, [button, el('span', { class: 'muted', text: t('fixHint') })]);
  if (fix.status === 'applied') {
    say('ok', `✓ ${t('fixApplied', { dir: PATH_MARK })}`, fix.backupShown || fix.backupDir);
    state_.title = fix.backupDir; // the full path
  }
  if (fix.status === 'undone') say('', t('fixUndone'));
  return el('div', { class: `fix ${fix.status}` }, [el('div', { class: 'fix-head', text: t('fixTitle') }), ...files, state_, actions]);
}

const PATH_MARK = '\u0000';
/**
 * Put a sentence into a node, with the folder path in it set in the code font
 * (in some fonts on Korean Windows a backslash is drawn as a won sign).
 * @param {Element} node @param {string} text  with PATH_MARK where the path goes @param {string} path
 */
function withPath(node, text, path) {
  const [before, after] = text.split(PATH_MARK);
  node.textContent = '';
  node.append(before);
  if (after != null) node.append(el('code', { class: 'path', text: path }), after);
}

/**
 * @param {string} shot
 * @param {any[]} marks
 */
function openLightbox(shot, marks) {
  $('lightbox-body').replaceChildren(buildMarkedShot(shot, marks ?? [], false));
  $('lightbox').hidden = false;
}

// ---------- the question box ----------

function renderComposer() {
  const sharing = state.share != null;
  $('question').placeholder = sharing ? t('placeholder') : t('placeholderNoScreen');
  $('ask').textContent = state.busy ? t('stop') : t('ask');
  $('ask').classList.toggle('stop', state.busy);
  $('toggle-note').textContent = state.noteOpen ? t('removeNote') : t('addNote');
  $('note').hidden = !state.noteOpen;
  $('note').placeholder = t('notePlaceholder');
  $('ai').textContent = state.ai;
  $('privacy').textContent = !state.ai ? '' : state.backups.length ? t('privacyBackup', { ai: state.ai, next: state.backups.join(', ') }) : t('privacy', { ai: state.ai });
  /** @type {HTMLElement[]} */
  const chips = [];
  const last = state.turns[state.turns.length - 1];
  if (sharing && !state.busy) {
    if (last && !last.error) chips.push(el('button', { class: 'chip', id: 'look-again', text: t('lookAgain'), onclick: () => ask(t('lookAgainQuestion')) }));
    else chips.push(el('button', { class: 'chip', id: 'whats-wrong', text: t('whatsWrong'), onclick: () => ask(t('whatsWrong')) }));
  }
  $('chips').replaceChildren(...chips);
}

function autosize() {
  const box = $('question');
  box.style.height = 'auto';
  box.style.height = `${Math.min(box.scrollHeight + 2, 140)}px`;
}

function toggleNote() {
  state.noteOpen = !state.noteOpen;
  if (!state.noteOpen) $('note').value = '';
  renderComposer();
  if (state.noteOpen) $('note').focus();
}

function submit() {
  if (state.busy) {
    api('/api/stop', {}).catch(() => {});
    return;
  }
  const question = $('question').value.trim();
  if (!question && !state.share) return $('question').focus();
  ask(question || t('whatsWrong'));
}

// ---------- words ----------

function renderWords() {
  document.documentElement.lang = lang;
  $('hero-title').textContent = t('heroTitle');
  $('hero-text').textContent = t('heroText');
  $('share').textContent = t('share');
  $('share-hint').textContent = t('shareHint');
  $('stop-share').textContent = t('stopShare');
  $('change-share').textContent = t('changeShare');
  $('lang').textContent = t('otherLang');
  $('new-chat').textContent = t('newChat');
  $('lightbox-close').textContent = t('close');
  renderScreen();
  renderComposer();
  // Answers are kept; only the window's own words change.
  for (const turn of state.turns) refreshTurn(turn);
}

// ---------- start ----------

$('share').addEventListener('click', startShare);
$('change-share').addEventListener('click', startShare);
$('stop-share').addEventListener('click', stopShare);
$('ask').addEventListener('click', submit);
$('toggle-note').addEventListener('click', toggleNote);
$('question').addEventListener('input', autosize);
$('question').addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
  // isComposing: Enter that finishes a Korean, Japanese or Chinese syllable must not send.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
});
$('lang').addEventListener('click', () => {
  lang = lang === 'ko' ? 'en' : 'ko';
  localStorage.setItem('unstuck-lang', lang);
  t = translator(lang);
  renderWords();
});
$('new-chat').addEventListener('click', async () => {
  await api('/api/reset', {});
  state.turns = [];
  state.shots.clear();
  renderTurns();
  renderComposer();
});
$('lightbox').addEventListener('click', (/** @type {MouseEvent} */ e) => {
  if (e.target === $('lightbox') || e.target === $('lightbox-close')) $('lightbox').hidden = true;
});
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('lightbox').hidden = true;
});
// Closing the window tells unstuck to stop (a reload cancels that when the page asks for its state again).
addEventListener('pagehide', () => navigator.sendBeacon(`/api/bye?t=${encodeURIComponent(token)}`));
setInterval(tickScreen, 500);
// While this window is behind other windows the browser slows that timer down, to once a minute after a while.
// A worker's timer keeps its pace, so the picture "from before you came back here" stays fresh.
const debug = { workerTicks: 0 };
try {
  new Worker('tick.js').onmessage = () => {
    debug.workerTicks++;
    tickScreen();
  };
} catch {
  /* the timer above still runs */
}
setInterval(() => {
  const node = /** @type {HTMLElement | null} */ (document.querySelector('#pending [data-started]'));
  if (node) node.textContent = t('seconds', { n: Math.round((Date.now() - Number(node.dataset.started)) / 1000) });
}, 1000);

renderWords();
try {
  const info = await api('/api/state');
  state.ai = info.ai;
  state.backups = info.backups ?? [];
  state.project = info.project;
  state.turns = info.turns;
  $('project').textContent = info.project;
  $('project').title = info.root;
  $('ai').textContent = info.ai;
  document.title = `unstuck · ${info.project}`;
  renderTurns();
  renderComposer();
} catch (e) {
  showBanner(e instanceof Error ? e.message : String(e));
}
// For tests and for the curious: the window's state.
Object.assign(window, { unstuck: { state, ask, debug, ready: true } });
