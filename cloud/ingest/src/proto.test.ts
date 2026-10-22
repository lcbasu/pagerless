import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createIngest } from "./app.js";
import { mapLogs, mapMetrics, mapTraces, OtlpLogsRequest, OtlpMetricsRequest, OtlpTracesRequest } from "./otlp.js";
import {
  decodeLogsRequest,
  decodeMetricsRequest,
  decodeTracesRequest,
  encodeExportResponse,
  fields,
  ProtoError,
} from "./proto.js";
import { tokenBucketLimiter } from "./ratelimit.js";
import { FakeQueue, putKey } from "./testing.js";

// ───────────── a tiny protobuf writer, enough to build OTLP requests in tests ─────────────

type Part = number[];
const enc = new TextEncoder();

function varint(n: bigint | number): number[] {
  let v = BigInt(n);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}
const tag = (no: number, wire: number) => varint((no << 3) | wire);
const msg = (no: number, ...parts: Part[]): Part => {
  const body = parts.flat();
  return [...tag(no, 2), ...varint(body.length), ...body];
};
const string = (no: number, s: string): Part => {
  const b = [...enc.encode(s)];
  return [...tag(no, 2), ...varint(b.length), ...b];
};
const bytes = (no: number, hex: string): Part => {
  const b = hex.match(/../g)?.map((h) => Number.parseInt(h, 16)) ?? [];
  return [...tag(no, 2), ...varint(b.length), ...b];
};
const uint = (no: number, n: number | bigint): Part => [...tag(no, 0), ...varint(n)];
const fixed64 = (no: number, n: bigint): Part => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return [...tag(no, 1), ...b];
};
const double = (no: number, x: number): Part => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, x, true);
  return [...tag(no, 1), ...b];
};
const kv = (no: number, key: string, value: Part): Part => msg(no, string(1, key), msg(2, value));
const sv = (s: string): Part => string(1, s);
const pb = (...parts: Part[]) => new Uint8Array(parts.flat());

const T = 1_760_000_000_123_456_789n;
const resource = (service: string) =>
  msg(1, kv(1, "service.name", sv(service)), kv(1, "deployment.environment.name", sv("prod")));

// ExportLogsServiceRequest{ resource_logs[1]{ resource[1], scope_logs[2]{ scope[1], log_records[2] } } }
const logsBody = pb(
  msg(
    1,
    resource("shop"),
    msg(
      2,
      msg(1, string(1, "app.logger")),
      msg(
        2,
        fixed64(1, T),
        uint(2, 17),
        string(3, "ERROR"),
        msg(5, sv("payment failed")),
        kv(6, "exception.type", sv("CardError")),
        kv(6, "exception.stacktrace", sv("CardError: declined\n    at pay (/app/pay.js:10:5)")),
        kv(6, "http.route", sv("/checkout")),
        kv(6, "http.response.status_code", uint(3, 502)),
        bytes(9, "5b8efff798038103d269b633813fc60c"),
        bytes(10, "eee19b7ec3c1b174"),
        uint(99, 1), // unknown field: skipped
      ),
      msg(2, fixed64(1, T), uint(2, 9), msg(5, sv("just info"))),
    ),
  ),
);

// ExportTraceServiceRequest{ resource_spans[1]{ resource[1], scope_spans[2]{ spans[2] } } }
const tracesBody = pb(
  msg(
    1,
    resource("api"),
    msg(
      2,
      msg(
        2,
        bytes(1, "5b8efff798038103d269b633813fc60c"),
        bytes(2, "eee19b7ec3c1b174"),
        string(5, "POST /pay"),
        uint(6, 2),
        fixed64(7, T),
        fixed64(8, T + 5_000_000n),
        kv(9, "http.route", sv("/pay")),
        kv(9, "http.response.status_code", uint(3, 500)),
        msg(
          11,
          fixed64(1, T + 1n),
          string(2, "exception"),
          kv(3, "exception.type", sv("TypeError")),
          kv(3, "exception.message", sv("card is undefined")),
        ),
      ),
      msg(
        2,
        bytes(1, "00000000000000000000000000000001"),
        bytes(2, "0000000000000002"),
        string(5, "GET /health"),
        uint(6, 2),
        fixed64(8, T),
        kv(9, "http.request.method", sv("GET")),
        kv(9, "http.route", sv("/health")),
        kv(9, "http.response.status_code", uint(3, 503)),
      ),
    ),
  ),
);

const histogramPoint = (status: number, count: bigint, route: string) =>
  msg(
    1,
    kv(9, "http.response.status_code", uint(3, status)),
    kv(9, "http.route", sv(route)),
    fixed64(2, T - 10_000_000_000n),
    fixed64(3, T),
    fixed64(4, count),
    double(5, 1.5),
  );

// ExportMetricsServiceRequest{ resource_metrics[1]{ resource[1], scope_metrics[2]{ metrics[2] } } }
const metricsBody = (temporality: number) =>
  pb(
    msg(
      1,
      resource("api"),
      msg(
        2,
        msg(
          2,
          string(1, "http.server.request.duration"),
          string(3, "s"),
          msg(9, histogramPoint(200, 40n, "/pay"), histogramPoint(503, 3n, "/pay"), uint(2, temporality)),
        ),
        msg(2, string(1, "process.cpu.time"), msg(7, msg(1, double(4, 1.2)), uint(2, 1))),
      ),
    ),
  );

describe("protobuf reader", () => {
  it("decodes logs into the OTLP JSON shape (hex ids, int64 as strings)", () => {
    const json = OtlpLogsRequest.parse(decodeLogsRequest(logsBody));
    const r = json.resourceLogs?.[0]?.scopeLogs?.[0]?.logRecords?.[0];
    expect(r).toMatchObject({
      timeUnixNano: T.toString(),
      severityNumber: 17,
      severityText: "ERROR",
      body: { stringValue: "payment failed" },
      traceId: "5b8efff798038103d269b633813fc60c",
      spanId: "eee19b7ec3c1b174",
    });
    expect(r?.attributes).toContainEqual({ key: "http.response.status_code", value: { intValue: "502" } });
    expect(json.resourceLogs?.[0]?.scopeLogs?.[0]?.scope?.name).toBe("app.logger");
  });

  it("decodes every AnyValue kind", () => {
    const any = (v: Part) => pb(msg(1, msg(2, msg(2, msg(5, v)))));
    const body = (v: Part) =>
      (
        decodeLogsRequest(any(v)) as {
          resourceLogs: Array<{ scopeLogs: Array<{ logRecords: Array<{ body: unknown }> }> }>;
        }
      ).resourceLogs[0]?.scopeLogs[0]?.logRecords[0]?.body;
    expect(body(uint(2, 1))).toEqual({ boolValue: true });
    expect(body(uint(3, -5))).toEqual({ intValue: "-5" });
    expect(body(double(4, 2.5))).toEqual({ doubleValue: 2.5 });
    expect(body(msg(5, msg(1, sv("a")), msg(1, uint(3, 1))))).toEqual({
      arrayValue: { values: [{ stringValue: "a" }, { intValue: "1" }] },
    });
    expect(body(msg(6, kv(1, "k", sv("v"))))).toEqual({
      kvlistValue: { values: [{ key: "k", value: { stringValue: "v" } }] },
    });
    expect(body(bytes(7, "ff00"))).toEqual({ bytesValue: "/wA=" });
  });

  it("protobuf and JSON of the same logs map to the same events", async () => {
    const now = () => 1;
    const fromProto = await mapLogs(OtlpLogsRequest.parse(decodeLogsRequest(logsBody)), now);
    const fromJson = await mapLogs(
      OtlpLogsRequest.parse({
        resourceLogs: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "shop" } },
                { key: "deployment.environment.name", value: { stringValue: "prod" } },
              ],
            },
            scopeLogs: [
              {
                scope: { name: "app.logger" },
                logRecords: [
                  {
                    timeUnixNano: T.toString(),
                    severityNumber: 17,
                    severityText: "ERROR",
                    body: { stringValue: "payment failed" },
                    attributes: [
                      { key: "exception.type", value: { stringValue: "CardError" } },
                      {
                        key: "exception.stacktrace",
                        value: { stringValue: "CardError: declined\n    at pay (/app/pay.js:10:5)" },
                      },
                      { key: "http.route", value: { stringValue: "/checkout" } },
                      { key: "http.response.status_code", value: { intValue: "502" } },
                    ],
                    traceId: "5b8efff798038103d269b633813fc60c",
                    spanId: "eee19b7ec3c1b174",
                  },
                ],
              },
            ],
          },
        ],
      }),
      now,
    );
    expect(fromProto).toHaveLength(1);
    expect(fromProto).toEqual(fromJson);
    expect(fromProto[0]).toMatchObject({
      service: "shop",
      env: "prod",
      status: 502,
      route: "/checkout",
      error: { type: "CardError" },
    });
  });

  it("decodes traces: exception events and a 5xx server span without one", async () => {
    const events = await mapTraces(OtlpTracesRequest.parse(decodeTracesRequest(tracesBody)), () => 1);
    expect(events.map((e) => [e.error?.type, e.status, e.route])).toEqual([
      ["TypeError", 500, "/pay"],
      ["HTTP 503", 503, "/health"],
    ]);
    expect(events[1]?.error?.message).toBe("GET /health answered 503");
  });

  it("decodes metrics: delta HTTP server histograms become request counts; cumulative is skipped", async () => {
    const delta = await mapMetrics(OtlpMetricsRequest.parse(decodeMetricsRequest(metricsBody(1))), () => 1);
    expect(delta.events.map((e) => [e.type, e.status, e.route, e.count, e.window_s])).toEqual([
      ["metric", 200, "/pay", 40, 10],
      ["metric", 503, "/pay", 3, 10],
    ]);
    const cumulative = await mapMetrics(OtlpMetricsRequest.parse(decodeMetricsRequest(metricsBody(2))), () => 1);
    expect(cumulative).toEqual({ events: [], skippedCumulative: 2 });
  });

  it("rejects malformed input with ProtoError", () => {
    const bad: Array<[string, Uint8Array]> = [
      ["truncated varint", new Uint8Array([0x08, 0x80])],
      ["truncated field", new Uint8Array([0x0a, 0x05, 0x01])],
      ["length past the end", new Uint8Array([0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f])],
      ["group wire type", new Uint8Array([0x0b])],
      ["field 0", new Uint8Array([0x02, 0x00])],
      ["varint where a message belongs", new Uint8Array([0x08, 0x01])],
      ["overlong varint", new Uint8Array([0x08, ...Array(11).fill(0xff)])],
    ];
    for (const [what, buf] of bad) expect(() => decodeLogsRequest(buf), what).toThrow(ProtoError);
  });

  it("refuses absurd nesting instead of recursing forever", () => {
    let v: Part = sv("deep");
    for (let i = 0; i < 40; i++) v = msg(5, msg(1, v));
    expect(() => decodeLogsRequest(pb(msg(1, msg(2, msg(2, msg(5, v))))))).toThrow(/nested too deeply/);
  });

  it("encodes the partial-success response; full success is empty", () => {
    expect(encodeExportResponse(0, "")).toHaveLength(0);
    const out = encodeExportResponse(3, "3 record(s) could not be mapped.");
    const [partial] = [...fields(out)];
    expect(partial?.no).toBe(1);
    const inner = [...fields(partial?.bytes ?? new Uint8Array())];
    expect(inner[0]).toMatchObject({ no: 1, varint: 3n });
    expect(new TextDecoder().decode(inner[1]?.bytes)).toBe("3 record(s) could not be mapped.");
  });
});

describe("OTLP protobuf over HTTP", () => {
  const KEY = "plk_test_proto_key_0001";

  async function setup() {
    const queue = new FakeQueue();
    const app = createIngest({
      now: () => 1_760_000_000_000,
      randomId: () => "uuid",
      limiter: () => tokenBucketLimiter({ now: () => 0, capacity: 10_000 }),
    });
    await putKey(env.KEYS, KEY, { accountId: "acc_p", projectId: "prj_p", revoked: false });
    const send = (path: string, body: Uint8Array, headers: Record<string, string> = {}) =>
      app.fetch(
        new Request(`https://ingest.test${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${KEY}`, "content-type": "application/x-protobuf", ...headers },
          body,
        }),
        { KEYS: env.KEYS, INGEST_QUEUE: queue.asQueue() },
      );
    return { queue, send };
  }

  it("logs, traces and metrics are accepted as protobuf and answered in protobuf", async () => {
    const { queue, send } = await setup();
    for (const [path, body] of [
      ["/v1/otlp/v1/logs", logsBody],
      ["/v1/otlp/v1/traces", tracesBody],
      ["/v1/otlp/v1/metrics", metricsBody(1)],
    ] as const) {
      const res = await send(path, body);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/x-protobuf");
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
    expect(queue.messages.map((m) => m.event.type)).toEqual(["error", "error", "error", "metric", "metric"]);
  });

  it("gzip-compressed protobuf works", async () => {
    const { queue, send } = await setup();
    const gz = new Uint8Array(
      await new Response(new Blob([logsBody]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer(),
    );
    expect((await send("/v1/otlp/v1/logs", gz, { "content-encoding": "gzip" })).status).toBe(200);
    expect(queue.messages).toHaveLength(1);
  });

  it("metrics as JSON work too", async () => {
    const { queue } = await setup();
    const app = createIngest({
      now: () => 1,
      randomId: () => "u",
      limiter: () => tokenBucketLimiter({ now: () => 0, capacity: 100 }),
    });
    const json = decodeMetricsRequest(metricsBody(1));
    const res = await app.fetch(
      new Request("https://ingest.test/v1/otlp/v1/metrics", {
        method: "POST",
        headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
        body: JSON.stringify(json),
      }),
      { KEYS: env.KEYS, INGEST_QUEUE: queue.asQueue() },
    );
    expect(res.status).toBe(200);
    expect(queue.messages.map((m) => m.event.status)).toEqual([200, 503]);
  });
});
