/** A unified diff (git style, 3 lines of context) for showing planned edits. No dependency needed. */

type Op = { kind: " " | "-" | "+"; line: string };

function lines(text: string | null): string[] {
  if (text === null || text === "") return [];
  const l = text.split("\n");
  if (l.at(-1) === "") l.pop();
  return l;
}

/**
 * Line diff (Myers, O((N+M)·D)): cost grows with the size of the change, not the file, so a 5,000-line
 * file with a 7-line insert diffs as 7 inserted lines. Regression: an LCS table with a size cap fell
 * back to "delete everything, add everything" on big files and showed a 7,853-line rewrite.
 */
function ops(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const keep = (l: string): Op => ({ kind: " ", line: l });
  const mid = myers(a.slice(pre, a.length - suf), b.slice(pre, b.length - suf));
  return [...a.slice(0, pre).map(keep), ...mid, ...a.slice(a.length - suf).map(keep)];
}

/** Edits beyond this many lines are shown as a plain replace (keeps memory bounded on rewrites). */
const MAX_D = 4000;

function myers(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let done = false;
  for (let d = 0; d <= max && !done; d++) {
    if (d > MAX_D) {
      return [...a.map((line): Op => ({ kind: "-", line })), ...b.map((line): Op => ({ kind: "+", line }))];
    }
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && (v[off + k - 1] ?? 0) < (v[off + k + 1] ?? 0))
          ? (v[off + k + 1] ?? 0)
          : (v[off + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        done = true;
        break;
      }
    }
  }
  // Walk back through the saved frontiers.
  const out: Op[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d] as Int32Array;
    const k = x - y;
    const down = k === -d || (k !== d && (vd[off + k - 1] ?? 0) < (vd[off + k + 1] ?? 0));
    const pk = down ? k + 1 : k - 1;
    const px = vd[off + pk] ?? 0;
    const py = px - pk;
    while (x > px && y > py) {
      out.push({ kind: " ", line: a[x - 1] ?? "" });
      x--;
      y--;
    }
    if (d > 0) {
      if (down) out.push({ kind: "+", line: b[y - 1] ?? "" });
      else out.push({ kind: "-", line: a[x - 1] ?? "" });
      x = px;
      y = py;
    }
  }
  return out.reverse();
}

export function unifiedDiff(path: string, before: string | null, after: string, context = 3): string {
  const a = lines(before);
  const b = lines(after);
  const all = ops(a, b);
  const changed = all.map((o, i) => (o.kind === " " ? -1 : i)).filter((i) => i >= 0);
  if (changed.length === 0) return "";
  const head = [`--- ${before === null ? "/dev/null" : `a/${path}`}`, `+++ b/${path}`];
  // Group changes whose context overlaps into hunks.
  const hunks: Array<[number, number]> = [];
  for (const i of changed) {
    const last = hunks.at(-1);
    if (last && i - last[1] <= context * 2 + 1) last[1] = i;
    else hunks.push([i, i]);
  }
  const body: string[] = [];
  for (const [first, last] of hunks) {
    const from = Math.max(0, first - context);
    const to = Math.min(all.length - 1, last + context);
    let aStart = 0;
    let bStart = 0;
    for (let k = 0; k < from; k++) {
      if (all[k]?.kind !== "+") aStart++;
      if (all[k]?.kind !== "-") bStart++;
    }
    const slice = all.slice(from, to + 1);
    const aLen = slice.filter((o) => o.kind !== "+").length;
    const bLen = slice.filter((o) => o.kind !== "-").length;
    body.push(`@@ -${aLen ? aStart + 1 : aStart},${aLen} +${bLen ? bStart + 1 : bStart},${bLen} @@`);
    for (const o of slice) body.push(`${o.kind}${o.line}`);
  }
  return `${[...head, ...body].join("\n")}\n`;
}
