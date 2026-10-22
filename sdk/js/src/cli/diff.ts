/** A unified diff (git style, 3 lines of context) for showing planned edits. No dependency needed. */

type Op = { kind: " " | "-" | "+"; line: string };

function lines(text: string | null): string[] {
  if (text === null || text === "") return [];
  const l = text.split("\n");
  if (l.at(-1) === "") l.pop();
  return l;
}

/** Line diff by longest common subsequence. Big files fall back to "replace all" rather than stall. */
function ops(a: string[], b: string[]): Op[] {
  // Common prefix and suffix first: edits here are small, files can be long.
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const out: Op[] = a.slice(0, pre).map((line) => ({ kind: " ", line }));
  if (am.length * bm.length > 4_000_000) {
    out.push(...am.map((line): Op => ({ kind: "-", line })), ...bm.map((line): Op => ({ kind: "+", line })));
  } else {
    const n = am.length;
    const m = bm.length;
    const t: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      const row = t[i] as Uint32Array;
      const below = t[i + 1] as Uint32Array;
      for (let j = m - 1; j >= 0; j--) {
        row[j] = am[i] === bm[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, row[j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        out.push({ kind: " ", line: am[i] ?? "" });
        i++;
        j++;
      } else if (i < n && (j >= m || (t[i + 1]?.[j] ?? 0) >= (t[i]?.[j + 1] ?? 0))) {
        out.push({ kind: "-", line: am[i] ?? "" });
        i++;
      } else {
        out.push({ kind: "+", line: bm[j] ?? "" });
        j++;
      }
    }
  }
  out.push(...a.slice(a.length - suf).map((line): Op => ({ kind: " ", line })));
  return out;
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
