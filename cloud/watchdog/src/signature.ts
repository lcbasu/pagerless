/**
 * Signature checks for the two inbound callers:
 * - the canary account's webhook channel: `X-Pagerless-Signature: t=<unix s>,v1=<hex sha256 hmac>`
 *   over `${t}.${rawBody}` (Stripe-style, timestamp bounds replay);
 * - Twilio's "press 1" callback: `X-Twilio-Signature`, base64 HMAC-SHA1 over URL + sorted params.
 */

export const ACK_SIGNATURE_HEADER = "x-pagerless-signature";
export const ACK_TOLERANCE_S = 300;

const enc = new TextEncoder();

async function hmac(alg: "SHA-256" | "SHA-1", secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: alg }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const toBase64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/** Constant-time compare on equal-length strings. */
function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function signAck(secret: string, body: string, nowMs: number): Promise<string> {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${toHex(await hmac("SHA-256", secret, `${t}.${body}`))}`;
}

export type AckSignatureResult = { ok: true } | { ok: false; reason: "missing" | "malformed" | "stale" | "mismatch" };

export async function verifyAck(
  secret: string,
  header: string | null,
  body: string,
  nowMs: number,
): Promise<AckSignatureResult> {
  if (!header) return { ok: false, reason: "missing" };
  const parts = new Map<string, string[]>();
  for (const kv of header.split(",")) {
    const i = kv.indexOf("=");
    if (i <= 0) continue;
    const k = kv.slice(0, i).trim();
    parts.set(k, [...(parts.get(k) ?? []), kv.slice(i + 1).trim()]);
  }
  const t = Number(parts.get("t")?.[0]);
  const sigs = parts.get("v1") ?? [];
  if (!Number.isInteger(t) || sigs.length === 0) return { ok: false, reason: "malformed" };
  if (Math.abs(nowMs / 1000 - t) > ACK_TOLERANCE_S) return { ok: false, reason: "stale" };
  const expected = toHex(await hmac("SHA-256", secret, `${t}.${body}`));
  // Several v1 values are allowed so the secret can be rotated without dropping acks.
  return sigs.some((s) => safeEqual(s, expected)) ? { ok: true } : { ok: false, reason: "mismatch" };
}

/** Twilio request validation: https://www.twilio.com/docs/usage/security#validating-requests */
export async function twilioSignature(authToken: string, url: string, params: URLSearchParams): Promise<string> {
  const keys = [...new Set(params.keys())].sort();
  let data = url;
  for (const k of keys) for (const v of params.getAll(k)) data += k + v;
  return toBase64(await hmac("SHA-1", authToken, data));
}

export async function verifyTwilio(
  authToken: string,
  header: string | null,
  url: string,
  params: URLSearchParams,
): Promise<boolean> {
  if (!header) return false;
  return safeEqual(header, await twilioSignature(authToken, url, params));
}
