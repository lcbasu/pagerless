import { CheckInBody, CheckInSlug, Ingest, IngestBatch, IngestEvent, type IngestKeyRecord } from "@pagerless/schema";
import { z } from "zod";
import { type Accepted, acceptEvents, oversized, QueueUnavailable } from "./accept.js";
import { createKeyResolver, KeyRecordCorrupt, type KeyResolver, parseBasicKey, parseBearer } from "./auth.js";
import { mediaKind, readBody } from "./body.js";
import { mapNotification, rulesFromQuery } from "./cloudwatch.js";
import type { Env } from "./env.js";
import { Limits } from "./limits.js";
import { Lru } from "./lru.js";
import { mapLogs, mapTraces, OtlpLogsRequest, OtlpTracesRequest } from "./otlp.js";
import { bindingLimiter, type Limiter, tokenBucketLimiter } from "./ratelimit.js";
import { createSnsVerifier, isAwsSubscribeUrl, SnsEnvelope } from "./sns.js";

export type Deps = {
  now: () => number;
  randomId: () => string;
  /** Overrides limiter selection (tests). Default: RATE_LIMIT binding, else token bucket. */
  limiter?: (env: Env) => Limiter;
  /** Outbound HTTP for SNS (signing certificates, SubscribeURL). Default: global fetch. */
  fetch?: typeof fetch;
};

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, content-encoding",
  "access-control-max-age": "86400",
};

/** Seconds a rate-limited client should wait; matches the binding's 60 s period at worst. */
const RETRY_AFTER_RATE_S = 10;
const RETRY_AFTER_QUEUE_S = 5;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS, ...headers },
  });
}
const fail = (status: number, error: string, headers?: Record<string, string>) => json(status, { error }, headers);

// Paths come from the contract. Locally pl-api forwards /ingest/* here with the prefix stripped.
type Route = "events" | "logs" | "traces" | "heartbeat" | "sns" | "checkin";
const ROUTES: Record<string, Exclude<Route, "checkin">> = {
  [Ingest.eventsPath]: "events",
  [Ingest.awsSnsPath]: "sns",
  [Ingest.otlpLogsPath]: "logs",
  [Ingest.otlpTracesPath]: "traces",
  [Ingest.heartbeatPath]: "heartbeat",
};

const HeartbeatBody = z.object({
  service: z.string().min(1).max(100).optional(),
  env: z.string().min(1).max(40).optional(),
  release: z.string().max(100).optional(),
  id: z.string().min(8).max(64).optional(),
  ts: z.number().int().nonnegative().optional(),
});

function issues(err: z.ZodError, prefix = ""): Array<{ path: string; message: string }> {
  return err.issues.slice(0, 50).map((i) => ({ path: prefix + i.path.map(String).join("."), message: i.message }));
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text.trim() === "") return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** "/v1/checkins/nightly-backup" → "nightly-backup" (still raw: validated with CheckInSlug). */
function checkInSlugOf(pathname: string): string | null {
  const prefix = `${Ingest.checkinsPath}/`;
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  if (!rest || rest.includes("/")) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return null;
  }
}

export function createIngest(deps: Deps) {
  const seen = new Lru<true>({ max: Limits.dedupeMax });
  // Bindings are stable per isolate; WeakMaps keep one resolver/limiter per binding object.
  const resolvers = new WeakMap<KVNamespace, KeyResolver>();
  const limiters = new WeakMap<Env, Limiter>();
  let fallbackLimiter: Limiter | undefined;
  const outbound = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const verifySns = createSnsVerifier({ fetch: outbound, now: deps.now });

  const resolverFor = (kv: KVNamespace): KeyResolver => {
    let r = resolvers.get(kv);
    if (r === undefined) {
      r = createKeyResolver({ kv, now: deps.now });
      resolvers.set(kv, r);
    }
    return r;
  };

  const limiterFor = (env: Env): Limiter => {
    let l = limiters.get(env);
    if (l === undefined) {
      if (deps.limiter) l = deps.limiter(env);
      else if (env.RATE_LIMIT) l = bindingLimiter(env.RATE_LIMIT);
      else {
        fallbackLimiter ??= tokenBucketLimiter({ now: deps.now });
        l = fallbackLimiter;
      }
      limiters.set(env, l);
    }
    return l;
  };

  async function enqueue(events: IngestEvent[], key: IngestKeyRecord, env: Env): Promise<Accepted> {
    return acceptEvents(events, { key, now: deps.now, seen, queue: env.INGEST_QUEUE });
  }

  async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Use GET.", { allow: "GET, HEAD" });
      return json(200, { ok: true, service: "pl-ingest" });
    }
    const slug = checkInSlugOf(url.pathname);
    const route: Route | undefined = slug !== null ? "checkin" : ROUTES[url.pathname];
    if (route === undefined)
      return fail(
        404,
        "Not found. Ingest accepts POST /v1/events, /v1/otlp/v1/logs, /v1/otlp/v1/traces, /v1/heartbeat, /v1/checkins/<job> and /v1/aws/sns.",
      );
    if (req.method !== "POST") return fail(405, "Use POST.", { allow: "POST, OPTIONS" });

    // Auth. Keys are write-only: nothing below reads data back to the caller.
    // SNS cannot set headers: its subscription URL carries the key as basic auth or ?key=.
    const sns = route === "sns";
    const authHeader = req.headers.get("authorization");
    const rawKey = sns
      ? (parseBasicKey(authHeader) ?? parseBearer(authHeader) ?? url.searchParams.get("key"))
      : parseBearer(authHeader);
    const challenge = sns ? 'Basic realm="pagerless"' : "Bearer";
    if (rawKey === null || rawKey === "") {
      return fail(
        401,
        sns
          ? "Missing ingest key. Put it in the subscription URL: https://pagerless:<key>@events.pagerless.dev/v1/aws/sns."
          : "Missing ingest key. Send it as: Authorization: Bearer <key>.",
        { "www-authenticate": challenge },
      );
    }
    const auth = await resolverFor(env.KEYS)(rawKey);
    if (!auth.ok) {
      const msg =
        auth.reason === "revoked"
          ? "This ingest key was revoked. Create a new one in Settings, Ingest keys."
          : "This ingest key is not valid. Copy it again from Settings, Ingest keys.";
      return fail(401, msg, { "www-authenticate": sns ? challenge : 'Bearer error="invalid_token"' });
    }

    if (!(await limiterFor(env)(auth.keyHash))) {
      return fail(429, `Too many requests for this key. Retry after ${RETRY_AFTER_RATE_S} seconds.`, {
        "retry-after": String(RETRY_AFTER_RATE_S),
      });
    }

    if (mediaKind(req.headers.get("content-type")) === "protobuf") {
      return fail(
        415,
        "Protobuf is not supported. Send OTLP as JSON: set OTEL_EXPORTER_OTLP_PROTOCOL=http/json (Content-Type: application/json).",
      );
    }
    const body = await readBody(req, Limits.maxBodyBytes);
    if (!body.ok) return fail(body.status, body.error);
    const parsedJson = parseJson(body.text);
    if (!parsedJson.ok) return fail(400, "Body is not valid JSON.");

    switch (route) {
      case "events":
        return handleEvents(parsedJson.value, auth.record, env);
      case "heartbeat":
        return handleHeartbeat(parsedJson.value, url, auth.record, env);
      case "checkin":
        return handleCheckIn(slug ?? "", parsedJson.value, url, auth.record, env);
      case "logs":
      case "traces":
        return handleOtlp(route, parsedJson.value, auth.record, env);
      case "sns":
        return handleSns(parsedJson.value, url, auth.record, env);
    }
  }

  /**
   * AWS SNS HTTPS delivery. Every message is signature-checked against AWS's certificate before
   * anything else; SNS retries on non-2xx, so a message we choose to ignore still gets 200.
   */
  async function handleSns(value: unknown, url: URL, key: IngestKeyRecord, env: Env): Promise<Response> {
    const rules = rulesFromQuery(url.searchParams);
    if (!rules.success) {
      return json(400, { error: "The subscription URL has a bad loudness rule.", issues: issues(rules.error) });
    }
    const parsed = SnsEnvelope.safeParse(value);
    if (!parsed.success) {
      return json(400, {
        error: "Not an SNS message. Turn off raw message delivery on the subscription.",
        issues: issues(parsed.error),
      });
    }
    const m = parsed.data;
    const verified = await verifySns(m);
    if (!verified.ok) {
      console.error(JSON.stringify({ msg: "ingest.sns_unverified", reason: verified.reason, topic: m.TopicArn }));
      return fail(403, "This message is not signed by AWS SNS, so it was not accepted.");
    }

    if (m.Type === "UnsubscribeConfirmation") return json(200, { ok: true });
    if (m.Type === "SubscriptionConfirmation") {
      if (!isAwsSubscribeUrl(m.SubscribeURL)) {
        return fail(400, "The subscribe link does not point at AWS SNS, so it was not followed.");
      }
      let ok = false;
      try {
        ok = (await outbound(m.SubscribeURL, { redirect: "error" })).ok;
      } catch {
        ok = false;
      }
      if (!ok) return fail(502, "Could not confirm the subscription with AWS. SNS will retry.");
      console.log(JSON.stringify({ msg: "ingest.sns_confirmed", topic: m.TopicArn, projectId: key.projectId }));
      return json(200, { confirmed: true });
    }

    const mapped = await mapNotification(m, rules.data, deps.now());
    if (mapped.kind === "ignored") return json(200, { accepted: 0, duplicates: 0, ignored: mapped.reason });
    const event = IngestEvent.safeParse(mapped.event);
    if (!event.success) return json(400, { error: "This alarm could not be read.", issues: issues(event.error) });
    if (oversized([event.data]).length > 0) return fail(400, "This alarm is larger than 120 KB.");
    return json(200, await enqueue([event.data], key, env));
  }

  async function handleEvents(value: unknown, key: IngestKeyRecord, env: Env): Promise<Response> {
    if (value === undefined) return fail(400, 'Body is empty. Send {"events": [...]}.');
    const count = (value as { events?: unknown } | null)?.events;
    if (Array.isArray(count) && count.length > Limits.maxBatch) {
      return fail(413, `Too many events in one request (${count.length}). Send at most ${Limits.maxBatch}.`);
    }
    const parsed = IngestBatch.safeParse(value);
    if (!parsed.success) return json(400, { error: "Some events are not valid.", issues: issues(parsed.error) });
    const big = oversized(parsed.data.events);
    if (big.length > 0) {
      return json(400, {
        error: "Some events are too large. Shorten the stack or send fewer tags.",
        issues: big.slice(0, 50).map((i) => ({ path: `events.${i}`, message: "event is larger than 120 KB" })),
      });
    }
    return json(202, await enqueue(parsed.data.events, key, env));
  }

  async function handleHeartbeat(value: unknown, url: URL, key: IngestKeyRecord, env: Env): Promise<Response> {
    const parsed = HeartbeatBody.safeParse(value ?? {});
    if (!parsed.success) return json(400, { error: "Heartbeat is not valid.", issues: issues(parsed.error) });
    const service = parsed.data.service ?? url.searchParams.get("service") ?? undefined;
    if (!service) return fail(400, 'Say which service is alive: {"service": "web"} or ?service=web.');
    const event = IngestEvent.safeParse({
      v: 1,
      id: parsed.data.id ?? `hb_${deps.randomId()}`,
      type: "heartbeat",
      ts: parsed.data.ts ?? deps.now(),
      service,
      env: parsed.data.env ?? url.searchParams.get("env") ?? undefined,
      release: parsed.data.release,
    });
    if (!event.success) return json(400, { error: "Heartbeat is not valid.", issues: issues(event.error) });
    return json(202, await enqueue([event.data], key, env));
  }

  /** A scheduled job reporting a run. Empty body = it ran fine. */
  async function handleCheckIn(
    rawSlug: string,
    value: unknown,
    url: URL,
    key: IngestKeyRecord,
    env: Env,
  ): Promise<Response> {
    const slug = CheckInSlug.safeParse(rawSlug);
    if (!slug.success) {
      return fail(400, "Name the job with 1-64 letters, digits, '.', '_' or '-': /v1/checkins/nightly-backup.");
    }
    const parsed = CheckInBody.safeParse(value ?? {});
    if (!parsed.success) return json(400, { error: "Check-in is not valid.", issues: issues(parsed.error) });
    const b = parsed.data;
    const event = IngestEvent.safeParse({
      v: 1,
      id: b.id ?? `ci_${deps.randomId()}`,
      type: "checkin",
      ts: deps.now(),
      service: "checkin",
      env: b.env ?? url.searchParams.get("env") ?? undefined,
      checkin: {
        slug: slug.data,
        status: b.status,
        ...(b.durationMs !== undefined ? { durationMs: b.durationMs } : {}),
        ...(b.message !== undefined ? { message: b.message } : {}),
        ...(b.schedule !== undefined ? { schedule: b.schedule } : {}),
      },
    });
    if (!event.success) return json(400, { error: "Check-in is not valid.", issues: issues(event.error) });
    return json(202, await enqueue([event.data], key, env));
  }

  async function handleOtlp(
    kind: "logs" | "traces",
    value: unknown,
    key: IngestKeyRecord,
    env: Env,
  ): Promise<Response> {
    let mapped: IngestEvent[];
    if (kind === "logs") {
      const parsed = OtlpLogsRequest.safeParse(value ?? {});
      if (!parsed.success) return json(400, { error: "Not an OTLP logs request.", issues: issues(parsed.error) });
      mapped = await mapLogs(parsed.data, deps.now);
    } else {
      const parsed = OtlpTracesRequest.safeParse(value ?? {});
      if (!parsed.success) return json(400, { error: "Not an OTLP traces request.", issues: issues(parsed.error) });
      mapped = await mapTraces(parsed.data, deps.now);
    }
    const valid: IngestEvent[] = [];
    for (const e of mapped) {
      const r = IngestEvent.safeParse(e);
      if (r.success) valid.push(r.data);
    }
    const tooBig = new Set(oversized(valid));
    const events = valid.filter((_, i) => !tooBig.has(i));
    const rejected = mapped.length - events.length;
    if (events.length > 0) await enqueue(events, key, env);
    // OTLP/HTTP: success is 200 with an Export*ServiceResponse; partialSuccess reports drops.
    if (rejected === 0) return json(200, {});
    const field = kind === "logs" ? "rejectedLogRecords" : "rejectedSpans";
    return json(200, {
      partialSuccess: { [field]: rejected, errorMessage: `${rejected} error record(s) could not be mapped.` },
    });
  }

  return {
    async fetch(req: Request, env: Env): Promise<Response> {
      try {
        return await handle(req, env);
      } catch (err) {
        if (err instanceof QueueUnavailable) {
          console.error(JSON.stringify({ msg: "ingest.queue_unavailable", sent: err.sent, failed: err.failed }));
          return fail(503, "Could not save events right now. Retry with the same ids; nothing is counted twice.", {
            "retry-after": String(RETRY_AFTER_QUEUE_S),
          });
        }
        const name = err instanceof KeyRecordCorrupt ? "ingest.key_record_corrupt" : "ingest.unhandled";
        console.error(JSON.stringify({ msg: name, error: err instanceof Error ? err.message : String(err) }));
        return fail(500, "Something went wrong on our side. Retry; events with the same id are not counted twice.");
      }
    },
  };
}
