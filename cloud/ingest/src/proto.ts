/**
 * A minimal protobuf reader for OTLP/HTTP (application/x-protobuf). It decodes only the fields
 * ingest reads and turns them into the OTLP JSON shape (camelCase, hex ids, int64 as strings), so
 * the same zod schemas and mappers handle both encodings. Unknown fields are skipped; anything
 * malformed throws ProtoError. No generated code and no dependency: the OTLP protos are stable.
 *
 * Field numbers: opentelemetry-proto v1 (common, resource, logs, trace, metrics).
 */

export class ProtoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtoError";
  }
}

const MAX_DEPTH = 32;

type Field = { no: number; wire: number; varint?: bigint; bytes?: Uint8Array; fixed?: DataView };

/** Iterates the fields of one message. */
export function* fields(buf: Uint8Array): Generator<Field> {
  let i = 0;
  const varint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (let n = 0; n < 10; n++) {
      if (i >= buf.length) throw new ProtoError("truncated varint");
      const b = buf[i++] ?? 0;
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
    }
    throw new ProtoError("varint too long");
  };
  const take = (n: number): Uint8Array => {
    if (n < 0 || i + n > buf.length) throw new ProtoError("truncated field");
    const out = buf.subarray(i, i + n);
    i += n;
    return out;
  };
  while (i < buf.length) {
    const tag = varint();
    const no = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (no === 0) throw new ProtoError("field number 0");
    switch (wire) {
      case 0:
        yield { no, wire, varint: varint() };
        break;
      case 1: {
        const b = take(8);
        yield { no, wire, fixed: new DataView(b.buffer, b.byteOffset, 8) };
        break;
      }
      case 2: {
        const len = varint();
        if (len > BigInt(buf.length)) throw new ProtoError("length out of range");
        yield { no, wire, bytes: take(Number(len)) };
        break;
      }
      case 5: {
        const b = take(4);
        yield { no, wire, fixed: new DataView(b.buffer, b.byteOffset, 4) };
        break;
      }
      default:
        throw new ProtoError(`unsupported wire type ${wire}`);
    }
  }
}

const utf8 = new TextDecoder("utf-8");
const str = (f: Field): string => (f.bytes ? utf8.decode(f.bytes) : "");
const hex = (f: Field): string => {
  let s = "";
  for (const b of f.bytes ?? []) s += b.toString(16).padStart(2, "0");
  return s;
};
const b64 = (f: Field): string => {
  let s = "";
  for (const b of f.bytes ?? []) s += String.fromCharCode(b);
  return btoa(s);
};
const u64 = (f: Field): string => (f.fixed && f.wire === 1 ? f.fixed.getBigUint64(0, true).toString() : "0");
const i64 = (f: Field): string => (f.fixed && f.wire === 1 ? f.fixed.getBigInt64(0, true).toString() : "0");
const dbl = (f: Field): number => (f.fixed && f.wire === 1 ? f.fixed.getFloat64(0, true) : 0);
const int = (f: Field): number => Number(BigInt.asIntN(32, f.varint ?? 0n));
const signed64 = (f: Field): string => BigInt.asIntN(64, f.varint ?? 0n).toString();
const sub = (f: Field): Uint8Array => {
  if (f.wire !== 2 || !f.bytes) throw new ProtoError(`field ${f.no} is not a message`);
  return f.bytes;
};

type Json = Record<string, unknown>;

function guard(depth: number) {
  if (depth > MAX_DEPTH) throw new ProtoError("nested too deeply");
}

// ───────────── common.proto / resource.proto ─────────────

function anyValue(buf: Uint8Array, depth: number): Json {
  guard(depth);
  for (const f of fields(buf)) {
    switch (f.no) {
      case 1:
        return { stringValue: str(f) };
      case 2:
        return { boolValue: (f.varint ?? 0n) !== 0n };
      case 3:
        return { intValue: signed64(f) };
      case 4:
        return { doubleValue: dbl(f) };
      case 5: {
        const values: Json[] = [];
        for (const v of fields(sub(f))) if (v.no === 1) values.push(anyValue(sub(v), depth + 1));
        return { arrayValue: { values } };
      }
      case 6: {
        const values: Json[] = [];
        for (const v of fields(sub(f))) if (v.no === 1) values.push(keyValue(sub(v), depth + 1));
        return { kvlistValue: { values } };
      }
      case 7:
        return { bytesValue: b64(f) };
    }
  }
  return {};
}

function keyValue(buf: Uint8Array, depth: number): Json {
  guard(depth);
  const out: Json = { key: "" };
  for (const f of fields(buf)) {
    if (f.no === 1) out.key = str(f);
    else if (f.no === 2) out.value = anyValue(sub(f), depth + 1);
  }
  return out;
}

function withAttributes(buf: Uint8Array, attrField: number, depth: number, rest: (f: Field, out: Json) => void): Json {
  guard(depth);
  const out: Json = {};
  const attributes: Json[] = [];
  for (const f of fields(buf)) {
    if (f.no === attrField && f.wire === 2) attributes.push(keyValue(sub(f), depth + 1));
    else rest(f, out);
  }
  if (attributes.length > 0) out.attributes = attributes;
  return out;
}

const resource = (buf: Uint8Array): Json => withAttributes(buf, 1, 1, () => {});
const scope = (buf: Uint8Array): Json =>
  withAttributes(buf, 3, 1, (f, out) => {
    if (f.no === 1) out.name = str(f);
    else if (f.no === 2) out.version = str(f);
  });

/** Resource{1} + scope list{2} wrapper shared by logs, traces and metrics. */
function resourceGroups(buf: Uint8Array, scopeKey: string, itemsKey: string, item: (b: Uint8Array) => Json): Json[] {
  const groups: Json[] = [];
  for (const f of fields(buf)) {
    if (f.no !== 1) continue;
    const group: Json = {};
    const scopes: Json[] = [];
    for (const g of fields(sub(f))) {
      if (g.no === 1) group.resource = resource(sub(g));
      else if (g.no === 2) {
        const s: Json = {};
        const items: Json[] = [];
        for (const h of fields(sub(g))) {
          if (h.no === 1) s.scope = scope(sub(h));
          else if (h.no === 2) items.push(item(sub(h)));
        }
        s[itemsKey] = items;
        scopes.push(s);
      }
    }
    group[scopeKey] = scopes;
    groups.push(group);
  }
  return groups;
}

// ───────────── logs.proto ─────────────

function logRecord(buf: Uint8Array): Json {
  return withAttributes(buf, 6, 2, (f, out) => {
    switch (f.no) {
      case 1:
        out.timeUnixNano = u64(f);
        break;
      case 11:
        out.observedTimeUnixNano = u64(f);
        break;
      case 2:
        out.severityNumber = int(f);
        break;
      case 3:
        out.severityText = str(f);
        break;
      case 5:
        out.body = anyValue(sub(f), 3);
        break;
      case 9:
        out.traceId = hex(f);
        break;
      case 10:
        out.spanId = hex(f);
        break;
    }
  });
}

/** ExportLogsServiceRequest → OTLP JSON. */
export function decodeLogsRequest(buf: Uint8Array): Json {
  return { resourceLogs: resourceGroups(buf, "scopeLogs", "logRecords", logRecord) };
}

// ───────────── trace.proto ─────────────

function spanEvent(buf: Uint8Array): Json {
  return withAttributes(buf, 3, 3, (f, out) => {
    if (f.no === 1) out.timeUnixNano = u64(f);
    else if (f.no === 2) out.name = str(f);
  });
}

function span(buf: Uint8Array): Json {
  const events: Json[] = [];
  const out = withAttributes(buf, 9, 2, (f, o) => {
    switch (f.no) {
      case 1:
        o.traceId = hex(f);
        break;
      case 2:
        o.spanId = hex(f);
        break;
      case 5:
        o.name = str(f);
        break;
      case 6:
        o.kind = int(f);
        break;
      case 7:
        o.startTimeUnixNano = u64(f);
        break;
      case 8:
        o.endTimeUnixNano = u64(f);
        break;
      case 11:
        events.push(spanEvent(sub(f)));
        break;
    }
  });
  if (events.length > 0) out.events = events;
  return out;
}

/** ExportTraceServiceRequest → OTLP JSON. */
export function decodeTracesRequest(buf: Uint8Array): Json {
  return { resourceSpans: resourceGroups(buf, "scopeSpans", "spans", span) };
}

// ───────────── metrics.proto (sums and histograms; what ingest maps) ─────────────

function numberPoint(buf: Uint8Array): Json {
  return withAttributes(buf, 7, 3, (f, o) => {
    if (f.no === 2) o.startTimeUnixNano = u64(f);
    else if (f.no === 3) o.timeUnixNano = u64(f);
    else if (f.no === 4) o.asDouble = dbl(f);
    else if (f.no === 6) o.asInt = i64(f);
  });
}

function histogramPoint(buf: Uint8Array): Json {
  return withAttributes(buf, 9, 3, (f, o) => {
    if (f.no === 2) o.startTimeUnixNano = u64(f);
    else if (f.no === 3) o.timeUnixNano = u64(f);
    else if (f.no === 4) o.count = u64(f);
  });
}

function series(buf: Uint8Array, point: (b: Uint8Array) => Json): Json {
  const dataPoints: Json[] = [];
  const out: Json = { dataPoints };
  for (const f of fields(buf)) {
    if (f.no === 1) dataPoints.push(point(sub(f)));
    else if (f.no === 2 && f.wire === 0) out.aggregationTemporality = int(f);
    else if (f.no === 3 && f.wire === 0) out.isMonotonic = (f.varint ?? 0n) !== 0n;
  }
  return out;
}

function metric(buf: Uint8Array): Json {
  const out: Json = {};
  for (const f of fields(buf)) {
    if (f.no === 1) out.name = str(f);
    else if (f.no === 3) out.unit = str(f);
    else if (f.no === 5) out.gauge = series(sub(f), numberPoint);
    else if (f.no === 7) out.sum = series(sub(f), numberPoint);
    else if (f.no === 9) out.histogram = series(sub(f), histogramPoint);
    else if (f.no === 10) out.exponentialHistogram = series(sub(f), histogramPoint);
  }
  return out;
}

/** ExportMetricsServiceRequest → OTLP JSON. */
export function decodeMetricsRequest(buf: Uint8Array): Json {
  return { resourceMetrics: resourceGroups(buf, "scopeMetrics", "metrics", metric) };
}

// ───────────── responses ─────────────

function varintBytes(n: number): number[] {
  const out: number[] = [];
  let v = BigInt(Math.max(0, Math.floor(n)));
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

/**
 * Export*ServiceResponse. Empty on full success; otherwise partial_success{1} with the rejected
 * count{1} (rejected_log_records / rejected_spans / rejected_data_points) and error_message{2}.
 */
export function encodeExportResponse(rejected: number, message: string): Uint8Array {
  if (rejected <= 0) return new Uint8Array(0);
  const msg = new TextEncoder().encode(message);
  const partial = [0x08, ...varintBytes(rejected), 0x12, ...varintBytes(msg.length), ...msg];
  return new Uint8Array([0x0a, ...varintBytes(partial.length), ...partial]);
}
