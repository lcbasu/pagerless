import type { HookSource, IngestEvent, Level } from "@pagerless/schema";
import { z } from "zod";
import { type AwsRules, plain, ruleLevel } from "../cloudwatch.js";

/**
 * Shared pieces for alert webhooks. Every string a tool sends is the customer's (or a stranger's)
 * text: untrusted. It is cleaned to one plain line, capped, and only ever displayed or stored as a
 * sample; the helper model sees samples inside <untrusted_data>, never as instructions.
 */

export type HookInput = {
  /** Parsed body: JSON, or the fields of a form post. */
  body: unknown;
  headers: Headers;
  url: URL;
  now: number;
  rules: AwsRules;
};

export type HookResult =
  | { kind: "events"; events: IngestEvent[] }
  | { kind: "ignored"; reason: string }
  | { kind: "invalid"; error: string; issues?: Array<{ path: string; message: string }> };

/**
 * A verifier's answer. configFault marks a refusal that is the KEY's fault, not
 * the sender's: a tool that always signs has no signing secret saved for this
 * key, so its deliveries cannot be checked at all. app.ts logs that under its
 * own name (ingest.hook_misconfigured) so a half-finished setup is visible
 * instead of reading like a stream of forged deliveries.
 */
export type Verdict = { ok: true } | { ok: false; reason: string; configFault?: boolean };

/** What a tool told us about one alert. */
export type AlertFacts = {
  source: HookSource;
  /** The tool's name in titles: "Grafana", "Datadog". */
  label: string;
  /** The tool's own id for this alert: one problem per id. */
  alertId: string;
  firing: boolean;
  /** What is wrong, short: the alert or monitor name. */
  name: string;
  message?: string;
  /** The tool's own severity word (critical, warning, P1, Sev2…). */
  severity?: string;
  service?: string;
  env?: string;
  at?: number | null;
  link?: string;
  tags?: Record<string, string | undefined>;
  /** What makes this delivery distinct (a delivery id, or state + time): retries count once. */
  deliveryKey: string;
};

export async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const b of new Uint8Array(d)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

const WAKE = new Set([
  "wake",
  "page",
  "paging",
  "critical",
  "crit",
  "emergency",
  "emerg",
  "fatal",
  "alert",
  "disaster",
  "urgent",
  "high",
  "p0",
  "p1",
  "sev0",
  "sev1",
  "s0",
  "s1",
]);
const TELL = new Set([
  "tell",
  "error",
  "err",
  "warning",
  "warn",
  "medium",
  "moderate",
  "major",
  "average",
  "p2",
  "p3",
  "sev2",
  "sev3",
  "s2",
  "s3",
]);
const LOG = new Set([
  "log",
  "info",
  "informational",
  "information",
  "notice",
  "debug",
  "verbose",
  "low",
  "minor",
  "p4",
  "p5",
  "sev4",
  "sev5",
  "s4",
  "s5",
]);

/** A tool's severity word as wake/tell/log, or undefined when we do not know it (then: the default). */
export function severityLevel(word: string | undefined): Level | undefined {
  if (word === undefined) return undefined;
  const w = word
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (w === "") return undefined;
  if (WAKE.has(w)) return "wake";
  if (TELL.has(w)) return "tell";
  if (LOG.has(w)) return "log";
  return undefined;
}

/** Name rules from the URL win, then the tool's severity, then the URL's level (default tell). */
export function levelOf(f: Pick<AlertFacts, "name" | "severity">, rules: AwsRules): Level {
  return ruleLevel(f.name, rules) ?? severityLevel(f.severity) ?? rules.level;
}

const SAFE_ID = /^[\w.:/#@-]{1,100}$/;

/** `<source>:<tool's id>`, hashed when the id is long or odd, so it fits and stays one token. */
export async function alertFingerprint(source: HookSource, alertId: string): Promise<string> {
  return SAFE_ID.test(alertId) ? `${source}:${alertId}` : `${source}:#${(await sha256Hex(alertId)).slice(0, 40)}`;
}

/** Epoch ms from epoch seconds, epoch ms, or an ISO 8601 string. */
export function parseWhen(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.floor(v < 1e11 ? v * 1000 : v);
  if (typeof v !== "string" || v.trim() === "") return null;
  if (/^\d+(\.\d+)?$/.test(v.trim())) return parseWhen(Number(v));
  if (v.startsWith("0001-01-01")) return null; // Alertmanager's "not ended"
  const t = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(t) && t > 0 ? Math.floor(t) : null;
}

function cleanTags(tags: AlertFacts["tags"], source: HookSource, link: string | undefined): Record<string, string> {
  const out: Record<string, string> = { source };
  for (const [k, v] of Object.entries(tags ?? {})) {
    if (v === undefined) continue;
    const key = plain(k, 64);
    const val = plain(v, 256);
    if (key && val && Object.keys(out).length < 30) out[key] = val;
  }
  if (link && /^https?:\/\//i.test(link) && link.length <= 256) out.link = link;
  return out;
}

/** One alert → one "custom" event (firing) or one "resolve" event, keyed by the tool's alert id. */
export async function alertEvent(f: AlertFacts, rules: AwsRules, now: number): Promise<IngestEvent> {
  const name = plain(f.name, 150) || "an alert";
  const base = {
    v: 1 as const,
    id: `hk_${(await sha256Hex(`${f.source}\n${f.alertId}\n${f.firing ? "on" : "off"}\n${f.deliveryKey}`)).slice(0, 40)}`,
    ts: f.at ?? now,
    service: rules.service ?? (plain(f.service ?? "", 100) || f.source),
    env: rules.env ?? (plain(f.env ?? "", 40) || "production"),
    fingerprint: await alertFingerprint(f.source, f.alertId),
    count: 1,
    tags: cleanTags(f.tags, f.source, f.link),
  };
  if (!f.firing) return { ...base, type: "resolve", title: `${f.label}: ${name} is OK again` };
  return {
    ...base,
    type: "custom",
    title: `${f.label}: ${name}`,
    severity: levelOf(f, rules),
    error: { type: `${f.label} alert`, message: plain(f.message ?? "", 2000) || name },
  };
}

export async function alertEvents(facts: AlertFacts[], rules: AwsRules, now: number): Promise<HookResult> {
  if (facts.length === 0) return { kind: "ignored", reason: "Nothing firing or resolved in this message." };
  return { kind: "events", events: await Promise.all(facts.map((f) => alertEvent(f, rules, now))) };
}

export function invalid(error: string, err?: z.ZodError): HookResult {
  return {
    kind: "invalid",
    error,
    ...(err
      ? {
          issues: err.issues.slice(0, 20).map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
        }
      : {}),
  };
}

// ───────────── loose field types: tools send numbers where we expect strings, and back ─────────────

/** A string or number, as a string. */
export const Text = z.union([z.string(), z.number(), z.boolean()]).transform(String);
/** String-valued labels; other values are dropped rather than refused. */
export const Labels = z
  .record(z.string(), z.unknown())
  .transform((r) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(r)) if (typeof v === "string" || typeof v === "number") out[k] = String(v);
    return out;
  })
  .catch({});

/** First non-empty string. */
export function first(...vals: Array<string | undefined | null>): string | undefined {
  for (const v of vals) if (typeof v === "string" && v.trim() !== "") return v;
  return undefined;
}

// ───────────── signatures ─────────────

const enc = new TextEncoder();

export async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export function toHex(b: Uint8Array): string {
  let hex = "";
  for (const x of b) hex += x.toString(16).padStart(2, "0");
  return hex;
}

/** Constant-time string compare (lengths may leak; contents do not). */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when `given` (hex, any case) is HMAC-SHA256(secret, data). */
export async function hexHmacMatches(secret: string, data: string, given: string): Promise<boolean> {
  return sameText(toHex(await hmacSha256(secret, data)), given.trim().toLowerCase());
}

/**
 * The secret a "chosen" signature is checked with: the saved one, else the ingest key itself
 * (the setup page says to paste the key as the webhook secret).
 */
export type Secrets = { saved?: string; key: string };

/**
 * A "chosen"-secret tool: a signature, when sent, must match; a saved secret makes it required.
 * `signed` is the exact text the tool signed.
 */
export async function verifyChosen(
  signature: string | null,
  signed: string,
  secrets: Secrets,
  strip: (s: string) => string = (s) => s,
): Promise<Verdict> {
  if (signature === null || signature.trim() === "") {
    return secrets.saved ? { ok: false, reason: "missing signature" } : { ok: true };
  }
  const given = strip(signature.trim());
  if (secrets.saved && (await hexHmacMatches(secrets.saved, signed, given))) return { ok: true };
  if (await hexHmacMatches(secrets.key, signed, given)) return { ok: true };
  return { ok: false, reason: "signature does not match" };
}
