// @ts-check

/**
 * Line diff (Myers, O(ND)) as a list of operations.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {{ op: ' ' | '-' | '+', text: string }[]}
 */
export function diffLines(a, b) {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  /** @type {number[]} */
  let v = new Array(2 * max + 2).fill(0);
  /** @type {number[][]} */
  const trace = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[k - 1 + max] < v[k + 1 + max])) x = v[k + 1 + max];
      else x = v[k - 1 + max] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[k + max] = x;
      if (x >= n && y >= m) {
        trace.push(v.slice());
        break outer;
      }
    }
  }
  /** @type {{ op: ' ' | '-' | '+', text: string }[]} */
  const ops = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 2; d >= 0; d--) {
    const vd = trace[d];
    const k = x - y;
    let prevK;
    if (k === -d || (k !== d && vd[k - 1 + max] < vd[k + 1 + max])) prevK = k + 1;
    else prevK = k - 1;
    const prevX = vd[prevK + max];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ op: ' ', text: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ op: '+', text: b[y - 1] });
      else ops.push({ op: '-', text: a[x - 1] });
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push({ op: ' ', text: a[x - 1] });
    x--;
    y--;
  }
  return ops.reverse();
}

/**
 * Unified-style diff text with a few lines of context around each change.
 * @param {string} oldText
 * @param {string} newText
 * @param {{ context?: number, color?: { red: (s: string) => string, green: (s: string) => string, gray: (s: string) => string } }} [opts]
 */
export function formatDiff(oldText, newText, opts = {}) {
  const ctx = opts.context ?? 2;
  const ops = diffLines(oldText.replace(/\r\n/g, '\n').split('\n'), newText.replace(/\r\n/g, '\n').split('\n'));
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, idx) => {
    if (o.op === ' ') return;
    for (let k = Math.max(0, idx - ctx); k <= Math.min(ops.length - 1, idx + ctx); k++) keep[k] = true;
  });
  const out = [];
  let skipped = 0;
  let added = 0;
  let removed = 0;
  ops.forEach((o, idx) => {
    if (o.op === '+') added++;
    if (o.op === '-') removed++;
    if (!keep[idx]) {
      skipped++;
      return;
    }
    if (skipped) {
      out.push((opts.color?.gray || String)(`   ⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'}`));
      skipped = 0;
    }
    const line = `${o.op} ${o.text}`;
    out.push(o.op === '+' ? (opts.color?.green || String)(line) : o.op === '-' ? (opts.color?.red || String)(line) : line);
  });
  if (skipped) out.push((opts.color?.gray || String)(`   ⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'}`));
  return { text: out.join('\n'), added, removed };
}
