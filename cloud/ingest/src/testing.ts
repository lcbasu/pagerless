import { hashIngestKey, type IngestEvent, type IngestKeyRecord, type QueueMessage } from "@pagerless/schema";
import { SnsEnvelope, stringToSign } from "./sns.js";

/** Test helpers. Not imported by the worker entry. */

export class FakeQueue {
  readonly batches: QueueMessage[][] = [];
  /** Return true to make the n-th sendBatch call (0-based) reject. */
  failOn: (call: number) => boolean = () => false;
  #calls = 0;

  get messages(): QueueMessage[] {
    return this.batches.flat();
  }

  async send(body: QueueMessage): Promise<void> {
    await this.sendBatch([{ body }]);
  }

  async sendBatch(msgs: Iterable<{ body: QueueMessage }>): Promise<void> {
    const call = this.#calls++;
    if (this.failOn(call)) throw new Error(`queue down (call ${call})`);
    this.batches.push([...msgs].map((m) => m.body));
  }

  asQueue(): Queue<QueueMessage> {
    // Structural fake of the producer API used by ingest (send, sendBatch).
    return this as unknown as Queue<QueueMessage>;
  }
}

export async function putKey(kv: KVNamespace, rawKey: string, record: IngestKeyRecord): Promise<void> {
  await kv.put(await hashIngestKey(rawKey), JSON.stringify(record));
}

let seq = 0;
export function event(over: Partial<IngestEvent> = {}): IngestEvent {
  seq++;
  return {
    v: 1,
    id: `evt_test_${String(seq).padStart(6, "0")}`,
    type: "error",
    ts: 1_760_000_000_000,
    service: "shop",
    env: "production",
    count: 1,
    error: { type: "TypeError", message: "card is undefined" },
    ...over,
  };
}

// ───────────── SNS: a test signer standing in for AWS ─────────────

function derLen(n: number): number[] {
  if (n < 0x80) return [n];
  const out: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) out.unshift(v % 256);
  return [0x80 | out.length, ...out];
}

function der(tag: number, ...parts: Uint8Array[]): Uint8Array {
  const body = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array([tag, ...derLen(body), ...new Uint8Array(body)]);
  let at = out.length - body;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const SHA256_RSA = new Uint8Array([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]);

/** A minimal v3-shaped X.509 certificate around `spki`. Only the layout matters; it is never chain-checked. */
export function fakeCert(spki: Uint8Array): string {
  const empty = der(0x30);
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, new Uint8Array([2]))),
    der(0x02, new Uint8Array([1])),
    der(0x30, SHA256_RSA),
    empty,
    empty,
    empty,
    spki,
  );
  const cert = der(0x30, tbs, der(0x30, SHA256_RSA), der(0x03, new Uint8Array([0])));
  let bin = "";
  for (const b of cert) bin += String.fromCharCode(b);
  return `-----BEGIN CERTIFICATE-----\n${btoa(bin)}\n-----END CERTIFICATE-----\n`;
}

export const CERT_URL = "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem";
export const TOPIC_ARN = "arn:aws:sns:us-east-1:123456789012:proofsource-alarms";

/**
 * Workers' fetch accepts only redirect "follow" or "manual" and throws on "error". Fakes call this so a
 * test fails the way production did (every SNS certificate fetch threw, so nothing was ever confirmed).
 */
export function workerdRedirect(init?: RequestInit): void {
  const r = init?.redirect;
  if (r !== undefined && r !== "follow" && r !== "manual")
    throw new TypeError(`Invalid redirect value, must be one of "follow" or "manual" (got "${r}")`);
}

/** Signs SNS envelopes the way AWS does, and serves its certificate through a fake fetch. */
export class SnsSigner {
  readonly fetched: string[] = [];
  /** Extra responses by URL (e.g. SubscribeURL). */
  readonly routes = new Map<string, () => Response>();
  #seq = 0;

  private constructor(
    private readonly keys: { "1": CryptoKey; "2": CryptoKey },
    readonly certPem: string,
  ) {}

  static async create(): Promise<SnsSigner> {
    const pair = (await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const pkcs8 = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
    const spki = new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
    const sha1 = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-1" }, false, [
      "sign",
    ]);
    return new SnsSigner({ "1": sha1, "2": pair.privateKey }, fakeCert(spki));
  }

  readonly fetch: typeof fetch = async (input, init) => {
    workerdRedirect(init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    this.fetched.push(url);
    const route = this.routes.get(url);
    if (route) return route();
    if (url === CERT_URL) return new Response(this.certPem);
    return new Response("not found", { status: 404 });
  };

  async sign<T extends Record<string, unknown>>(
    msg: T,
    version: "1" | "2" = "2",
  ): Promise<T & { Signature: string; SignatureVersion: string; SigningCertURL: string }> {
    const withCert = { SigningCertURL: CERT_URL, ...msg, SignatureVersion: version };
    const text = stringToSign(SnsEnvelope.parse({ ...withCert, Signature: "x" }));
    const sig = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", this.keys[version], new TextEncoder().encode(text)),
    );
    let bin = "";
    for (const b of sig) bin += String.fromCharCode(b);
    return { ...withCert, Signature: btoa(bin) };
  }

  notification(message: unknown, over: Record<string, unknown> = {}) {
    this.#seq++;
    return {
      Type: "Notification",
      MessageId: `0b9e1c6a-0000-4000-8000-${String(this.#seq).padStart(12, "0")}`,
      TopicArn: TOPIC_ARN,
      Subject: 'ALARM: "api-5xx" in US East (N. Virginia)',
      Message: typeof message === "string" ? message : JSON.stringify(message),
      Timestamp: "2026-10-22T08:15:03.000Z",
      UnsubscribeURL: "https://sns.us-east-1.amazonaws.com/?Action=Unsubscribe",
      ...over,
    };
  }
}

/** A CloudWatch alarm notification body as SNS delivers it. */
export function cloudWatchAlarm(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    AlarmName: "api-5xx",
    AlarmDescription: "API 5xx above 1%",
    AWSAccountId: "123456789012",
    NewStateValue: "ALARM",
    NewStateReason: "Threshold Crossed: 1 datapoint [12.0 (22/10/26 08:14:00)] was greater than the threshold (5.0).",
    StateChangeTime: "2026-10-22T08:15:02.123+0000",
    Region: "US East (N. Virginia)",
    AlarmArn: "arn:aws:cloudwatch:us-east-1:123456789012:alarm:api-5xx",
    OldStateValue: "OK",
    Trigger: {
      MetricName: "HTTPCode_Target_5XX_Count",
      Namespace: "AWS/ApplicationELB",
      Dimensions: [{ value: "app/proofsource-api/abc123", name: "LoadBalancer" }],
    },
    ...over,
  };
}
