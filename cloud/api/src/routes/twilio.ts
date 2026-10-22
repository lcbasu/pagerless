import { Hono } from "hono";
import { z } from "zod";
import { type AppEnv, type Ctx, parseQuery, upstream } from "../context.js";
import { hmacSha1B64, safeEqual } from "../crypto.js";
import { forbidden, notFound } from "../errors.js";
import { readSecret } from "../secrets.js";

export const TWILIO_SIGNATURE_HEADER = "x-twilio-signature";

/**
 * Twilio request signature (twilio.com/docs/usage/webhooks/webhooks-security): the full URL
 * Twilio requested, then each POST parameter sorted by name as name+value (repeated names:
 * values sorted), HMAC-SHA1 with the account's auth token, base64.
 */
export async function twilioSignature(authToken: string, url: string, params: URLSearchParams | null): Promise<string> {
  let data = url;
  if (params) {
    for (const k of [...new Set(params.keys())].sort()) {
      for (const v of params.getAll(k).sort()) data += k + v;
    }
  }
  return hmacSha1B64(authToken, data);
}

export async function verifyTwilioSignature(
  authToken: string,
  signature: string,
  url: string,
  params: URLSearchParams | null,
): Promise<boolean> {
  return safeEqual(await twilioSignature(authToken, url, params), signature);
}

function twiml(say: string): string {
  const safe = say.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${safe}</Say><Hangup/></Response>`;
}

const CallbackQuery = z.object({
  a: z.string().min(1).max(64),
  p: z.string().min(1).max(64),
  c: z.string().min(1).max(64),
  x: z.string().max(64).optional(),
});

/**
 * Authenticates a Twilio callback: the call channel named in the URL must exist on that account,
 * the AccountSid must be the customer's, and X-Twilio-Signature must verify under the customer's
 * own auth token. Returns the channel and the posted parameters.
 */
async function verifiedCallback(c: Ctx, q: z.infer<typeof CallbackQuery>) {
  const deps = c.var.deps;
  const signature = c.req.header(TWILIO_SIGNATURE_HEADER);
  if (!signature) throw forbidden("Missing Twilio signature.");
  const params = new URLSearchParams(await c.req.text());
  const acc = deps.account(q.a);
  const channel = (await upstream(c, "load call settings", () => acc.listChannels())).find(
    (ch) => ch.id === q.c && ch.kind === "call",
  );
  const ref = channel?.config.authToken;
  if (!channel || !ref) throw notFound("No phone-call setup for this account.");
  const sid = channel.config.accountSid;
  if (sid && params.get("AccountSid") !== sid) throw forbidden("This call is from a different Twilio account.");
  const authToken = await upstream(c, "check the call", () => readSecret(deps, q.a, ref));
  if (!authToken || !(await verifyTwilioSignature(authToken, signature, c.req.url, params))) {
    throw forbidden("Twilio signature doesn't match.");
  }
  return { channel, params, acc };
}

const xml = { "content-type": "text/xml" };

export const twilio = new Hono<AppEnv>();

/**
 * <Gather> action of escalation calls placed by pl-deliver (TwilioCallbackPath.gather).
 * Query: a=accountId, p=problemId, c=channelId[, x=actionId]. Digit 1 acks the problem as the
 * channel's person.
 */
twilio.post("/gather", async (c) => {
  const q = parseQuery(c, CallbackQuery);
  const { channel, params, acc } = await verifiedCallback(c, q);
  if (params.get("Digits") !== "1") {
    return c.body(twiml("Okay. We'll keep trying the next person."), 200, xml);
  }
  const personId = channel.personId;
  if (!personId) return c.body(twiml("This phone isn't linked to a person. Open Pagerless to respond."), 200, xml);
  await upstream(c, "mark this as yours", () => acc.ack(q.p, personId));
  return c.body(twiml("Got it. It's yours. Open the Pagerless app for the details."), 200, xml);
});

/** Call status callback (TwilioCallbackPath.status): recorded in the audit log for the timeline. */
twilio.post("/status", async (c) => {
  const q = parseQuery(c, CallbackQuery);
  const { channel, params, acc } = await verifiedCallback(c, q);
  await upstream(c, "record the call", () =>
    acc.recordAudit("twilio", "call.status", {
      problemId: q.p,
      channelId: channel.id,
      ...(q.x ? { actionId: q.x } : {}),
      status: (params.get("CallStatus") ?? "unknown").slice(0, 30),
      durationS: Number(params.get("CallDuration") ?? 0) || 0,
    }),
  );
  return c.body(null, 204);
});
