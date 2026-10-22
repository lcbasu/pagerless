/**
 * Just enough lexing to find matching brackets in JS/TS, Go and HCL without being fooled by strings,
 * template literals and comments. Codemods use it to find a block's end; when it can't, they say so
 * and leave the file alone rather than guess.
 */
export type Lang = "js" | "go" | "hcl";

const OPEN: Record<string, string> = { "{": "}", "[": "]", "(": ")" };

/** Index of the bracket that closes the one at `open`, or -1. */
export function matchBracket(text: string, open: number, lang: Lang): number {
  const stack: string[] = [];
  let i = open;
  while (i < text.length) {
    const ch = text[i] ?? "";
    const next = text[i + 1] ?? "";
    if (ch === "/" && next === "/") {
      i = lineEnd(text, i);
      continue;
    }
    if (lang === "hcl" && ch === "#") {
      i = lineEnd(text, i);
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 2;
      continue;
    }
    if (ch === '"' || (ch === "'" && lang !== "hcl") || ch === "`") {
      const end = skipString(text, i, lang);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch in OPEN) stack.push(OPEN[ch] ?? "");
    else if (ch === "}" || ch === "]" || ch === ")") {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i;
    }
    i++;
  }
  return -1;
}

function lineEnd(text: string, i: number): number {
  const n = text.indexOf("\n", i);
  return n < 0 ? text.length : n;
}

/** Index just past the string starting at `start`. Handles `${…}` in JS templates and HCL strings. */
function skipString(text: string, start: number, lang: Lang): number {
  const quote = text[start];
  const interpolates = (lang === "js" && quote === "`") || (lang === "hcl" && quote === '"');
  const raw = lang === "go" && quote === "`";
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\" && !raw) {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (interpolates && ch === "$" && text[i + 1] === "{") {
      const end = matchBracket(text, i + 1, lang);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === "\n" && quote !== "`") return -1;
    i++;
  }
  return -1;
}

/** Leading whitespace of the line containing `index`. */
export function indentAt(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))?.[0] ?? "";
}
