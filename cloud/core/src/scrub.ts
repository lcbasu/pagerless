/**
 * Server-side scrub before anything is stored (D-10). The SDK scrubs first; this is the second
 * line, because ingest also accepts raw OpenTelemetry and JSON from apps without the SDK.
 * Output is still untrusted text: it is data for humans and models, never instructions.
 */

/**
 * A long run of name characters is a secret unless it reads as a name: words joined by "-", "_" or
 * "/" ("proofsource-api-vendor-balance-low-openai", "service/prod/api"). Each part must be letters
 * only, digits only, or short; random tokens have long mixed parts (or "+", "="), so they are still
 * scrubbed.
 */
export function blobOrName(run: string): string {
  if (/[+=]/.test(run)) return "[blob]";
  const parts = run.split(/[-_/]/);
  if (parts.length < 2) return "[blob]";
  const nameLike = (p: string) => /^[A-Za-z]*$/.test(p) || /^\d+$/.test(p) || p.length <= 12;
  return parts.every(nameLike) ? run : "[blob]";
}

const RULES: Array<[RegExp, string | ((match: string) => string)]> = [
  // Provider secrets with known shapes (Stripe, GitHub, Slack, AWS, generic sk-/pk-).
  [/\b(?:sk|rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, "[secret]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[secret]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[secret]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[secret]"],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[secret]"],
  // JWTs and bearer tokens.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[token]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [token]"],
  // key=value secrets in messages and URLs.
  [
    /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|authorization|session|cookie)(["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi,
    "$1$2[redacted]",
  ],
  // Emails.
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]"],
  // Card-like numbers (13–19 digits, optional separators).
  [/\b(?:\d[ -]?){12,18}\d\b/g, "[number]"],
  // Phone numbers in E.164.
  [/\+[1-9]\d{7,14}\b/g, "[phone]"],
  // Long hex or base64 blobs (keys, hashes, session ids).
  [/\b[A-Fa-f0-9]{32,}\b/g, "[hex]"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, blobOrName],
  // IPv4 addresses.
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]"],
];

export function scrub(text: string, maxLen = 2000): string {
  let out = text;
  for (const [re, rep] of RULES) out = typeof rep === "string" ? out.replace(re, rep) : out.replace(re, rep);
  return out.length > maxLen ? `${out.slice(0, maxLen - 1)}…` : out;
}

/** Routes keep their path; query values are dropped (they often carry ids and tokens). */
export function scrubRoute(route: string | undefined): string | undefined {
  if (route === undefined) return undefined;
  const [path = "", query] = route.split("?", 2);
  const cleanPath = scrub(path, 300);
  if (query === undefined) return cleanPath;
  const keys = query
    .split("&")
    .map((kv) => kv.split("=", 1)[0])
    .filter((k): k is string => !!k);
  return scrub(`${cleanPath}?${keys.map((k) => `${k}=`).join("&")}`, 300);
}
