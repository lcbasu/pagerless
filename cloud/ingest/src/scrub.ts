/**
 * Secrets out of AWS free text (ECS stop reasons, alarm reasons) before it goes into tags and
 * samples. Same rules as cloud/core/src/scrub.ts, which scrubs again before storing; workers do not
 * import each other, so the rules are kept here too. Keep the two in step.
 * Output is still untrusted text: data for humans and models, never instructions.
 */

/** Words joined by "-", "_" or "/" are names ("proofsource-api-deploy-health"); long mixed runs are secrets. */
function blobOrName(run: string): string {
  if (/[+=]/.test(run)) return "[blob]";
  const parts = run.split(/[-_/]/);
  if (parts.length < 2) return "[blob]";
  const nameLike = (p: string) => /^[A-Za-z]*$/.test(p) || /^\d+$/.test(p) || p.length <= 12;
  return parts.every(nameLike) ? run : "[blob]";
}

const RULES: Array<[RegExp, string | ((match: string) => string)]> = [
  [/\b(?:sk|rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, "[secret]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "[secret]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[secret]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[secret]"],
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[secret]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[token]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [token]"],
  [
    /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|authorization|session|cookie)(["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi,
    "$1$2[redacted]",
  ],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]"],
  [/\b(?:\d[ -]?){12,18}\d\b/g, "[number]"],
  [/\+[1-9]\d{7,14}\b/g, "[phone]"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "[hex]"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, blobOrName],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]"],
];

/** Secrets replaced; the caller makes it one plain line and caps it. */
export function scrub(text: string): string {
  let out = text;
  for (const [re, rep] of RULES) out = typeof rep === "string" ? out.replace(re, rep) : out.replace(re, rep);
  return out;
}
