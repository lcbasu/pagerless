/**
 * Tiny HTML builder: a tagged template that escapes every interpolated value unless it is already
 * Html. No framework: pages are static strings, written once at build time.
 */
export class Html {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

type Part = Html | string | number | boolean | null | undefined | Part[];

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

function flat(p: Part): string {
  if (p === null || p === undefined || p === false || p === true) return "";
  if (p instanceof Html) return p.value;
  if (Array.isArray(p)) return p.map(flat).join("");
  return esc(String(p));
}

export function html(strings: TemplateStringsArray, ...values: Part[]): Html {
  let out = strings[0] ?? "";
  for (let i = 0; i < values.length; i++) out += flat(values[i]) + (strings[i + 1] ?? "");
  return new Html(out);
}

/** Trusted markup (our own generated strings only). */
export function raw(s: string): Html {
  return new Html(s);
}

export function join(parts: Part[]): Html {
  return new Html(parts.map(flat).join(""));
}
