import type { DeliveryRequest } from "@pagerless/schema";
import type { Adapter, AdapterContext, HttpRequest, SendOk } from "../adapter.js";
import { DeliveryError, execute, parseJson, readText, requireConfig, requireEnv } from "../adapter.js";
import { clip, Limits, TEST_PROBLEM_ID } from "../copy.js";

/**
 * Phone call through the customer's own Twilio account (decision 7). Calls API with inline TwiML:
 * <Say> the problem once, then the prompt again, inside <Gather numDigits=1>; pressing 1 posts to cloud/api, which verifies Twilio's
 * X-Twilio-Signature with the same auth token and acks the problem.
 * Channel config: accountSid, authToken (secret ref), from (E.164), to (optional, else person.phoneE164).
 * TWILIO_BASE_URL overrides https://api.twilio.com (local: dev/fake-twilio at :3300).
 */

/** cloud/api routes that receive Twilio callbacks. Query: a=accountId, p=problemId, c=channelId[, x=actionId]. */
export const TwilioCallbackPath = { gather: "/v1/hooks/twilio/gather", status: "/v1/hooks/twilio/status" } as const;

const E164 = /^\+[1-9]\d{6,14}$/;

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Text a speech engine reads well: no links, no markup, single spaced. */
export function speakable(s: string): string {
  return s
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[`*_#|[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function callbackUrl(apiBase: string, path: string, req: DeliveryRequest): string {
  const u = new URL(path, apiBase);
  u.searchParams.set("a", req.accountId);
  u.searchParams.set("p", req.problemId);
  u.searchParams.set("c", req.channel.id);
  if (req.actionId) u.searchParams.set("x", req.actionId);
  return u.toString();
}

const INTRO = "Pagerless.";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The body without anything the call adds itself: a leading intro or title, and a trailing
 * "Press 1 ..." prompt. Callers that already put those in the body would otherwise be heard twice (#8).
 */
export function callBody(title: string, body: string): string {
  let b = speakable(body);
  // Older callers wrote the long intro ("This is Pagerless."); strip either.
  b = b.replace(/^(?:This is )?Pagerless\.\s*/i, "");
  const t = speakable(title).replace(/\.+$/, "");
  if (t) b = b.replace(new RegExp(`^${escapeRe(t)}\\.?\\s*`, "i"), "");
  return b.replace(/\s*Press 1\b[^.]*\.?\s*$/i, "").trim();
}

/**
 * The message once, then (after a pause) only the call to action again, inside one 1-digit
 * <Gather> so a key press at any point counts.
 */
export function buildTwiml(req: DeliveryRequest, gatherUrl: string): string {
  const isTest = req.problemId === TEST_PROBLEM_ID;
  const prompt = isTest ? "Press 1 to confirm you heard this." : "Press 1 if you're on it.";
  const title = speakable(req.title).replace(/\.+$/, "");
  const body = callBody(req.title, req.body);
  const spoken = clip(speakable(`${INTRO} ${title}. ${body}`), Limits.callSpoken);
  return [
    "<Response>",
    `<Gather input="dtmf" numDigits="1" timeout="8" method="POST" action="${escapeXml(gatherUrl)}">`,
    `<Say>${escapeXml(`${spoken} ${prompt}`)}</Say>`,
    '<Pause length="2"/>',
    `<Say>${escapeXml(prompt)}</Say>`,
    "</Gather>",
    "<Say>We did not hear a key. Goodbye.</Say>",
    "</Response>",
  ].join("");
}

export function buildTwilioCallRequest(args: {
  baseUrl: string;
  accountSid: string;
  authToken: string;
  from: string;
  to: string;
  twiml: string;
  statusUrl: string;
}): HttpRequest {
  const form = new URLSearchParams({
    To: args.to,
    From: args.from,
    Twiml: args.twiml,
    Timeout: "30",
    StatusCallback: args.statusUrl,
    StatusCallbackMethod: "POST",
  });
  form.append("StatusCallbackEvent", "completed");
  return {
    method: "POST",
    url: `${args.baseUrl.replace(/\/+$/, "")}/2010-04-01/Accounts/${encodeURIComponent(args.accountSid)}/Calls.json`,
    headers: {
      authorization: `Basic ${btoa(`${args.accountSid}:${args.authToken}`)}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  };
}

export function twilioError(status: number, code: number | null): DeliveryError {
  if (status === 401 || code === 20003) {
    return new DeliveryError("Twilio refused your account SID or auth token. Check them in settings.", false, status);
  }
  if (code === 21211 || code === 21214 || code === 21217) {
    return new DeliveryError("Twilio says the phone number to call is not valid. Check it in settings.", false, status);
  }
  if (code === 21210 || code === 21212 || code === 21606) {
    return new DeliveryError(
      "Twilio will not call from your Pagerless number. Check the From number in Twilio.",
      false,
      status,
    );
  }
  if (code === 21215 || code === 13227) {
    return new DeliveryError(
      "Your Twilio account is not allowed to call this country. Turn it on in Twilio's Geo Permissions.",
      false,
      status,
    );
  }
  if (code === 21219) {
    return new DeliveryError(
      "Your Twilio trial account can only call verified numbers. Verify this number in Twilio.",
      false,
      status,
    );
  }
  if (status === 429 || code === 20429) return new DeliveryError("Twilio is limiting calls right now.", true, status);
  if (status >= 500) return new DeliveryError("Twilio is having trouble right now.", true, status);
  return new DeliveryError(`Twilio refused the call (${status}${code ? `, error ${code}` : ""}).`, false, status);
}

export const callAdapter: Adapter = {
  kind: "call",
  async send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk> {
    const cfg = req.channel.config;
    const accountSid = requireConfig(cfg.accountSid, "accountSid");
    if (!/^AC[0-9a-fA-F]{32}$/.test(accountSid)) {
      throw new DeliveryError("The Twilio account SID looks wrong. It starts with AC.", false);
    }
    const from = requireConfig(cfg.from, "from");
    if (!E164.test(from)) throw new DeliveryError("The Twilio From number must look like +14155550100.", false);
    const to = cfg.to ?? req.person.phoneE164;
    if (!to || !E164.test(to)) {
      throw new DeliveryError(`${req.person.name} has no phone number to call. Add one in settings.`, false);
    }
    const authToken = await ctx.secrets.ref(cfg.authToken, "authToken");
    const apiBase = requireEnv(ctx.env.API_BASE_URL, "API_BASE_URL");
    const httpReq = buildTwilioCallRequest({
      baseUrl: ctx.env.TWILIO_BASE_URL ?? "https://api.twilio.com",
      accountSid,
      authToken,
      from,
      to,
      twiml: buildTwiml(req, callbackUrl(apiBase, TwilioCallbackPath.gather, req)),
      statusUrl: callbackUrl(apiBase, TwilioCallbackPath.status, req),
    });
    // The Basic header encodes the token; scrub its encoded form too.
    ctx.secrets.track(btoa(`${accountSid}:${authToken}`));
    const res = await execute(ctx, httpReq);
    const j = parseJson(await readText(res)) as { sid?: string; code?: number } | null;
    if (res.ok) return { providerId: j?.sid };
    throw twilioError(res.status, typeof j?.code === "number" ? j.code : null);
  },
};
