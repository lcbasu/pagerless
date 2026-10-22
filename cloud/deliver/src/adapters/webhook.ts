import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { checkUrl, DeliveryError, execute, isRetryableStatus } from "../adapter.js";
import { clip, Limits, TEST_PROBLEM_ID } from "../copy.js";
import { hmacSha256Hex, timingSafeEqual } from "../crypto.js";

/**
 * Signed outbound webhook. Header: `Pagerless-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>`,
 * where the HMAC key is the channel's signing secret and the message is `${t}.${rawBody}`.
 * Receivers reject signatures older than the tolerance (default 300 s) to stop replays.
 * Channel config: url, secret (secret ref).
 */

export const SIGNATURE_HEADER = "Pagerless-Signature";
export const DEFAULT_TOLERANCE_S = 300;

export async function signWebhook(secret: string, body: string, nowMs: number): Promise<string> {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${body}`)}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: "malformed" | "stale" | "mismatch" };

/** Verifies a Pagerless-Signature header. Exported for receivers (sdk, tests, fake servers). */
export async function verifyWebhook(
  secret: string,
  body: string,
  header: string,
  nowMs: number,
  toleranceS = DEFAULT_TOLERANCE_S,
): Promise<VerifyResult> {
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t" && v && /^\d+$/.test(v)) t = Number(v);
    else if (k === "v1" && v) v1.push(v);
  }
  if (t === null || v1.length === 0) return { ok: false, reason: "malformed" };
  if (Math.abs(Math.floor(nowMs / 1000) - t) > toleranceS) return { ok: false, reason: "stale" };
  const expected = await hmacSha256Hex(secret, `${t}.${body}`);
  return v1.some((s) => timingSafeEqual(s, expected)) ? { ok: true } : { ok: false, reason: "mismatch" };
}

export type WebhookEvent = {
  type: "problem.alert" | "channel.test";
  id: string;
  sentAt: number;
  accountId: string;
  problemId: string;
  actionId: string | null;
  level: DeliveryRequest["level"];
  title: string;
  body: string;
  buttons: DeliveryRequest["buttons"];
  deepLink: string;
};

export function buildWebhookEvent(req: DeliveryRequest, id: string, nowMs: number, isTest: boolean): WebhookEvent {
  return {
    type: isTest ? "channel.test" : "problem.alert",
    id,
    sentAt: nowMs,
    accountId: req.accountId,
    problemId: req.problemId,
    actionId: req.actionId ?? null,
    level: req.level,
    title: clip(req.title, 200),
    body: clip(req.body, Limits.webhookBody),
    buttons: req.buttons,
    deepLink: req.deepLink,
  };
}

export async function buildWebhookRequest(
  url: string,
  secret: string,
  event: WebhookEvent,
  nowMs: number,
): Promise<HttpRequest> {
  const body = JSON.stringify(event);
  return {
    method: "POST",
    url,
    headers: {
      "content-type": "application/json",
      "user-agent": "Pagerless-Webhook/1",
      "pagerless-event": event.type,
      "pagerless-delivery-id": event.id,
      [SIGNATURE_HEADER.toLowerCase()]: await signWebhook(secret, body, nowMs),
    },
    body,
  };
}

export const webhookAdapter: Adapter = {
  kind: "webhook",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const cfg = req.channel.config;
    const url = checkUrl(cfg.url, "url", ctx.env).toString();
    const secret = await ctx.secrets.ref(cfg.secret, "secret");
    const now = ctx.now();
    const event = buildWebhookEvent(req, `whd_${ctx.randomId()}`, now, req.problemId === TEST_PROBLEM_ID);
    const res = await execute(ctx, await buildWebhookRequest(url, secret, event, now));
    if (res.ok) return { providerId: event.id };
    // The receiver's error body is untrusted and may be large; only the status is reported.
    throw new DeliveryError(
      `Your webhook answered ${res.status}. Pagerless expects a 2xx reply.`,
      isRetryableStatus(res.status),
      res.status,
    );
  },
};
