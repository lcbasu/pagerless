import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { DeliveryError, execute, parseJson, readText, requireConfig, requireEnv } from "../adapter.js";
import { clip, Limits } from "../copy.js";
import { importSigningKey, signJwt } from "../crypto.js";
import { pushMode } from "../env.js";
import { sendViaBridge } from "./bridge.js";

/**
 * Apple Push Notification service, token-based auth.
 *
 * Transport: APNs requires HTTP/2. Deployed Workers' fetch negotiates HTTP/2 with api.push.apple.com
 * and works; local workerd on macOS fails (cloudflare/workerd#4841, confidence moderate). Local runs
 * use PUSH_MODE=dev-bridge. APNS_RELAY_URL, when set, receives the identical request (same path and
 * headers, plus `x-apns-host`) for a relay that speaks HTTP/2 to Apple.
 *
 * Channel config: deviceToken (hex), criticalAlerts ("true" once Apple grants the entitlement and
 * the app reports it), apnsEnv ("sandbox" | "production", optional override).
 */

/** Notification categories registered by apps/ios (UNNotificationCategory identifiers). */
export const ApnsCategory = {
  /** Actions: Approve, Take over. */
  approve: "PL_APPROVE",
  /** Actions: I'm on it, Open. */
  alert: "PL_ALERT",
} as const;

const JWT_TTL_MS = 50 * 60 * 1000; // Apple: tokens valid 60 min, refresh no more than every 20 min.

export type ApnsPayload = {
  aps: {
    alert: { title: string; body: string };
    sound: string | { critical: 1; name: string; volume: number };
    "interruption-level": "critical" | "time-sensitive" | "active" | "passive";
    "relevance-score": number;
    category: string;
    "thread-id": string;
    "mutable-content": 1;
  };
  pl: {
    accountId: string;
    problemId: string;
    actionId: string | null;
    level: DeliveryRequest["level"];
    deepLink: string;
    buttons: DeliveryRequest["buttons"];
  };
};

export function buildApnsPayload(req: DeliveryRequest, opts: { critical: boolean }): ApnsPayload {
  const wake = req.level === "wake";
  const critical = wake && opts.critical;
  const level = critical ? "critical" : wake ? "time-sensitive" : req.level === "tell" ? "active" : "passive";
  return {
    aps: {
      alert: { title: clip(req.title, Limits.pushTitle), body: clip(req.body, Limits.pushBody) },
      sound: critical ? { critical: 1, name: "default", volume: 1 } : "default",
      "interruption-level": level,
      "relevance-score": wake ? 1 : 0.5,
      category:
        req.buttons.includes("approve") || req.buttons.includes("take_over")
          ? ApnsCategory.approve
          : ApnsCategory.alert,
      "thread-id": req.problemId,
      "mutable-content": 1,
    },
    pl: {
      accountId: req.accountId,
      problemId: req.problemId,
      actionId: req.actionId ?? null,
      level: req.level,
      deepLink: req.deepLink,
      buttons: req.buttons,
    },
  };
}

export function apnsHost(env: "production" | "sandbox"): string {
  return env === "sandbox" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
}

export function buildApnsRequest(args: {
  payload: ApnsPayload;
  deviceToken: string;
  jwt: string;
  bundleId: string;
  host: string;
  relayUrl?: string;
  level: DeliveryRequest["level"];
  collapseId: string;
  nowMs: number;
}): HttpRequest {
  const path = `/3/device/${args.deviceToken}`;
  const headers: Record<string, string> = {
    authorization: `bearer ${args.jwt}`,
    "apns-topic": args.bundleId,
    "apns-push-type": "alert",
    "apns-priority": args.level === "log" ? "5" : "10",
    // Keep for an hour if the phone is offline; the call fallback covers the gap.
    "apns-expiration": String(Math.floor(args.nowMs / 1000) + 3600),
    "apns-collapse-id": args.collapseId.slice(0, 64),
    "content-type": "application/json",
  };
  if (args.relayUrl) headers["x-apns-host"] = args.host;
  const base = args.relayUrl ? args.relayUrl.replace(/\/+$/, "") : `https://${args.host}`;
  return { method: "POST", url: `${base}${path}`, headers, body: JSON.stringify(args.payload) };
}

/** Provider JWT: header {alg: ES256, kid}, claims {iss: teamId, iat}. */
export async function mintApnsJwt(p8: string, keyId: string, teamId: string, nowMs: number): Promise<string> {
  let key: CryptoKey;
  try {
    key = await importSigningKey(p8, "ES256");
  } catch {
    throw new DeliveryError("Pagerless's Apple push key could not be read. This is our bug, not yours.", false);
  }
  return signJwt(key, "ES256", { kid: keyId }, { iss: teamId, iat: Math.floor(nowMs / 1000) });
}

const DEVICE_TOKEN_RE = /^[0-9a-fA-F]{64,200}$/;

const UNREGISTERED = "This iPhone is no longer set up for alerts. Open the Pagerless app to pair it again.";

const REASON_COPY: Record<string, { text: string; retryable: boolean }> = {
  BadDeviceToken: { text: UNREGISTERED, retryable: false },
  Unregistered: { text: UNREGISTERED, retryable: false },
  DeviceTokenNotForTopic: {
    text: "This iPhone was paired with a different app build. Pair it again.",
    retryable: false,
  },
  TooManyRequests: { text: "Apple is limiting alerts to this iPhone right now.", retryable: true },
  PayloadTooLarge: { text: "The alert was too large for Apple. This is our bug, not yours.", retryable: false },
  InternalServerError: { text: "Apple's push service had an error.", retryable: true },
  ServiceUnavailable: { text: "Apple's push service is down right now.", retryable: true },
};

export const apnsAdapter: Adapter = {
  kind: "push_ios",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const cfg = req.channel.config;
    const deviceToken = requireConfig(cfg.deviceToken, "deviceToken");
    if (!DEVICE_TOKEN_RE.test(deviceToken)) {
      throw new DeliveryError("This iPhone's push token looks wrong. Pair it again.", false);
    }
    const payload = buildApnsPayload(req, { critical: cfg.criticalAlerts === "true" });
    const bundleId = requireEnv(ctx.env.APNS_BUNDLE_ID, "APNS_BUNDLE_ID");

    if (pushMode(ctx.env) === "dev-bridge") {
      return sendViaBridge(ctx, "ios", deviceToken, { ...payload, "Simulator Target Bundle": bundleId });
    }

    const keyId = requireEnv(ctx.env.APNS_KEY_ID, "APNS_KEY_ID");
    const teamId = requireEnv(ctx.env.APNS_TEAM_ID, "APNS_TEAM_ID");
    const p8 = requireEnv(ctx.env.APNS_PRIVATE_KEY, "APNS_PRIVATE_KEY");
    ctx.secrets.track(p8);
    const apnsEnv = (cfg.apnsEnv ?? ctx.env.APNS_ENV) === "sandbox" ? "sandbox" : "production";
    const cacheKey = `apns:${teamId}:${keyId}`;

    const attempt = async (): Promise<Response> => {
      const jwt = await ctx.tokens.get(cacheKey, ctx.now(), async () => ({
        value: await mintApnsJwt(p8, keyId, teamId, ctx.now()),
        ttlMs: JWT_TTL_MS,
      }));
      ctx.secrets.track(jwt);
      return execute(
        ctx,
        buildApnsRequest({
          payload,
          deviceToken,
          jwt,
          bundleId,
          host: apnsHost(apnsEnv),
          relayUrl: ctx.env.APNS_RELAY_URL,
          level: req.level,
          collapseId: req.problemId,
          nowMs: ctx.now(),
        }),
      );
    };

    let res = await attempt();
    if (res.status === 403) {
      const reason = apnsReason(await readText(res));
      if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") {
        ctx.tokens.invalidate(cacheKey);
        res = await attempt();
      } else {
        throw apnsError(403, reason);
      }
    }
    if (res.ok) return { providerId: res.headers.get("apns-id") ?? undefined };
    throw apnsError(res.status, apnsReason(await readText(res)));
  },
};

function apnsReason(text: string): string {
  const j = parseJson(text);
  const reason = j && typeof j === "object" ? (j as { reason?: unknown }).reason : undefined;
  // Provider text is untrusted: only a short CamelCase reason is ever echoed.
  return typeof reason === "string" && /^[A-Za-z]{1,60}$/.test(reason) ? reason : "";
}

export function apnsError(status: number, reason: string): DeliveryError {
  if (status === 410) return new DeliveryError(UNREGISTERED, false, status);
  const known = REASON_COPY[reason];
  if (known) return new DeliveryError(known.text, known.retryable, status);
  if (status === 403)
    return new DeliveryError("Apple refused our push key. This is our bug, not yours.", false, status);
  const retryable = status === 429 || status >= 500;
  return new DeliveryError(`Apple refused the alert (${status}${reason ? ` ${reason}` : ""}).`, retryable, status);
}
