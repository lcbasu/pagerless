import { IngestEvent } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import {
  anyValue,
  clip,
  mapLogs,
  mapTraces,
  nanosToMs,
  OtlpLogsRequest,
  OtlpTracesRequest,
  stackSignature,
} from "./otlp.js";

const now = () => 1_700_000_000_000;
const s = (v: string) => ({ stringValue: v });
const attr = (key: string, value: unknown) => ({ key, value });

function logsReq(records: unknown[], resource: unknown[] = [attr("service.name", s("shop"))]) {
  return OtlpLogsRequest.parse({
    resourceLogs: [{ resource: { attributes: resource }, scopeLogs: [{ logRecords: records }] }],
  });
}

function tracesReq(spans: unknown[], resource: unknown[] = [attr("service.name", s("api"))]) {
  return OtlpTracesRequest.parse({ resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ spans }] }] });
}

describe("anyValue", () => {
  it("converts every OTLP AnyValue kind", () => {
    expect(anyValue(s("a"))).toBe("a");
    expect(anyValue({ intValue: "42" })).toBe(42);
    expect(anyValue({ intValue: 7 })).toBe(7);
    expect(anyValue({ boolValue: false })).toBe(false);
    expect(anyValue({ doubleValue: 1.5 })).toBe(1.5);
    expect(anyValue({ arrayValue: { values: [s("x"), { intValue: "1" }] } })).toEqual(["x", 1]);
    expect(anyValue({ kvlistValue: { values: [attr("k", s("v"))] } })).toEqual({ k: "v" });
    expect(anyValue({})).toBeUndefined();
    expect(anyValue(null)).toBeUndefined();
  });
});

describe("helpers", () => {
  it("nanosToMs handles strings beyond 2^53 and rejects junk", () => {
    expect(nanosToMs("1760000000123456789")).toBe(1760000000123);
    expect(nanosToMs(1_760_000_000_123_000_000)).toBe(1760000000123);
    expect(nanosToMs("0")).toBeUndefined();
    expect(nanosToMs("abc")).toBeUndefined();
    expect(nanosToMs(undefined)).toBeUndefined();
  });

  it("clip never splits a surrogate pair", () => {
    expect(clip("ab😀", 3)).toBe("ab");
    expect(clip("abc", 5)).toBe("abc");
  });

  it("stackSignature ignores line and column numbers", () => {
    const a = "TypeError: x\n    at pay (/app/pay.js:10:5)\n    at run (/app/run.js:3:1)";
    const b = "TypeError: x\n    at pay (/app/pay.js:12:9)\n    at run (/app/run.js:4:2)";
    expect(stackSignature(a)).toBe(stackSignature(b));
    expect(stackSignature(undefined)).toBe("");
  });
});

describe("mapLogs", () => {
  it("keeps only severity >= ERROR (17), using severityText when the number is unset", async () => {
    const events = await mapLogs(
      logsReq([
        { severityNumber: 13, body: s("warn") },
        { severityNumber: 17, body: s("error") },
        { severityNumber: 21, body: s("fatal") },
        { severityText: "error", body: s("text only") },
        { severityText: "info", body: s("info text") },
        { body: s("no severity") },
      ]),
      now,
    );
    expect(events.map((e) => e.error?.message)).toEqual(["error", "fatal", "text only"]);
  });

  it("maps resource, exception attributes, route and status, and the result is a valid IngestEvent", async () => {
    const [e] = await mapLogs(
      logsReq(
        [
          {
            timeUnixNano: "1700000000500000000",
            severityNumber: 17,
            severityText: "ERROR",
            body: s("ignored when exception.message is set"),
            traceId: "abc",
            spanId: "def",
            attributes: [
              attr("exception.type", s("StripeCardError")),
              attr("exception.message", s("card declined")),
              attr("exception.stacktrace", s("at pay (/a.js:1:1)")),
              attr("http.route", s("/checkout")),
              attr("http.response.status_code", { intValue: "502" }),
            ],
          },
        ],
        [
          attr("service.name", s("shop")),
          attr("deployment.environment.name", s("staging")),
          attr("service.version", s("v2")),
        ],
      ),
      now,
    );
    expect(e).toBeDefined();
    expect(IngestEvent.parse(e)).toEqual(e);
    expect(e).toMatchObject({
      type: "error",
      ts: 1700000000500,
      service: "shop",
      env: "staging",
      release: "v2",
      route: "/checkout",
      status: 502,
      error: { type: "StripeCardError", message: "card declined", stack: "at pay (/a.js:1:1)" },
      tags: { "otel.source": "logs", trace_id: "abc", span_id: "def" },
    });
    expect(e?.id).toMatch(/^otel_[0-9a-f]{40}$/);
    expect(e?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("defaults: unknown_service, production, now() when no timestamp, severityText as type", async () => {
    const [e] = await mapLogs(
      logsReq([{ severityText: "FATAL", body: { kvlistValue: { values: [attr("a", s("b"))] } } }], []),
      now,
    );
    expect(e).toMatchObject({
      service: "unknown_service",
      env: "production",
      ts: now(),
      error: { type: "FATAL", message: '{"a":"b"}' },
    });
  });

  it("falls back to legacy deployment.environment", async () => {
    const [e] = await mapLogs(
      logsReq([{ severityNumber: 17 }], [attr("service.name", s("x")), attr("deployment.environment", s("dev"))]),
      now,
    );
    expect(e?.env).toBe("dev");
  });

  it("clips oversized fields instead of rejecting them", async () => {
    const [e] = await mapLogs(
      logsReq(
        [
          {
            severityNumber: 17,
            body: s("m".repeat(5000)),
            attributes: [attr("exception.stacktrace", s("s".repeat(20000)))],
          },
        ],
        [attr("service.name", s("x".repeat(300)))],
      ),
      now,
    );
    expect(e?.error?.message.length).toBe(2000);
    expect(e?.error?.stack?.length).toBe(16000);
    expect(e?.service.length).toBe(100);
    expect(IngestEvent.safeParse(e).success).toBe(true);
  });

  it("ids are stable for the same record and differ for different records", async () => {
    const rec = { timeUnixNano: "1", severityNumber: 17, body: s("a") };
    const [a] = await mapLogs(logsReq([rec]), now);
    const [b] = await mapLogs(logsReq([rec]), now);
    const [c] = await mapLogs(logsReq([{ ...rec, timeUnixNano: "2" }]), now);
    expect(a?.id).toBe(b?.id);
    expect(a?.id).not.toBe(c?.id);
  });

  it("same error at different lines shares a fingerprint", async () => {
    const mk = (line: number) => ({
      severityNumber: 17,
      timeUnixNano: String(line),
      attributes: [attr("exception.type", s("E")), attr("exception.stacktrace", s(`at f (/a.js:${line}:1)`))],
    });
    const [a, b] = await mapLogs(logsReq([mk(1), mk(2)]), now);
    expect(a?.fingerprint).toBe(b?.fingerprint);
    expect(a?.id).not.toBe(b?.id);
  });
});

describe("mapTraces", () => {
  it("maps each exception event; non-exception events are ignored", async () => {
    const events = await mapTraces(
      tracesReq([
        {
          traceId: "t1",
          spanId: "s1",
          name: "GET /cart",
          attributes: [attr("http.route", s("/cart"))],
          events: [
            { name: "log", timeUnixNano: "1700000000000000000" },
            { name: "exception", timeUnixNano: "1700000000001000000", attributes: [attr("exception.type", s("A"))] },
            { name: "exception", timeUnixNano: "1700000000002000000", attributes: [attr("exception.type", s("B"))] },
          ],
        },
      ]),
      now,
    );
    expect(events.map((e) => e.error?.type)).toEqual(["A", "B"]);
    expect(events[0]).toMatchObject({
      service: "api",
      route: "/cart",
      ts: 1700000000001,
      error: { message: "GET /cart" },
    });
    expect(events[0]?.id).not.toBe(events[1]?.id);
  });

  it("a SERVER span that answered 5xx without an exception event becomes an error (floor signal)", async () => {
    const events = await mapTraces(
      tracesReq([
        {
          traceId: "t",
          spanId: "s",
          kind: 2,
          endTimeUnixNano: "1700000000009000000",
          attributes: [
            attr("http.route", s("/pay")),
            attr("http.request.method", s("POST")),
            attr("http.response.status_code", { intValue: 503 }),
          ],
        },
        { kind: "SPAN_KIND_SERVER", attributes: [attr("http.status_code", { intValue: "500" })], name: "legacy" },
        { kind: 3, attributes: [attr("http.response.status_code", { intValue: 503 })] }, // CLIENT: not ours
        { kind: 2, attributes: [attr("http.response.status_code", { intValue: 404 })] },
      ]),
      now,
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      status: 503,
      route: "/pay",
      ts: 1700000000009,
      error: { type: "HTTP 503", message: "POST /pay answered 503" },
    });
    expect(events[1]).toMatchObject({ status: 500, error: { type: "HTTP 500", message: "legacy answered 500" } });
    for (const e of events) expect(IngestEvent.safeParse(e).success).toBe(true);
  });

  it("does not double count a 5xx span that already has an exception event", async () => {
    const events = await mapTraces(
      tracesReq([
        {
          kind: 2,
          attributes: [attr("http.response.status_code", { intValue: 500 })],
          events: [{ name: "exception", attributes: [attr("exception.type", s("E"))] }],
        },
      ]),
      now,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe(500);
  });
});
