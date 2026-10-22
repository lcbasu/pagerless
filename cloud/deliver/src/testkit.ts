/** Test fixtures and fakes shared by the *.test.ts files. Not imported by the Worker. */
import type { Channel, DeliveryRequest, Person } from "@pagerless/schema";
import type { AdapterContext, HttpRequest, Logger } from "./adapter.js";
import type { DeliverEnv } from "./env.js";
import { PlatformSecretResolver, ScopedSecrets, type SecretRef, type SecretResolver } from "./secrets.js";
import { TokenCache } from "./tokens.js";

export const NOW = Date.UTC(2026, 9, 22, 3, 8, 0);

export const maya: Person = {
  id: "per_maya",
  name: "Maya",
  email: "maya@example.com",
  role: "owner",
  order: 0,
  phoneE164: "+14155550100",
};

export function channel(kind: Channel["kind"], config: Record<string, string>): Channel {
  return {
    id: `chn_${kind}`,
    kind,
    personId: maya.id,
    config,
    levels: ["wake", "tell"],
    lastTestAt: null,
    lastTestOk: null,
  };
}

export function request(ch: Channel, over: Partial<DeliveryRequest> = {}): DeliveryRequest {
  return {
    accountId: "acc_1",
    problemId: "prb_1",
    level: "wake",
    person: maya,
    channel: ch,
    title: "Payments are failing",
    body: "4 in 10 people who try to pay see an error. It started after the 3:08 update.",
    buttons: ["approve", "take_over"],
    actionId: "act_1",
    deepLink: "https://app.pagerless.dev/p/prb_1",
    ...over,
  };
}

/** Secret values used in tests; every test asserts none of them leak. */
export const SECRET_VALUES: Record<string, string> = {
  "twilio_auth_token:con_x": "tw-auth-token-SUPERSECRET-123",
  "slack_webhook:con_s": "https://hooks.slack.com/services/T000/B000/XXXXSECRETXXXX",
  "slack_bot:con_s": "xoxb-SECRET-bot-token",
  "telegram_bot:con_t": "123456:SECRET-telegram-token",
  "webhook_secret:chn_w": "whsec_SUPERSECRET",
};

export class MapResolver implements SecretResolver {
  readonly calls: SecretRef[] = [];
  constructor(private readonly values: Record<string, string> = SECRET_VALUES) {}
  async resolve(ref: SecretRef): Promise<string> {
    this.calls.push(ref);
    const v = this.values[`${ref.name}:${ref.scope}`];
    if (!v) throw new Error(`missing ${ref.name}`);
    return v;
  }
}

export type Recorded = HttpRequest;
export type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

/** A fetch that records requests and replies from a script (last reply repeats). */
export function fakeFetch(replies: Reply[] = [{ status: 200, body: {} }]) {
  const calls: Recorded[] = [];
  let i = 0;
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    calls.push({
      method: (init?.method ?? "GET") as "GET" | "POST",
      url: String(input),
      headers,
      body: typeof init?.body === "string" ? init.body : "",
    });
    const r = replies[Math.min(i++, replies.length - 1)] ?? { status: 200 };
    if (r instanceof Error) throw r;
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {});
    const status = r.status ?? 200;
    return new Response(status === 204 || status === 304 ? null : body, { status, headers: r.headers });
  }) as typeof fetch;
  return { fn, calls };
}

export function ctxFor(env: DeliverEnv, f: typeof fetch, resolver: SecretResolver = new MapResolver()): AdapterContext {
  const platform = new PlatformSecretResolver(env as unknown as Record<string, unknown>);
  return {
    env,
    fetch: f,
    now: () => NOW,
    randomId: () => "01TESTID",
    secrets: new ScopedSecrets(resolver, platform),
    tokens: new TokenCache(),
    timeoutMs: 5000,
  };
}

export function recordingLogger(): { log: Logger; lines: string[] } {
  const lines: string[] = [];
  return { log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })), lines };
}

function toPem(der: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

export async function ecKeyPair(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  return {
    pem: toPem((await crypto.subtle.exportKey("pkcs8", kp.privateKey)) as ArrayBuffer),
    publicKey: kp.publicKey,
  };
}

export async function rsaKeyPair(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const kp = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  return {
    pem: toPem((await crypto.subtle.exportKey("pkcs8", kp.privateKey)) as ArrayBuffer),
    publicKey: kp.publicKey,
  };
}
