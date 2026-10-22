import type { IngestEvent } from "@pagerless/schema";
import { z } from "zod";

/**
 * OTLP/HTTP JSON → IngestEvent. Only the fields we read are validated; unknown fields pass.
 * Spec: https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding (int64 may be a string,
 * enums are integers, trace/span ids are hex).
 *
 * Mapped as type "error":
 * - logs: records with severityNumber >= 17 (ERROR..FATAL4), or, when severityNumber is unset, a
 *   severityText of ERROR/FATAL/CRITICAL/ALERT/EMERGENCY/SEVERE.
 * - traces: span events named "exception"; plus SERVER spans that answered 5xx without an
 *   exception event (a floor signal, so it must not be dropped).
 * Everything else is ignored, not rejected.
 */

const Attr = z.object({ key: z.string(), value: z.unknown().optional() });
const Attrs = z.array(Attr).optional();
const Nano = z.union([z.string(), z.number()]).optional();
const Resource = z.object({ attributes: Attrs }).optional();
const Scope = z.object({ name: z.string().optional() }).optional();

const LogRecord = z.object({
  timeUnixNano: Nano,
  observedTimeUnixNano: Nano,
  severityNumber: z.number().int().optional(),
  severityText: z.string().optional(),
  body: z.unknown().optional(),
  attributes: Attrs,
  traceId: z.string().optional(),
  spanId: z.string().optional(),
});

export const OtlpLogsRequest = z.object({
  resourceLogs: z
    .array(
      z.object({
        resource: Resource,
        scopeLogs: z.array(z.object({ scope: Scope, logRecords: z.array(LogRecord).optional() })).optional(),
      }),
    )
    .optional(),
});
export type OtlpLogsRequest = z.infer<typeof OtlpLogsRequest>;

const SpanEvent = z.object({ timeUnixNano: Nano, name: z.string().optional(), attributes: Attrs });
const Span = z.object({
  traceId: z.string().optional(),
  spanId: z.string().optional(),
  name: z.string().optional(),
  kind: z.union([z.number().int(), z.string()]).optional(),
  startTimeUnixNano: Nano,
  endTimeUnixNano: Nano,
  attributes: Attrs,
  events: z.array(SpanEvent).optional(),
});

export const OtlpTracesRequest = z.object({
  resourceSpans: z
    .array(
      z.object({
        resource: Resource,
        scopeSpans: z.array(z.object({ scope: Scope, spans: z.array(Span).optional() })).optional(),
      }),
    )
    .optional(),
});
export type OtlpTracesRequest = z.infer<typeof OtlpTracesRequest>;

type Attribute = z.infer<typeof Attr>;
type AttrMap = Map<string, unknown>;

const SEVERITY_ERROR = 17;
const ERROR_TEXTS = new Set(["ERROR", "FATAL", "CRITICAL", "ALERT", "EMERGENCY", "SEVERE"]);
const SPAN_KIND_SERVER = 2;

/** Converts an OTLP AnyValue to a plain JS value. Unknown shapes become undefined. */
export function anyValue(v: unknown, depth = 0): unknown {
  if (v === null || typeof v !== "object" || depth > 8) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.stringValue === "string") return o.stringValue;
  if (typeof o.boolValue === "boolean") return o.boolValue;
  if (typeof o.intValue === "number") return o.intValue;
  if (typeof o.intValue === "string" && /^-?\d+$/.test(o.intValue)) return Number(o.intValue);
  if (typeof o.doubleValue === "number") return o.doubleValue;
  if (typeof o.bytesValue === "string") return o.bytesValue;
  const arr = o.arrayValue as { values?: unknown } | undefined;
  if (arr && Array.isArray(arr.values)) return arr.values.map((x) => anyValue(x, depth + 1));
  const kv = o.kvlistValue as { values?: unknown } | undefined;
  if (kv && Array.isArray(kv.values)) {
    const out: Record<string, unknown> = {};
    for (const item of kv.values) {
      const parsed = Attr.safeParse(item);
      if (parsed.success) out[parsed.data.key] = anyValue(parsed.data.value, depth + 1);
    }
    return out;
  }
  return undefined;
}

function attrMap(...lists: Array<Attribute[] | undefined>): AttrMap {
  const m: AttrMap = new Map();
  for (const list of lists) for (const a of list ?? []) m.set(a.key, anyValue(a.value));
  return m;
}

function str(m: AttrMap, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = m.get(k);
    if (typeof v === "string" && v !== "") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
  }
  return undefined;
}

function int(m: AttrMap, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const v = m.get(k);
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n === "number" && Number.isInteger(n)) return n;
  }
  return undefined;
}

/** Truncates to `max` UTF-16 units without splitting a surrogate pair. */
export function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.charCodeAt(max - 1);
  return s.slice(0, cut >= 0xd800 && cut <= 0xdbff ? max - 1 : max);
}

/** Unix nanos (string or number) → epoch ms, or undefined when unset/zero/invalid. */
export function nanosToMs(n: string | number | undefined): number | undefined {
  if (n === undefined) return undefined;
  try {
    const ns = typeof n === "string" ? BigInt(n) : BigInt(Math.trunc(n));
    const ms = Number(ns / 1_000_000n);
    return ms > 0 ? ms : undefined;
  } catch {
    return undefined;
  }
}

function bodyText(v: unknown): string {
  const plain = anyValue(v);
  if (plain === undefined) return "";
  return typeof plain === "string" ? plain : JSON.stringify(plain);
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  let hex = "";
  for (const b of new Uint8Array(d)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/** Top stack frames with line/column numbers removed, so a redeploy that shifts lines groups together. */
export function stackSignature(stack: string | undefined): string {
  if (!stack) return "";
  return stack
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^at\s|^File\s|\.\w+:\d+/.test(l))
    .slice(0, 5)
    .map((l) => l.replace(/:\d+(:\d+)?/g, "").replace(/line \d+/g, "line"))
    .join("\n");
}

type ErrorDraft = {
  source: "logs" | "traces";
  /** Fields that make the same record map to the same id on retry. */
  identity: unknown[];
  ts: number;
  resource: AttrMap;
  errorType: string;
  message: string;
  stack: string | undefined;
  route: string | undefined;
  status: number | undefined;
  traceId: string | undefined;
  spanId: string | undefined;
  scope: string | undefined;
};

async function toEvent(d: ErrorDraft): Promise<IngestEvent> {
  const service = clip(str(d.resource, "service.name") ?? "unknown_service", 100);
  const env = clip(str(d.resource, "deployment.environment.name", "deployment.environment") ?? "production", 40);
  const release = str(d.resource, "service.version");
  const errorType = clip(d.errorType, 200);
  const route = d.route === undefined ? undefined : clip(d.route, 300);
  const id = `otel_${(await sha256Hex(JSON.stringify([d.source, service, ...d.identity]))).slice(0, 40)}`;
  const fingerprint = await sha256Hex(`${service}\n${errorType}\n${route ?? ""}\n${stackSignature(d.stack)}`);
  const tags: Record<string, string> = { "otel.source": d.source };
  if (d.traceId) tags.trace_id = clip(d.traceId, 256);
  if (d.spanId) tags.span_id = clip(d.spanId, 256);
  if (d.scope) tags["otel.scope"] = clip(d.scope, 256);
  const status = d.status !== undefined && d.status >= 100 && d.status <= 599 ? d.status : undefined;
  return {
    v: 1,
    id,
    type: "error",
    ts: d.ts,
    service,
    env,
    ...(release ? { release: clip(release, 100) } : {}),
    fingerprint,
    ...(route ? { route } : {}),
    count: 1,
    ...(status !== undefined ? { status } : {}),
    error: {
      type: errorType,
      message: clip(d.message, 2000),
      ...(d.stack ? { stack: clip(d.stack, 16000) } : {}),
    },
    tags,
  };
}

function isErrorSeverity(num: number | undefined, text: string | undefined): boolean {
  if (num !== undefined && num > 0) return num >= SEVERITY_ERROR;
  return text !== undefined && ERROR_TEXTS.has(text.trim().toUpperCase());
}

export async function mapLogs(req: OtlpLogsRequest, now: () => number): Promise<IngestEvent[]> {
  const out: IngestEvent[] = [];
  for (const rl of req.resourceLogs ?? []) {
    const resource = attrMap(rl.resource?.attributes);
    for (const sl of rl.scopeLogs ?? []) {
      for (const r of sl.logRecords ?? []) {
        if (!isErrorSeverity(r.severityNumber, r.severityText)) continue;
        const attrs = attrMap(r.attributes);
        const body = bodyText(r.body);
        const ts = nanosToMs(r.timeUnixNano) ?? nanosToMs(r.observedTimeUnixNano) ?? now();
        out.push(
          await toEvent({
            source: "logs",
            identity: [r.timeUnixNano ?? r.observedTimeUnixNano ?? null, r.traceId, r.spanId, body, r.attributes ?? []],
            ts,
            resource,
            errorType: str(attrs, "exception.type") ?? (r.severityText?.trim() || "Error"),
            message: str(attrs, "exception.message") ?? body,
            stack: str(attrs, "exception.stacktrace"),
            route: str(attrs, "http.route", "url.path"),
            status: int(attrs, "http.response.status_code", "http.status_code"),
            traceId: r.traceId,
            spanId: r.spanId,
            scope: sl.scope?.name,
          }),
        );
      }
    }
  }
  return out;
}

function isServer(kind: number | string | undefined): boolean {
  return kind === SPAN_KIND_SERVER || kind === "SPAN_KIND_SERVER";
}

export async function mapTraces(req: OtlpTracesRequest, now: () => number): Promise<IngestEvent[]> {
  const out: IngestEvent[] = [];
  for (const rs of req.resourceSpans ?? []) {
    const resource = attrMap(rs.resource?.attributes);
    for (const ss of rs.scopeSpans ?? []) {
      for (const span of ss.spans ?? []) {
        const spanAttrs = attrMap(span.attributes);
        const route = str(spanAttrs, "http.route", "url.path");
        const status = int(spanAttrs, "http.response.status_code", "http.status_code");
        const exceptions = (span.events ?? []).filter((e) => e.name === "exception");
        for (const [i, e] of exceptions.entries()) {
          const attrs = attrMap(e.attributes);
          out.push(
            await toEvent({
              source: "traces",
              identity: [span.traceId, span.spanId, i, e.timeUnixNano ?? null],
              ts: nanosToMs(e.timeUnixNano) ?? nanosToMs(span.endTimeUnixNano) ?? now(),
              resource,
              errorType: str(attrs, "exception.type") ?? "Error",
              message: str(attrs, "exception.message") ?? span.name ?? "",
              stack: str(attrs, "exception.stacktrace"),
              route,
              status,
              traceId: span.traceId,
              spanId: span.spanId,
              scope: ss.scope?.name,
            }),
          );
        }
        if (exceptions.length === 0 && isServer(span.kind) && status !== undefined && status >= 500) {
          const method = str(spanAttrs, "http.request.method", "http.method");
          const where = [method, route ?? span.name].filter(Boolean).join(" ");
          out.push(
            await toEvent({
              source: "traces",
              identity: [span.traceId, span.spanId, "5xx"],
              ts: nanosToMs(span.endTimeUnixNano) ?? nanosToMs(span.startTimeUnixNano) ?? now(),
              resource,
              errorType: `HTTP ${status}`,
              message: `${where || "A request"} answered ${status}`,
              stack: undefined,
              route,
              status,
              traceId: span.traceId,
              spanId: span.spanId,
              scope: ss.scope?.name,
            }),
          );
        }
      }
    }
  }
  return out;
}

// ───────────── metrics ─────────────

/**
 * OTLP metrics: only HTTP server request histograms are read (semantic conventions
 * http.server.request.duration, older http.server.duration). Each delta data point becomes one
 * request metric event (route + status + count), the same shape the SDKs send, so the 5xx-rate
 * and payment floors see the traffic. Cumulative points need state across exports; they are
 * accepted and skipped (set the exporter's temporality preference to delta).
 */
const Count = z.union([z.string(), z.number()]).optional();
const HistogramPoint = z.object({ attributes: Attrs, startTimeUnixNano: Nano, timeUnixNano: Nano, count: Count });
const Histogram = z
  .object({
    dataPoints: z.array(HistogramPoint).optional(),
    aggregationTemporality: z.union([z.number().int(), z.string()]).optional(),
  })
  .optional();
const Metric = z.object({ name: z.string().optional(), histogram: Histogram, exponentialHistogram: Histogram });

export const OtlpMetricsRequest = z.object({
  resourceMetrics: z
    .array(
      z.object({
        resource: Resource,
        scopeMetrics: z.array(z.object({ scope: Scope, metrics: z.array(Metric).optional() })).optional(),
      }),
    )
    .optional(),
});
export type OtlpMetricsRequest = z.infer<typeof OtlpMetricsRequest>;

const HTTP_SERVER_METRICS = new Set(["http.server.request.duration", "http.server.duration"]);
const TEMPORALITY_DELTA = 1;

function isDelta(t: number | string | undefined): boolean {
  return t === TEMPORALITY_DELTA || t === "AGGREGATION_TEMPORALITY_DELTA";
}

function countOf(c: string | number | undefined): number {
  const n = typeof c === "string" ? Number(c) : (c ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export type MappedMetrics = { events: IngestEvent[]; skippedCumulative: number };

export async function mapMetrics(req: OtlpMetricsRequest, now: () => number): Promise<MappedMetrics> {
  const events: IngestEvent[] = [];
  let skippedCumulative = 0;
  for (const rm of req.resourceMetrics ?? []) {
    const resource = attrMap(rm.resource?.attributes);
    const service = clip(str(resource, "service.name") ?? "unknown_service", 100);
    const env = clip(str(resource, "deployment.environment.name", "deployment.environment") ?? "production", 40);
    const release = str(resource, "service.version");
    for (const sm of rm.scopeMetrics ?? []) {
      for (const m of sm.metrics ?? []) {
        if (!m.name || !HTTP_SERVER_METRICS.has(m.name)) continue;
        const h = m.histogram ?? m.exponentialHistogram;
        if (!h) continue;
        if (!isDelta(h.aggregationTemporality)) {
          skippedCumulative += h.dataPoints?.length ?? 0;
          continue;
        }
        for (const p of h.dataPoints ?? []) {
          const count = countOf(p.count);
          const attrs = attrMap(p.attributes);
          const status = int(attrs, "http.response.status_code", "http.status_code");
          if (count === 0 || status === undefined || status < 100 || status > 599) continue;
          const route = str(attrs, "http.route");
          const identity = [service, m.name, p.startTimeUnixNano ?? null, p.timeUnixNano ?? null, p.attributes ?? []];
          const end = nanosToMs(p.timeUnixNano);
          const start = nanosToMs(p.startTimeUnixNano);
          const windowS = end !== undefined && start !== undefined ? Math.round((end - start) / 1000) : 0;
          events.push({
            v: 1,
            id: `otelm_${(await sha256Hex(JSON.stringify(identity))).slice(0, 40)}`,
            type: "metric",
            ts: end ?? now(),
            service,
            env,
            ...(release ? { release: clip(release, 100) } : {}),
            ...(route ? { route: clip(route, 300) } : {}),
            status,
            count,
            ...(windowS >= 1 && windowS <= 3600 ? { window_s: windowS } : {}),
            metric: { name: "http.server.requests", value: count },
          });
        }
      }
    }
  }
  return { events, skippedCumulative };
}
