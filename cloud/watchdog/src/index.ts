import { verifyWebhook, WEBHOOK_SIGNATURE_HEADER } from "@pagerless/schema";
import { findCanaryId } from "./canary.js";
import { type Config, ConfigError, type Env, loadConfig } from "./config.js";
import { verifyTwilio } from "./signature.js";
import { WatchdogDO, watchdogStub } from "./watchdog-do.js";

export { WatchdogDO };

/** Webhook bodies are tiny; anything bigger is not a canary ack. */
const MAX_ACK_BYTES = 64 * 1024;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const twiml = (say: string) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="alice">${say}</Say></Response>`, {
    headers: { "content-type": "text/xml" },
  });

async function readLimited(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_ACK_BYTES) return null;
  const text = await req.text();
  return new TextEncoder().encode(text).length > MAX_ACK_BYTES ? null : text;
}

async function canaryAck(req: Request, env: Env, cfg: Config): Promise<Response> {
  const body = await readLimited(req);
  if (body === null) return json({ error: "body too large" }, 413);
  const sig = await verifyWebhook(cfg.canaryAckSecrets, req.headers.get(WEBHOOK_SIGNATURE_HEADER), body, Date.now());
  if (!sig.ok) return json({ error: `signature ${sig.reason}` }, 401);
  const id = findCanaryId(body);
  if (!id) return json({ error: "no canary id in body" }, 400);
  // 200 even for unknown ids: the sender must not retry an ack we will never match.
  return json(await watchdogStub(env, cfg.locationHint).ack(id));
}

async function twilioGather(req: Request, env: Env, cfg: Config): Promise<Response> {
  const params = new URLSearchParams(await req.text());
  // Twilio signs the exact URL it was given, which is the one we built from PUBLIC_URL.
  const ok = await verifyTwilio(
    cfg.twilio.authToken,
    req.headers.get("x-twilio-signature"),
    `${cfg.publicUrl}/twilio/gather`,
    params,
  );
  if (!ok) return new Response("forbidden", { status: 403 });
  if (params.get("Digits") !== "1") return twiml("No key pressed. You will be called again.");
  await watchdogStub(env, cfg.locationHint).operatorAck("call");
  return twiml("Thank you. Reminders are stopped. You will get a message when alerts flow again.");
}

async function outageAck(req: Request, env: Env, cfg: Config): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  const given = new TextEncoder().encode(auth);
  const want = new TextEncoder().encode(`Bearer ${cfg.operatorAckToken ?? ""}`);
  const match =
    cfg.operatorAckToken !== null && given.length === want.length && crypto.subtle.timingSafeEqual(given, want);
  if (!match) return json({ error: "unauthorized" }, 401);
  const acknowledged = await watchdogStub(env, cfg.locationHint).operatorAck("api");
  return json({ acknowledged });
}

export async function handle(req: Request, env: Env): Promise<Response> {
  let cfg: Config;
  try {
    cfg = loadConfig(env);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(e.message);
      return json({ error: "watchdog misconfigured" }, 500);
    }
    throw e;
  }
  const { pathname } = new URL(req.url);
  const route = `${req.method} ${pathname}`;
  switch (route) {
    case "POST /canary/ack":
      return canaryAck(req, env, cfg);
    case "POST /twilio/gather":
      return twilioGather(req, env, cfg);
    case "POST /outage/ack":
      return outageAck(req, env, cfg);
    case "GET /status":
      return json(await watchdogStub(env, cfg.locationHint).status(), 200, {
        "access-control-allow-origin": "*",
        "cache-control": "public, max-age=15",
      });
    case "GET /healthz":
      return new Response("ok");
    default:
      return json({ error: "not found" }, 404);
  }
}

export default {
  fetch: (req, env) => handle(req, env),
  async scheduled(_controller, env, _ctx) {
    // Throws on bad config or a total paging failure, so the cron run is marked failed.
    const cfg = loadConfig(env);
    await watchdogStub(env, cfg.locationHint).tick();
  },
} satisfies ExportedHandler<Env>;
