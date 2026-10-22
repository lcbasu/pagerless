import { env, runInDurableObject } from "cloudflare:test";
import type { Decider, Helper, IngestEvent, Person, QueueMessage } from "@pagerless/schema";
import type { AccountDO, WorkflowStarter } from "../src/account.js";
import { rulesDecider } from "../src/decider.js";
import { base64url, sha256 } from "../src/hash.js";

// In the future, so alarms set from the fake clock never fire on their own; tests run them explicitly.
export const T0 = Date.UTC(2030, 9, 22, 3, 8, 0);

let counter = 0;
export const uid = (p: string) => `${p}_${Date.now().toString(36)}${(counter++).toString(36)}`;

export function stub(accountId: string) {
  return env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId));
}

export type Started = Array<{ binding: string; id: string; params: Record<string, string | number> }>;

/**
 * Runs `fn` inside the account's DO with a fixed clock and a recording workflow starter.
 * Returns what `fn` returns. The clock can be moved with `clock.t = …`.
 */
export async function inDO<R>(
  accountId: string,
  fn: (o: AccountDO, ctx: { clock: { t: number }; started: Started; state: DurableObjectState }) => Promise<R> | R,
  opts: {
    start?: WorkflowStarter;
    clock?: { t: number };
    started?: Started;
    decider?: Decider | null;
    helper?: Helper | null;
  } = {},
): Promise<R> {
  const clock = opts.clock ?? { t: T0 };
  const started = opts.started ?? [];
  return runInDurableObject(stub(accountId), async (o: AccountDO, state) => {
    o.now = () => clock.t;
    // Deterministic AI by default: rules only, no helper. `null` means "build from @pagerless/decide".
    o.decider = opts.decider === undefined ? rulesDecider : opts.decider;
    o.helper = opts.helper === undefined ? null : opts.helper;
    o.startWorkflow =
      opts.start ??
      (async (binding, id, params) => {
        started.push({ binding, id, params });
      });
    return fn(o, { clock, started, state });
  });
}

export function event(over: Partial<IngestEvent> = {}): IngestEvent {
  return {
    v: 1,
    id: uid("evt").padEnd(12, "x"),
    type: "error",
    ts: T0,
    service: "shop",
    env: "production",
    count: 1,
    route: "/api/products",
    error: { type: "TypeError", message: "Cannot read properties of undefined (reading 'price')" },
    ...over,
  };
}

export function msg(accountId: string, e: IngestEvent, receivedAt = T0, projectId = "prj_shop"): QueueMessage {
  return { accountId, projectId, receivedAt, event: e };
}

export const maya: Person = {
  id: "per_maya",
  name: "Maya",
  email: "maya@example.com",
  role: "owner",
  order: 0,
  phoneE164: "+14155550100",
};

// ───────────── WebAuthn test authenticator (P-256, ES256) ─────────────

export const RP_ID = "pagerless.test";
export const ORIGIN = "https://app.pagerless.test";

function cat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function derInt(b: Uint8Array): Uint8Array {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  let v = b.slice(i);
  if ((v[0] as number) & 0x80) v = cat(new Uint8Array([0]), v);
  return cat(new Uint8Array([0x02, v.length]), v);
}

function rawSigToDer(raw: Uint8Array): Uint8Array {
  const body = cat(derInt(raw.slice(0, 32)), derInt(raw.slice(32)));
  return cat(new Uint8Array([0x30, body.length]), body);
}

export type Authenticator = {
  credentialId: string;
  /** COSE public key, base64url. */
  publicKey: string;
  counter: number;
  assert(
    challenge: string,
    opts?: { origin?: string; rpId?: string; flags?: number },
  ): Promise<{
    method: "passkey";
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
  }>;
};

export async function makeAuthenticator(): Promise<Authenticator> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const x = raw.slice(1, 33);
  const y = raw.slice(33, 65);
  const cose = cat(
    new Uint8Array([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    new Uint8Array([0x22, 0x58, 0x20]),
    y,
  );
  const credentialId = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const auth: Authenticator = {
    credentialId,
    publicKey: base64url(cose),
    counter: 0,
    async assert(challenge, opts = {}) {
      auth.counter++;
      const enc = new TextEncoder();
      const clientData = enc.encode(
        JSON.stringify({ type: "webauthn.get", challenge, origin: opts.origin ?? ORIGIN, crossOrigin: false }),
      );
      const counterBytes = new Uint8Array(4);
      new DataView(counterBytes.buffer).setUint32(0, auth.counter);
      const authData = cat(sha256(enc.encode(opts.rpId ?? RP_ID)), new Uint8Array([opts.flags ?? 0x05]), counterBytes);
      const signed = cat(authData, sha256(clientData));
      const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed));
      return {
        method: "passkey",
        credentialId,
        clientDataJSON: base64url(clientData),
        authenticatorData: base64url(authData),
        signature: base64url(rawSigToDer(sig)),
      };
    },
  };
  return auth;
}
