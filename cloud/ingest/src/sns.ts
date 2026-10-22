import { z } from "zod";
import { Lru } from "./lru.js";

/**
 * AWS SNS HTTPS delivery: the envelope, its signature, and the subscription handshake.
 * https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 */

const SignatureVersion = z.enum(["1", "2"]);

const Signed = {
  MessageId: z.string().min(1).max(100),
  TopicArn: z.string().min(1).max(300),
  Message: z.string(),
  Timestamp: z.string().min(1).max(40),
  SignatureVersion,
  Signature: z.string().min(1).max(2048),
  SigningCertURL: z.string().min(1).max(500),
};

export const SnsNotification = z.object({
  Type: z.literal("Notification"),
  ...Signed,
  Subject: z.string().max(200).nullable().optional(),
  UnsubscribeURL: z.string().max(1000).optional(),
});
export type SnsNotification = z.infer<typeof SnsNotification>;

const Handshake = {
  ...Signed,
  Token: z.string().min(1).max(1000),
  SubscribeURL: z.string().min(1).max(2000),
};
export const SnsSubscribe = z.object({ Type: z.literal("SubscriptionConfirmation"), ...Handshake });
export const SnsUnsubscribe = z.object({ Type: z.literal("UnsubscribeConfirmation"), ...Handshake });

export const SnsEnvelope = z.discriminatedUnion("Type", [SnsNotification, SnsSubscribe, SnsUnsubscribe]);
export type SnsEnvelope = z.infer<typeof SnsEnvelope>;

/** sns.<region>.amazonaws.com (or .amazonaws.com.cn), nothing else. */
const SNS_HOST = /^sns\.[a-z0-9-]{1,30}\.amazonaws\.com(\.cn)?$/;

function awsUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return null;
  return SNS_HOST.test(u.hostname) ? u : null;
}

/** The signing certificate must come from https://sns.<region>.amazonaws.com/….pem. */
export function isAwsCertUrl(raw: string): boolean {
  const u = awsUrl(raw);
  if (u === null) return false;
  return u.pathname.endsWith(".pem") && u.search === "";
}

/** SubscribeURL is only ever fetched when it points at SNS itself. */
export function isAwsSubscribeUrl(raw: string): boolean {
  return awsUrl(raw) !== null;
}

/** The exact text SNS signs: selected fields as "Name\nValue\n", in byte order of name. */
export function stringToSign(m: SnsEnvelope): string {
  const fields: Array<[string, string | null | undefined]> =
    m.Type === "Notification"
      ? [
          ["Message", m.Message],
          ["MessageId", m.MessageId],
          ["Subject", m.Subject],
          ["Timestamp", m.Timestamp],
          ["TopicArn", m.TopicArn],
          ["Type", m.Type],
        ]
      : [
          ["Message", m.Message],
          ["MessageId", m.MessageId],
          ["SubscribeURL", m.SubscribeURL],
          ["Timestamp", m.Timestamp],
          ["Token", m.Token],
          ["TopicArn", m.TopicArn],
          ["Type", m.Type],
        ];
  let out = "";
  for (const [k, v] of fields) if (v !== undefined && v !== null) out += `${k}\n${v}\n`;
  return out;
}

// ───────────── X.509: just enough DER to pull out SubjectPublicKeyInfo ─────────────

export class CertError extends Error {
  constructor(detail: string) {
    super(`signing certificate: ${detail}`);
    this.name = "CertError";
  }
}

type Tlv = { tag: number; start: number; end: number; next: number };

function tlv(b: Uint8Array, at: number, limit: number): Tlv {
  if (at + 2 > limit) throw new CertError("truncated");
  const tag = b[at] ?? 0;
  let len = b[at + 1] ?? 0;
  let start = at + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || start + n > limit) throw new CertError("bad length");
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + (b[start + i] ?? 0);
    start += n;
  }
  const end = start + len;
  if (end > limit) throw new CertError("truncated");
  return { tag, start, end, next: end };
}

/** DER SubjectPublicKeyInfo (with its own header) from a DER certificate. */
export function spkiFromCert(der: Uint8Array): Uint8Array {
  const cert = tlv(der, 0, der.length);
  if (cert.tag !== 0x30) throw new CertError("not a certificate");
  const tbs = tlv(der, cert.start, cert.end);
  if (tbs.tag !== 0x30) throw new CertError("not a certificate");
  let at = tbs.start;
  let field = tlv(der, at, tbs.end);
  if (field.tag === 0xa0) field = tlv(der, field.next, tbs.end); // explicit [0] version
  // serialNumber, signature, issuer, validity, subject, then subjectPublicKeyInfo.
  for (let i = 0; i < 5; i++) {
    at = field.next;
    field = tlv(der, at, tbs.end);
  }
  if (field.tag !== 0x30) throw new CertError("no public key");
  const headerStart = at;
  return der.slice(headerStart, field.end);
}

export function pemToDer(pem: string): Uint8Array {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem);
  if (!m?.[1]) throw new CertError("not PEM");
  return base64ToBytes(m[1].replace(/\s+/g, ""));
}

export function base64ToBytes(b64: string): Uint8Array {
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new CertError("bad base64");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ───────────── verification ─────────────

export type VerifyResult = { ok: true } | { ok: false; reason: "cert_url" | "cert_fetch" | "cert" | "signature" };

export type SnsVerifier = (m: SnsEnvelope) => Promise<VerifyResult>;

/**
 * Verifies an SNS message signature (v1 RSA-SHA1, v2 RSA-SHA256) against the certificate at
 * SigningCertURL. The URL is checked before anything is fetched; certificates are cached per isolate.
 */
export function createSnsVerifier(opts: { fetch: typeof fetch; now: () => number; ttlMs?: number }): SnsVerifier {
  const certs = new Lru<Uint8Array>({ max: 50, ttlMs: opts.ttlMs ?? 24 * 3600_000, now: opts.now });

  async function spkiFor(url: string): Promise<Uint8Array | "cert_fetch" | "cert"> {
    const hit = certs.get(url);
    if (hit) return hit;
    let pem: string;
    try {
      // "manual", never "error": Workers' fetch throws on "error", which failed every SNS message in
      // production. A redirect is a 3xx here, so `ok` is false and it isn't followed.
      const res = await opts.fetch(url, { redirect: "manual" });
      if (!res.ok) return "cert_fetch";
      pem = await res.text();
    } catch {
      return "cert_fetch";
    }
    try {
      const spki = spkiFromCert(pemToDer(pem));
      certs.set(url, spki);
      return spki;
    } catch {
      return "cert";
    }
  }

  return async (m) => {
    if (!isAwsCertUrl(m.SigningCertURL)) return { ok: false, reason: "cert_url" };
    const spki = await spkiFor(m.SigningCertURL);
    if (typeof spki === "string") return { ok: false, reason: spki };
    const alg = { name: "RSASSA-PKCS1-v1_5", hash: m.SignatureVersion === "1" ? "SHA-1" : "SHA-256" };
    let key: CryptoKey;
    try {
      key = await crypto.subtle.importKey("spki", spki, alg, false, ["verify"]);
    } catch {
      return { ok: false, reason: "cert" };
    }
    let sig: Uint8Array;
    try {
      sig = base64ToBytes(m.Signature);
    } catch {
      return { ok: false, reason: "signature" };
    }
    const good = await crypto.subtle.verify(alg, key, sig, new TextEncoder().encode(stringToSign(m)));
    return good ? { ok: true } : { ok: false, reason: "signature" };
  };
}
