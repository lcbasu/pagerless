import {
  CheckInBody,
  CheckInSlug,
  clientKeyEvent,
  HookSource,
  Ingest,
  IngestBatch,
  IngestEvent,
  type IngestKeyRecord,
  keyKind,
} from "@pagerless/schema";
import { z } from "zod";
import { type Accepted, acceptEvents, oversized, QueueUnavailable } from "./accept.js";
import { createKeyResolver, KeyRecordCorrupt, type KeyResolver, parseBasicKey, parseBearer } from "./auth.js";
import { decodeUtf8, mediaKind, readBytes } from "./body.js";
import { mapNotification, rulesFromQuery } from "./cloudwatch.js";
import type { Env } from "./env.js";
import { createGoogleOidcVerifier, looksLikeJwt } from "./hooks/gcp.js";
import { HOOKS } from "./hooks/index.js";
import { Limits } from "./limits.js";
import { Lru } from "./lru.js";
import { mapLogs, mapMetrics, mapTraces, OtlpLogsRequest, OtlpMetricsRequest, OtlpTracesRequest } from "./otlp.js";
import {
  decodeLogsRequest,
  decodeMetricsRequest,
  decodeTracesRequest,
  encodeExportResponse,
  ProtoError,
} from "./proto.js";
import { bindingLimiter, type Limiter, tokenBucketLimiter } from "./ratelimit.js";
import { createSnsVerifier, isAwsSubscribeUrl, SnsEnvelope } from "./sns.js";

export type Deps = {
  now: () => number;
  randomId: () => string;
  /** Overrides limiter selection (tests). Default: RATE_LIMIT binding, else token bucket. */
  limiter?: (env: Env) => Limiter;
  /** Outbound HTTP for SNS (signing certificates, SubscribeURL) and Google's OIDC keys. Default: global fetch. */
  fetch?: typeof fetch;
};

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, content-encoding, x-pagerless-key",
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
type OtlpKind = "logs" | "traces" | "metrics";
type Route = "events" | OtlpKind | "heartbeat" | "sns" | "checkin" | "hook";
const ROUTES: Record<string, Exclude<Route, "checkin" | "hook">> = {
  [Ingest.eventsPath]: "events",
  [Ingest.awsSnsPath]: "sns",
  [Ingest.otlpLogsPath]: "logs",
  [Ingest.otlpTracesPath]: "traces",
  [Ingest.otlpMetricsPath]: "metrics",
  [Ingest.heartbeatPath]: "heartbeat",
};
const isOtlp = (r: Route): r is OtlpKind => r === "logs" || r === "traces" || r === "metrics";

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

/**
 * "/v1/hooks/grafana/plk_…" → { source: "grafana", key: "plk_…" }. The key segment is optional
 * (it may come in a header). `source` is null for an unknown tool.
 */
function hookOf(pathname: string): { source: HookSource | null; raw: string; key: string | null } | null {
  const prefix = `${Ingest.hooksPath}/`;
  if (!pathname.startsWith(prefix)) return null;
  const parts = pathname.slice(prefix.length).split("/");
  if (parts.length > 2 || !parts[0]) return { source: null, raw: parts[0] ?? "", key: null };
  const source = HookSource.safeParse(parts[0].toLowerCase());
  let key: string | null = null;
  if (parts[1]) {
    try {
      key = decodeURIComponent(parts[1]);
    } catch {
      key = null;
    }
  }
  return { source: source.success ? source.data : null, raw: parts[0], key };
}

function formFields(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(text)) out[k] = v;
  return out;
}

const REJECTED_FIELD: Record<OtlpKind, string> = {
  logs: "rejectedLogRecords",
  traces: "rejectedSpans",
  metrics: "rejectedDataPoints",
};

export function createIngest(deps: Deps) {
  const seen = new Lru<true>({ max: Limits.dedupeMax });
  // Bindings are stable per isolate; WeakMaps keep one resolver/limiter per binding object.
  const resolvers = new WeakMap<KVNamespace, KeyResolver>();
  const limiters = new WeakMap<Env, Limiter>();
  let fallbackLimiter: Limiter | undefined;
  const outbound = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const verifySns = createSnsVerifier({ fetch: outbound, now: deps.now });
  const verifyGoogle = createGoogleOidcVerifier({ fetch: outbound, now: deps.now });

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
    const hook = hookOf(url.pathname);
    if (hook && hook.source === null) {
      return fail(
        404,
        `Pagerless does not know the tool "${hook.raw.slice(0, 40)}". Use one of: ${HookSource.options.join(", ")}.`,
      );
    }
    const route: Route | undefined = slug !== null ? "checkin" : hook ? "hook" : ROUTES[url.pathname];
    if (route === undefined)
      return fail(
        404,
        "Not found. Ingest accepts POST /v1/events, /v1/otlp/v1/{logs,traces,metrics}, /v1/heartbeat, /v1/checkins/<job>, /v1/aws/sns and /v1/hooks/<tool>/<key>.",
      );
    if (req.method !== "POST") return fail(405, "Use POST.", { allow: "POST, OPTIONS" });

    // Auth. Keys are write-only: nothing below reads data back to the caller.
    // SNS and most alert tools cannot set headers: their URL carries the key (path, basic auth or ?key=).
    const sns = route === "sns";
    const authHeader = req.headers.get("authorization");
    const bearer = parseBearer(authHeader);
    const rawKey = hook
      ? (hook.key ??
        req.headers.get("x-pagerless-key") ??
        (bearer !== null && !looksLikeJwt(bearer) ? bearer : null) ??
        parseBasicKey(authHeader) ??
        url.searchParams.get("key"))
      : sns
        ? (parseBasicKey(authHeader) ?? bearer ?? url.searchParams.get("key"))
        : bearer;
    const challenge = sns ? 'Basic realm="pagerless"' : "Bearer";
    if (rawKey === null || rawKey === "") {
      return fail(
        401,
        sns
          ? "Missing ingest key. Put it in the subscription URL: https://pagerless:<key>@events.pagerless.dev/v1/aws/sns."
          : hook
            ? `Missing ingest key. Paste the URL from Setup: ${Ingest.baseUrl}${Ingest.hooksPath}/${hook.source}/<key>.`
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

    // A client key lives inside apps on people's devices: events only, and the limit is per device
    // (its network address), so one noisy phone can't use up the whole app's allowance.
    const client = keyKind(auth.record) === "client";
    if (client && route !== "events") {
      return fail(
        403,
        `This is a client key (for apps on people's devices). It only sends errors and events to ${Ingest.eventsPath}. Use a server key here.`,
      );
    }
    const limitKey = client ? `${auth.keyHash}:${req.headers.get("cf-connecting-ip") ?? "unknown"}` : auth.keyHash;
    if (!(await limiterFor(env)(limitKey))) {
      return fail(429, `Too many requests for this key. Retry after ${RETRY_AFTER_RATE_S} seconds.`, {
        "retry-after": String(RETRY_AFTER_RATE_S),
      });
    }

    const media = mediaKind(req.headers.get("content-type"));
    if (media === "protobuf" && !isOtlp(route)) {
      return fail(415, "Protobuf is accepted only on the OTLP paths. Send JSON here.");
    }
    const bytes = await readBytes(req, Limits.maxBodyBytes);
    if (!bytes.ok) return fail(bytes.status, bytes.error);
    if (media === "protobuf" && isOtlp(route)) return handleOtlpProto(route, bytes.bytes, auth.record, env);
    const body = decodeUtf8(bytes.bytes);
    if (!body.ok) return fail(body.status, body.error);
    let parsedJson = parseJson(body.text);
    // Some alert tools (UptimeRobot, older ones) post form fields.
    if (!parsedJson.ok && route === "hook" && media === "form") parsedJson = { ok: true, value: formFields(body.text) };
    if (!parsedJson.ok) return fail(400, "Body is not valid JSON.");

    switch (route) {
      case "hook":
        // hookOf returned a known source to get here.
        return handleHook(hook?.source ?? "generic", body.text, parsedJson.value, req, url, rawKey, auth.record, env);
      case "events":
        return handleEvents(parsedJson.value, auth.record, env);
      case "heartbeat":
        return handleHeartbeat(parsedJson.value, url, auth.record, env);
      case "checkin":
        return handleCheckIn(slug ?? "", parsedJson.value, url, auth.record, env);
      case "logs":
      case "traces":
      case "metrics":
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
        ok = (await outbound(m.SubscribeURL, { redirect: "manual" })).ok;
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
    let events = parsed.data.events;
    if (keyKind(key) === "client") {
      const checked = events.map(clientKeyEvent);
      const refused = checked.flatMap((r, i) => (r.ok ? [] : [{ path: `events.${i}.type`, message: r.reason }]));
      if (refused.length > 0) {
        return json(400, { error: "Some events can't be sent with a client key.", issues: refused.slice(0, 50) });
      }
      events = checked.flatMap((r) => (r.ok ? [r.event] : []));
    }
    const big = oversized(events);
    if (big.length > 0) {
      return json(400, {
        error: "Some events are too large. Shorten the stack or send fewer tags.",
        issues: big.slice(0, 50).map((i) => ({ path: `events.${i}`, message: "event is larger than 120 KB" })),
      });
    }
    return json(202, await enqueue(events, key, env));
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

  /**
   * An alert from another monitoring tool. Order: loudness rules, the tool's signature (or Google's
   * OIDC token), then mapping. Tools retry on non-2xx, so a message we choose to ignore gets 200.
   */
  async function handleHook(
    source: HookSource,
    raw: string,
    value: unknown,
    req: Request,
    url: URL,
    rawKey: string,
    key: IngestKeyRecord,
    env: Env,
  ): Promise<Response> {
    const rules = rulesFromQuery(url.searchParams);
    if (!rules.success) return json(400, { error: "The URL has a bad loudness rule.", issues: issues(rules.error) });
    const now = deps.now();
    const secrets = { saved: key.hookSecrets?.[source], key: rawKey };

    if (source === "gcp") {
      const bearer = parseBearer(req.headers.get("authorization"));
      if (bearer !== null && looksLikeJwt(bearer)) {
        let verdict: Awaited<ReturnType<typeof verifyGoogle>>;
        try {
          verdict = await verifyGoogle(bearer, url);
        } catch (err) {
          console.error(
            JSON.stringify({
              msg: "ingest.hook_oidc_unavailable",
              error: err instanceof Error ? err.message : String(err),
            }),
          );
          return fail(503, "Could not check Google's signature right now. Pub/Sub will retry.", {
            "retry-after": "30",
          });
        }
        if (!verdict.ok) return unsigned(source, verdict.reason, key);
      }
    }
    const adapter = HOOKS[source];
    if (adapter.verify) {
      const verdict = await adapter.verify({ headers: req.headers, raw, now }, secrets);
      if (!verdict.ok) return unsigned(source, verdict.reason, key, verdict.configFault === true);
    }

    const result = await adapter.map({ body: value, headers: req.headers, url, now, rules: rules.data });
    if (result.kind === "invalid")
      return json(400, { error: result.error, ...(result.issues ? { issues: result.issues } : {}) });
    if (result.kind === "ignored") return json(200, { accepted: 0, duplicates: 0, ignored: result.reason });
    const events: IngestEvent[] = [];
    for (const [i, e] of result.events.entries()) {
      const r = IngestEvent.safeParse(e);
      // Our mapping made it: a failure here is our bug, never the tool's. Say so, loudly.
      if (!r.success) {
        console.error(JSON.stringify({ msg: "ingest.hook_unmappable", source, index: i, issues: issues(r.error) }));
        return json(400, { error: "This alert could not be read.", issues: issues(r.error, `alerts.${i}.`) });
      }
      events.push(r.data);
    }
    if (oversized(events).length > 0) return fail(400, "This alert is larger than 120 KB.");
    return json(200, await enqueue(events, key, env));
  }

  function unsigned(source: HookSource, reason: string, key: IngestKeyRecord, configFault = false): Response {
    // A key with no signing secret saved is a setup that never finished, not an
    // attack: log it under its own name so it is visible in the logs instead of
    // looking like a stream of forged deliveries.
    console.error(
      JSON.stringify({
        msg: configFault ? "ingest.hook_misconfigured" : "ingest.hook_unverified",
        source,
        reason,
        projectId: key.projectId,
      }),
    );
    return fail(
      403,
      configFault
        ? `Pagerless has no signing secret saved for ${source} on this key, so it cannot check this delivery. Save ${source}'s signing secret in Settings, Ingest keys, and let it retry.`
        : "This message is not signed with the secret saved for this tool, so it was not accepted.",
    );
  }

  async function mapOtlp(
    kind: OtlpKind,
    value: unknown,
  ): Promise<{ ok: true; mapped: IngestEvent[] } | { ok: false; response: Response }> {
    const bad = (what: string, err: z.ZodError) => ({
      ok: false as const,
      response: json(400, { error: `Not an OTLP ${what} request.`, issues: issues(err) }),
    });
    if (kind === "logs") {
      const parsed = OtlpLogsRequest.safeParse(value ?? {});
      return parsed.success ? { ok: true, mapped: await mapLogs(parsed.data, deps.now) } : bad("logs", parsed.error);
    }
    if (kind === "traces") {
      const parsed = OtlpTracesRequest.safeParse(value ?? {});
      return parsed.success
        ? { ok: true, mapped: await mapTraces(parsed.data, deps.now) }
        : bad("traces", parsed.error);
    }
    const parsed = OtlpMetricsRequest.safeParse(value ?? {});
    if (!parsed.success) return bad("metrics", parsed.error);
    const m = await mapMetrics(parsed.data, deps.now);
    if (m.skippedCumulative > 0) {
      console.log(JSON.stringify({ msg: "ingest.otlp_cumulative_skipped", points: m.skippedCumulative }));
    }
    return { ok: true, mapped: m.events };
  }

  /** Validates, enqueues, and returns how many mapped records were rejected. */
  async function acceptOtlp(mapped: IngestEvent[], key: IngestKeyRecord, env: Env): Promise<number> {
    const valid: IngestEvent[] = [];
    for (const e of mapped) {
      const r = IngestEvent.safeParse(e);
      if (r.success) valid.push(r.data);
    }
    const tooBig = new Set(oversized(valid));
    const events = valid.filter((_, i) => !tooBig.has(i));
    if (events.length > 0) await enqueue(events, key, env);
    return mapped.length - events.length;
  }

  async function handleOtlp(kind: OtlpKind, value: unknown, key: IngestKeyRecord, env: Env): Promise<Response> {
    const m = await mapOtlp(kind, value);
    if (!m.ok) return m.response;
    const rejected = await acceptOtlp(m.mapped, key, env);
    // OTLP/HTTP: success is 200 with an Export*ServiceResponse; partialSuccess reports drops.
    if (rejected === 0) return json(200, {});
    return json(200, {
      partialSuccess: { [REJECTED_FIELD[kind]]: rejected, errorMessage: `${rejected} record(s) could not be mapped.` },
    });
  }

  /** OTLP/HTTP protobuf: decoded to the JSON shape, mapped the same way, answered in protobuf. */
  async function handleOtlpProto(kind: OtlpKind, bytes: Uint8Array, key: IngestKeyRecord, env: Env): Promise<Response> {
    let value: unknown;
    try {
      value =
        kind === "logs"
          ? decodeLogsRequest(bytes)
          : kind === "traces"
            ? decodeTracesRequest(bytes)
            : decodeMetricsRequest(bytes);
    } catch (err) {
      if (!(err instanceof ProtoError)) throw err;
      return fail(400, `Not a valid OTLP ${kind} protobuf message (${err.message}).`);
    }
    const m = await mapOtlp(kind, value);
    if (!m.ok) return m.response;
    const rejected = await acceptOtlp(m.mapped, key, env);
    return new Response(encodeExportResponse(rejected, `${rejected} record(s) could not be mapped.`), {
      status: 200,
      headers: { "content-type": "application/x-protobuf", ...CORS },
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
