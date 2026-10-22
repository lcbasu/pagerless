import { hashKey } from "./hash.js";

/**
 * Fingerprints must be stable across deploys, hosts and restarts, so they use what survives a
 * rebuild: error type, function names, file names (no line/column numbers, no absolute paths, no
 * bundler content hashes) and the normalised route.
 */

export interface Frame {
  fn: string;
  file: string;
}

const V8_FRAME = /^\s*at (?:(.+?) \()?(.+?):\d+:\d+\)?\s*$/;
const V8_FRAME_NO_POS = /^\s*at (?:(.+?) \()?([^():]+)\)?\s*$/;
const GECKO_FRAME = /^\s*(.*?)@(.+?):\d+:\d+\s*$/;

const MAX_FRAMES = 5;

export function normalizeFile(raw: string): string {
  let file = raw.replace(/^file:\/\//, "").replace(/^webpack(?:-internal)?:\/\/\/?/, "");
  file = file.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, ""); // https://cdn.host/x.js → /x.js
  file = file.replace(/[?#].*$/, "");
  file = file.replace(/\\/g, "/");
  const nm = file.lastIndexOf("node_modules/");
  if (nm >= 0) {
    // node_modules/.pnpm/zod@4.6.7/node_modules/zod/x.js → zod/x.js
    file = file.slice(nm + "node_modules/".length);
  } else {
    const parts = file.split("/").filter(Boolean);
    file = parts.slice(-2).join("/");
  }
  // Bundler content hashes: chunk-3f9a1c2b.js, page.4f2a9e1b7c.mjs, app-B7x9k2Qa.js (must contain a digit).
  file = file.replace(/([.-])(?=[0-9a-z_]*\d)[0-9a-z_]{6,}(?=\.[cm]?[jt]sx?$)/i, "$1*");
  return file;
}

function normalizeFn(raw: string | undefined): string {
  if (!raw) return "?";
  let fn = raw
    .trim()
    .replace(/^async /, "")
    .replace(/^new /, "");
  fn = fn.replace(/ \[as [^\]]+\]$/, "");
  fn = fn.replace(/^Object\./, "");
  return fn || "?";
}

function isInternal(file: string): boolean {
  return (
    file.startsWith("node:") ||
    file.startsWith("internal/") ||
    file.includes("(native)") ||
    file === "native" ||
    file.startsWith("<anonymous>")
  );
}

function isSdkFrame(file: string): boolean {
  return /(?:^|\/)pagerless\/(?:dist|src)\//.test(file) || file.startsWith("pagerless/");
}

export function parseStack(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const frames: Frame[] = [];
  for (const line of stack.split("\n")) {
    const m = V8_FRAME.exec(line) ?? GECKO_FRAME.exec(line) ?? V8_FRAME_NO_POS.exec(line);
    if (!m) continue;
    const file = m[2];
    if (!file) continue;
    frames.push({ fn: normalizeFn(m[1]), file });
  }
  return frames;
}

/** Top frames that identify the code path: app frames first, internals and the SDK itself skipped. */
export function topFrames(stack: string | undefined): string[] {
  const all = parseStack(stack);
  const useful = all.filter((f) => !isInternal(f.file) && !isSdkFrame(normalizeFile(f.file)));
  const chosen = (useful.length > 0 ? useful : all).slice(0, MAX_FRAMES);
  return chosen.map((f) => `${f.fn}@${normalizeFile(f.file)}`);
}

/** Variable parts of a message (ids, numbers, quoted values) collapse so "user 41 not found" groups. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
    .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
    .replace(/"[^"]{0,200}"|'[^']{0,200}'|`[^`]{0,200}`/g, "<str>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .slice(0, 200);
}

const ID_SEGMENT = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{8,}$/i,
  /^[A-Za-z0-9_-]{20,}$/,
  /^[a-z]{2,6}_[A-Za-z0-9]{8,}$/, // prefixed ids: cus_9s8d7f6g, prb_01J…
];

/** `/orders/123/items?x=1` → `/orders/:id/items`. Bounded cardinality for grouping. */
export function normalizeRoute(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let path = raw;
  const scheme = path.indexOf("://");
  if (scheme >= 0) {
    const slash = path.indexOf("/", scheme + 3);
    path = slash >= 0 ? path.slice(slash) : "/";
  }
  path = path.replace(/[?#].*$/, "");
  const segments = path.split("/").map((seg) => {
    if (!seg || seg.startsWith(":") || seg.startsWith("[")) return seg;
    if (seg.includes("@")) return ":id";
    if (!/\d/.test(seg)) return seg;
    return ID_SEGMENT.some((re) => re.test(seg)) ? ":id" : seg;
  });
  const out = segments.join("/") || "/";
  return out.length > 300 ? out.slice(0, 300) : out;
}

export interface FingerprintInput {
  type: string;
  stack?: string | undefined;
  message?: string | undefined;
  route?: string | undefined;
}

/** Stable hash of (error type + normalised top frames + route); message only when there are no frames. */
export function fingerprint(input: FingerprintInput): string {
  const frames = topFrames(input.stack);
  const body = frames.length > 0 ? frames.join("|") : `msg:${normalizeMessage(input.message ?? "")}`;
  return hashKey(`${input.type}\n${body}\n${input.route ?? ""}`);
}

export function fingerprintOf(...parts: readonly (string | number | undefined)[]): string {
  return hashKey(parts.map((p) => (p === undefined ? "" : String(p))).join("\n"));
}
