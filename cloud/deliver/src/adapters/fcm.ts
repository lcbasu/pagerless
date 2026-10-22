import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { DeliveryError, execute, parseJson, readText, requireConfig, requireEnv } from "../adapter.js";
import { clip, Limits } from "../copy.js";
import { importSigningKey, signJwt } from "../crypto.js";
import { pushMode } from "../env.js";
import { sendViaBridge } from "./bridge.js";

/**
 * Firebase Cloud Messaging HTTP v1. Auth: service-account JWT (RS256) exchanged for an OAuth2
 * access token, cached until 5 minutes before it expires.
 *
 * Channel config: deviceToken, channelId (optional override of the Android notification channel).
 */

/** Android notification channels created by apps/android. The wake channel has setBypassDnd(true). */
export const AndroidChannel = { wake: "pl_wake", tell: "pl_tell" } as const;

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

export type ServiceAccount = { client_email: string; private_key: string; project_id?: string; token_uri?: string };

export function parseServiceAccount(raw: string): ServiceAccount {
  const j = parseJson(raw);
  if (
    !j ||
    typeof j !== "object" ||
    typeof (j as ServiceAccount).client_email !== "string" ||
    typeof (j as ServiceAccount).private_key !== "string"
  ) {
    throw new DeliveryError("Pagerless's Google push key could not be read. This is our bug, not yours.", false);
  }
  return j as ServiceAccount;
}

export type FcmMessage = {
  message: {
    token: string;
    notification: { title: string; body: string };
    data: Record<string, string>;
    android: {
      priority: "HIGH" | "NORMAL";
      ttl: string;
      collapse_key: string;
      notification: {
        channel_id: string;
        tag: string;
        notification_priority: "PRIORITY_MAX" | "PRIORITY_DEFAULT" | "PRIORITY_LOW";
        default_sound: boolean;
        visibility: "PUBLIC" | "PRIVATE";
      };
    };
  };
};

export function buildFcmMessage(req: DeliveryRequest, deviceToken: string, channelOverride?: string): FcmMessage {
  const wake = req.level === "wake";
  return {
    message: {
      token: deviceToken,
      notification: { title: clip(req.title, Limits.pushTitle), body: clip(req.body, Limits.pushBody) },
      // FCM data values must be strings.
      data: {
        accountId: req.accountId,
        problemId: req.problemId,
        actionId: req.actionId ?? "",
        level: req.level,
        deepLink: req.deepLink,
        buttons: req.buttons.join(","),
      },
      android: {
        priority: req.level === "log" ? "NORMAL" : "HIGH",
        ttl: "3600s",
        collapse_key: req.problemId,
        notification: {
          channel_id: channelOverride ?? (wake ? AndroidChannel.wake : AndroidChannel.tell),
          tag: req.problemId,
          notification_priority: wake ? "PRIORITY_MAX" : req.level === "tell" ? "PRIORITY_DEFAULT" : "PRIORITY_LOW",
          default_sound: true,
          visibility: "PRIVATE",
        },
      },
    },
  };
}

export function buildFcmSendRequest(projectId: string, accessToken: string, msg: FcmMessage): HttpRequest {
  return {
    method: "POST",
    url: `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(msg),
  };
}

export async function buildTokenRequest(sa: ServiceAccount, nowMs: number): Promise<HttpRequest> {
  const tokenUri = sa.token_uri ?? DEFAULT_TOKEN_URI;
  let key: CryptoKey;
  try {
    key = await importSigningKey(sa.private_key, "RS256");
  } catch {
    throw new DeliveryError("Pagerless's Google push key could not be read. This is our bug, not yours.", false);
  }
  const iat = Math.floor(nowMs / 1000);
  const assertion = await signJwt(
    key,
    "RS256",
    { typ: "JWT" },
    { iss: sa.client_email, scope: SCOPE, aud: tokenUri, iat, exp: iat + 3600 },
  );
  return {
    method: "POST",
    url: tokenUri,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
  };
}

async function accessToken(ctx: AdapterContext, sa: ServiceAccount): Promise<string> {
  return ctx.tokens.get(`fcm:${sa.client_email}`, ctx.now(), async () => {
    const res = await execute(ctx, await buildTokenRequest(sa, ctx.now()));
    const j = parseJson(await readText(res));
    const token = j && typeof j === "object" ? (j as { access_token?: unknown }).access_token : undefined;
    const expiresIn = j && typeof j === "object" ? (j as { expires_in?: unknown }).expires_in : undefined;
    if (!res.ok || typeof token !== "string") {
      throw new DeliveryError(
        "Google refused our push key. This is our bug, not yours.",
        res.status >= 500,
        res.status,
      );
    }
    const ttlS = typeof expiresIn === "number" ? expiresIn : 3600;
    return { value: token, ttlMs: Math.max(60, ttlS - 300) * 1000 };
  });
}

export const fcmAdapter: Adapter = {
  kind: "push_android",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const cfg = req.channel.config;
    const deviceToken = requireConfig(cfg.deviceToken, "deviceToken");
    const msg = buildFcmMessage(req, deviceToken, cfg.channelId);

    if (pushMode(ctx.env) === "dev-bridge") return sendViaBridge(ctx, "android", deviceToken, msg);

    const rawSa = requireEnv(ctx.env.FCM_SERVICE_ACCOUNT, "FCM_SERVICE_ACCOUNT");
    ctx.secrets.track(rawSa);
    const sa = parseServiceAccount(rawSa);
    ctx.secrets.track(sa.private_key);
    const projectId = requireEnv(ctx.env.FCM_PROJECT_ID ?? sa.project_id, "FCM_PROJECT_ID");

    const attempt = async (): Promise<Response> => {
      const token = await accessToken(ctx, sa);
      ctx.secrets.track(token);
      return execute(ctx, buildFcmSendRequest(projectId, token, msg));
    };
    let res = await attempt();
    if (res.status === 401) {
      ctx.tokens.invalidate(`fcm:${sa.client_email}`);
      res = await attempt();
    }
    const text = await readText(res);
    if (res.ok) {
      const j = parseJson(text);
      const name = j && typeof j === "object" ? (j as { name?: unknown }).name : undefined;
      return { providerId: typeof name === "string" ? name : undefined };
    }
    throw fcmError(res.status, text);
  },
};

export function fcmError(status: number, text: string): DeliveryError {
  const j = parseJson(text) as { error?: { status?: string; details?: Array<{ errorCode?: string }> } } | null;
  const raw = j?.error?.details?.find((d) => d.errorCode)?.errorCode ?? j?.error?.status ?? "";
  // Provider text is untrusted: only a short UPPER_SNAKE code is ever echoed.
  const code = typeof raw === "string" && /^[A-Z_]{1,60}$/.test(raw) ? raw : "";
  if (code === "UNREGISTERED" || status === 404) {
    return new DeliveryError(
      "This Android phone is no longer set up for alerts. Open the Pagerless app to pair it again.",
      false,
      status,
    );
  }
  if (code === "SENDER_ID_MISMATCH") {
    return new DeliveryError("This Android phone was paired with a different app build. Pair it again.", false, status);
  }
  if (code === "QUOTA_EXCEEDED" || status === 429) {
    return new DeliveryError("Google is limiting alerts to this phone right now.", true, status);
  }
  if (code === "UNAVAILABLE" || code === "INTERNAL" || status >= 500) {
    return new DeliveryError("Google's push service is down right now.", true, status);
  }
  if (status === 401 || status === 403 || code === "THIRD_PARTY_AUTH_ERROR") {
    return new DeliveryError("Google refused our push key. This is our bug, not yours.", false, status);
  }
  return new DeliveryError(`Google refused the alert (${status}${code ? ` ${code}` : ""}).`, false, status);
}
