import { matchBracket } from "./scan.js";

/** One `resource "type" "name" { … }` block, with where its body sits in the file. */
export type TfResource = {
  file: string;
  type: string;
  name: string;
  /** Text between the braces. */
  body: string;
  /** Offsets of `{` and `}` in the file. */
  open: number;
  close: number;
};

const RESOURCE_RE = /^[ \t]*(resource|data)[ \t]+"([A-Za-z0-9_]+)"[ \t]+"([A-Za-z0-9_-]+)"[ \t]*\{/gm;

export function tfBlocks(file: string, text: string, kind: "resource" | "data" = "resource"): TfResource[] {
  const out: TfResource[] = [];
  for (const m of text.matchAll(RESOURCE_RE)) {
    if (m[1] !== kind) continue;
    const open = (m.index ?? 0) + m[0].length - 1;
    const close = matchBracket(text, open, "hcl");
    if (close < 0) continue;
    out.push({ file, type: m[2] ?? "", name: m[3] ?? "", body: text.slice(open + 1, close), open, close });
  }
  return out;
}

/** Top-level attributes only (nested blocks are skipped), so `name` inside `target {}` is not the resource's. */
export function topLevel(body: string): string {
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i] ?? "";
    if (ch === "{" || ch === "[" || ch === "(") {
      const close = matchBracket(body, i, "hcl");
      if (close < 0) return out;
      // Nested blocks vanish; lists and calls stay, on one line, so `^key =` never matches inside them.
      out += ch === "{" ? "{}" : `${ch}${body.slice(i + 1, close).replace(/\s+/g, " ")}${body[close] ?? ""}`;
      i = close;
      continue;
    }
    if (ch === '"') {
      const end = body.indexOf('"', i + 1);
      // Interpolations are kept as text; only their braces matter above.
      out += body.slice(i, end < 0 ? body.length : end + 1);
      i = end < 0 ? body.length : end;
      continue;
    }
    out += ch;
  }
  return out;
}

/** `key = "literal"` at the top level of a block. Null when absent or not a plain string. */
export function strAttr(body: string, key: string): string | null {
  const m = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*"([^"\\n]*)"`, "m").exec(topLevel(body));
  return m?.[1] ?? null;
}

/** `key = <expression>` at the top level, as text up to the end of the line. */
export function exprAttr(body: string, key: string): string | null {
  const m = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*(.+)$`, "m").exec(topLevel(body));
  return m?.[1]?.trim() ?? null;
}

/** `aws_sns_topic.alerts` references in an expression. */
export function refs(expr: string, type: string): string[] {
  return [...expr.matchAll(new RegExp(`\\b${type}\\.([A-Za-z0-9_-]+)`, "g"))].map((m) => m[1] ?? "");
}

/**
 * How many real things a block makes: 1, or the size of a literal `count` / `for_each`.
 * `approx` is true when the count comes from a variable we can't read.
 */
export function multiplicity(body: string): { n: number; approx: boolean } {
  const top = topLevel(body);
  const count = /^[ \t]*count[ \t]*=[ \t]*(\d+)[ \t]*$/m.exec(top);
  if (count) return { n: Number(count[1]), approx: false };
  if (/^[ \t]*count[ \t]*=/m.test(top)) return { n: 1, approx: true };
  const fe = /^[ \t]*for_each[ \t]*=[ \t]*(.*)$/m.exec(top);
  if (!fe) return { n: 1, approx: false };
  const list = /^(?:toset\()?\[([^\]]*)\]\)?\s*$/.exec(fe[1]?.trim() ?? "");
  if (list) {
    const items = (list[1] ?? "").split(",").filter((s) => s.trim().length > 0);
    return { n: items.length, approx: false };
  }
  return { n: 1, approx: true };
}
