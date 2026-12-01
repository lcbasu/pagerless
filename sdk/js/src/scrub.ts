/**
 * Scrubbing runs inside the customer's app, before anything is queued or sent.
 * Rules are ordered: the most specific shapes (URL credentials, JWTs, known key formats) run first so
 * later, broader rules never see half a secret.
 *
 * Every rule must run in linear time: it runs synchronously in the app, often on text an attacker can
 * shape (error messages that echo input). A pattern that opens with a repeated class (`[a-z]+`) must
 * only start where a run of that class starts (a lookbehind), never at every position inside it,
 * or one long word makes it quadratic (40k chars took 9 s).
 */

export type AllowRule = string | RegExp;

export interface ScrubOptions {
  /** Matches equal to (string) or matching (RegExp) an allow rule are kept as-is. */
  allow?: readonly AllowRule[];
  /** Extra patterns to redact. Use the `g` flag; one is added if missing. */
  patterns?: readonly RegExp[];
}

type Replacer = (match: string, groups: readonly (string | undefined)[]) => string | null;

interface Rule {
  re: RegExp;
  /** Returns the replacement, or null to keep the match (e.g. failed Luhn check). */
  replace: Replacer;
}

const KNOWN_KEYS = new RegExp(
  [
    String.raw`\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}`,
    String.raw`\bwhsec_[A-Za-z0-9+/=]{16,}`,
    String.raw`\bsk-ant-[A-Za-z0-9_-]{16,}`,
    String.raw`\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}`,
    String.raw`\bgh[pousr]_[A-Za-z0-9]{30,}`,
    String.raw`\bgithub_pat_[A-Za-z0-9_]{20,}`,
    String.raw`\bglpat-[A-Za-z0-9_-]{20,}`,
    String.raw`\bxox[abposr]-[A-Za-z0-9-]{10,}`,
    String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    String.raw`\bAIza[0-9A-Za-z_-]{35}`,
    String.raw`\bnpm_[A-Za-z0-9]{36}`,
    String.raw`\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}`,
    String.raw`\bhf_[A-Za-z0-9]{30,}`,
    String.raw`\bpl_(?:live|test)_[A-Za-z0-9]{8,}`,
  ].join("|"),
  "g",
);

/** Key names whose value is a secret: `password=…`, `"api_key": "…"`, `X-Auth-Token: …`. */
const SECRET_NAME =
  "[A-Za-z0-9_.-]*?(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|auth|authorization|cookie|session[_-]?id|sessionid|sid|signature|sig|credentials?|otp)";

const IIN = /^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|35|6(?:011|5|4[4-9]))/;

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const RULES: readonly Rule[] = [
  // scheme://user:pass@host and scheme://token@host (DB URLs, git remotes, webhook URLs).
  {
    re: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@?#]+@/gi,
    replace: (_m, g) => `${g[0] ?? ""}[redacted]@`,
  },
  { re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, replace: () => "[jwt]" },
  {
    re: /\b(Bearer|Basic|Token|Bot|Digest)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: (_m, g) => `${g[0] ?? ""} [redacted]`,
  },
  { re: KNOWN_KEYS, replace: () => "[key]" },
  {
    re: new RegExp(
      String.raw`(?<![A-Za-z0-9_.-])(${SECRET_NAME})\b(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"'&,;)}\]]+)`,
      "gi",
    ),
    replace: (_m, g) => {
      const value = g[2] ?? "";
      const q = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : "";
      return `${g[0] ?? ""}${g[1] ?? ""}${q}[redacted]${q}`;
    },
  },
  { re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replace: () => "[email]" },
  {
    re: /(?<![\w.])(?:\d[ -]?){12,18}\d(?![\w.])/g,
    replace: (m) => {
      const digits = m.replace(/[ -]/g, "");
      return digits.length >= 13 && digits.length <= 19 && IIN.test(digits) && luhnValid(digits) ? "[card]" : null;
    },
  },
  // Phones: an international "+" number, or a separated 3-3-4 number. Plain digit runs are left
  // alone so IDs, ports, timestamps and line numbers survive.
  {
    re: /(?<![\w+])(?:\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d){5,12}|\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4})(?![\w])/g,
    replace: () => "[phone]",
  },
];

function isAllowed(match: string, allow: readonly AllowRule[] | undefined): boolean {
  if (!allow || allow.length === 0) return false;
  for (const rule of allow) {
    if (typeof rule === "string") {
      if (match === rule || match.includes(rule)) return true;
    } else {
      rule.lastIndex = 0;
      if (rule.test(match)) return true;
    }
  }
  return false;
}

function withGlobal(re: RegExp): RegExp {
  return re.flags.includes("g") ? re : new RegExp(re.source, `${re.flags}g`);
}

function applyRule(input: string, rule: Rule, allow: readonly AllowRule[] | undefined): string {
  rule.re.lastIndex = 0;
  return input.replace(rule.re, (match: string, ...rest: unknown[]) => {
    if (isAllowed(match, allow)) return match;
    // String.replace passes groups, then offset (number), then the input string (and maybe groups object).
    const groups: (string | undefined)[] = [];
    for (const r of rest) {
      if (typeof r === "number") break;
      groups.push(typeof r === "string" ? r : undefined);
    }
    const out = rule.replace(match, groups);
    return out === null ? match : out;
  });
}

/** Redacts secrets and personal data from free text (messages, stacks, URLs, tag values). */
export function scrubString(input: string, options: ScrubOptions = {}): string {
  if (!input) return input;
  let out = input;
  for (const rule of RULES) out = applyRule(out, rule, options.allow);
  if (options.patterns) {
    for (const p of options.patterns) {
      out = applyRule(out, { re: withGlobal(p), replace: () => "[redacted]" }, options.allow);
    }
  }
  return out;
}

const SENSITIVE_KEY = /pass|secret|token|api[_-]?key|auth|cookie|session|signature|credential|private|ssn|card/i;

/** Tags: sensitive key names lose their value entirely; other values are scrubbed as text. */
export function scrubTags(
  tags: Record<string, string> | undefined,
  options: ScrubOptions = {},
): Record<string, string> | undefined {
  if (!tags) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tags)) {
    if (typeof v !== "string") continue;
    out[k] = SENSITIVE_KEY.test(k) && !isAllowed(v, options.allow) ? "[redacted]" : scrubString(v, options);
  }
  return out;
}
