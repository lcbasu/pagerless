import { z } from "zod";
import {
  alertEvents,
  first,
  type HookInput,
  type HookResult,
  invalid,
  Labels,
  parseWhen,
  Text,
  type Verdict,
} from "./common.js";

/**
 * Google Cloud Monitoring: the webhook notification channel posts {"version": "1.2", "incident": …};
 * the Pub/Sub channel, through a push subscription, wraps the same JSON (base64) in {"message": …}.
 * Push subscriptions with authentication send a Google-signed OIDC token, which is checked.
 */

const Incident = z.object({
  incident_id: Text,
  state: z.string().max(20),
  policy_name: z.string().max(500).optional(),
  condition_name: z.string().max(500).optional(),
  summary: z.string().max(10_000).optional(),
  url: z.string().max(4000).optional(),
  started_at: Text.optional(),
  ended_at: Text.nullable().optional(),
  severity: z.string().max(40).optional(),
  resource_name: z.string().max(1000).optional(),
  resource: z.object({ type: z.string().max(200).optional(), labels: Labels.optional() }).optional(),
  scoping_project_id: z.string().max(200).optional(),
  policy_user_labels: Labels.nullable().optional(),
  metric: z
    .object({ displayName: z.string().max(500).optional() })
    .passthrough()
    .optional(),
});
const Notification = z.object({ incident: Incident });

const PubSubPush = z.object({
  message: z.object({
    data: z.string().max(1_400_000).optional(),
    messageId: Text.optional(),
    message_id: Text.optional(),
  }),
  subscription: z.string().max(500).optional(),
});

function decodeBase64Json(data: string): unknown {
  try {
    const bin = atob(data);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return undefined;
  }
}

export async function mapGcp(input: HookInput): Promise<HookResult> {
  let body = input.body;
  let delivery: string | undefined;
  const push = PubSubPush.safeParse(body);
  if (push.success) {
    if (!push.data.message.data) return { kind: "ignored", reason: "Empty Pub/Sub message." };
    body = decodeBase64Json(push.data.message.data);
    delivery = push.data.message.messageId ?? push.data.message.message_id;
  }
  const parsed = Notification.safeParse(body);
  if (!parsed.success) return invalid("Not a Cloud Monitoring incident.", parsed.error);
  const i = parsed.data.incident;
  const state = i.state.toLowerCase();
  if (state !== "open" && state !== "closed")
    return { kind: "ignored", reason: `Incident state ${state} needs nothing.` };
  const firing = state === "open";
  const labels = i.resource?.labels ?? {};
  const user = i.policy_user_labels ?? {};
  return alertEvents(
    [
      {
        source: "gcp",
        label: "Google Cloud",
        alertId: i.incident_id,
        firing,
        name: first(i.policy_name, i.condition_name) ?? "incident",
        message: i.summary,
        severity: i.severity,
        service: first(
          user.service,
          labels.service_name,
          labels.module_id,
          labels.container_name,
          labels.function_name,
        ),
        env: first(user.env, user.environment),
        at: firing ? parseWhen(i.started_at) : parseWhen(i.ended_at ?? undefined),
        link: i.url,
        tags: {
          gcp_project: i.scoping_project_id ?? labels.project_id,
          resource: i.resource?.type,
          condition: i.condition_name,
        },
        deliveryKey: delivery ?? `${state}\n${i.started_at ?? ""}\n${i.ended_at ?? ""}`,
      },
    ],
    input.rules,
    input.now,
  );
}

// ───────────── Pub/Sub push OIDC token ─────────────

const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const CERTS_TTL_MS = 60 * 60 * 1000;
const SKEW_S = 300;

const Jwk = z.object({ kid: z.string(), kty: z.literal("RSA"), n: z.string(), e: z.string() }).passthrough();
const Jwks = z.object({ keys: z.array(Jwk).max(20) });
const JwtHeader = z.object({ alg: z.literal("RS256"), kid: z.string() });
const JwtClaims = z.object({
  iss: z.string(),
  aud: z.string(),
  exp: z.number(),
  iat: z.number().optional(),
  email: z.string().optional(),
});

function b64urlBytes(s: string): Uint8Array {
  const b64 = s
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(s.length / 4) * 4, "=");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function b64urlJson(s: string): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
  } catch {
    return undefined;
  }
}

/** A bearer value shaped like a JWT (three dot-separated parts): not an ingest key. */
export function looksLikeJwt(token: string): boolean {
  return /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
}

/** Verifies Google-signed OIDC tokens; caches Google's public keys for an hour. */
export function createGoogleOidcVerifier(deps: { fetch: typeof fetch; now: () => number }) {
  let cache: { at: number; keys: Map<string, CryptoKey> } | undefined;

  async function keys(force: boolean): Promise<Map<string, CryptoKey>> {
    if (!force && cache && deps.now() - cache.at < CERTS_TTL_MS) return cache.keys;
    const res = await deps.fetch(GOOGLE_CERTS, { redirect: "manual" });
    if (!res.ok) throw new Error(`google certs ${res.status}`);
    const parsed = Jwks.parse(await res.json());
    const out = new Map<string, CryptoKey>();
    for (const k of parsed.keys) {
      out.set(
        k.kid,
        await crypto.subtle.importKey(
          "jwk",
          { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true },
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"],
        ),
      );
    }
    cache = { at: deps.now(), keys: out };
    return out;
  }

  /** `url` is where the push arrived; the token's audience must name this path. */
  return async function verify(token: string, url: URL): Promise<Verdict> {
    const [h, p, s] = token.split(".");
    if (!h || !p || !s) return { ok: false, reason: "malformed token" };
    const header = JwtHeader.safeParse(b64urlJson(h));
    const claims = JwtClaims.safeParse(b64urlJson(p));
    if (!header.success || !claims.success) return { ok: false, reason: "malformed token" };
    let key = (await keys(false)).get(header.data.kid);
    if (!key) key = (await keys(true)).get(header.data.kid);
    if (!key) return { ok: false, reason: "unknown signing key" };
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64urlBytes(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return { ok: false, reason: "bad token signature" };
    const c = claims.data;
    if (!GOOGLE_ISSUERS.has(c.iss)) return { ok: false, reason: "token not issued by Google" };
    const nowS = deps.now() / 1000;
    if (c.exp + SKEW_S < nowS) return { ok: false, reason: "token expired" };
    let audPath: string;
    try {
      audPath = new URL(c.aud).pathname;
    } catch {
      return { ok: false, reason: "token audience is not a URL" };
    }
    // Locally the api strips an /ingest prefix; compare the tail.
    if (!audPath.endsWith(url.pathname)) {
      return { ok: false, reason: "token is for another endpoint" };
    }
    return { ok: true };
  };
}
