type BodyError = { ok: false; status: 413 | 415 | 400; error: string };
export type BodyResult = { ok: true; text: string } | BodyError;
export type BytesResult = { ok: true; bytes: Uint8Array } | BodyError;

const tooLarge = (max: number): BodyError => ({
  ok: false,
  status: 413,
  error: `Request body is larger than ${Math.round(max / 1024)} KB. Send fewer events per request.`,
});

/**
 * Reads the request body with a hard byte cap applied after decompression, so a small gzip bomb
 * cannot expand past the limit. Rejects early on a too-large Content-Length.
 */
export async function readBytes(req: Request, maxBytes: number): Promise<BytesResult> {
  const declared = req.headers.get("content-length");
  const encoding = (req.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
  if (declared !== null && encoding === "identity" && Number(declared) > maxBytes) return tooLarge(maxBytes);
  if (req.body === null) return { ok: true, bytes: new Uint8Array(0) };

  let stream: ReadableStream<Uint8Array> = req.body;
  if (encoding === "gzip" || encoding === "deflate") {
    stream = stream.pipeThrough(new DecompressionStream(encoding));
  } else if (encoding !== "identity") {
    return { ok: false, status: 415, error: `Content-Encoding "${encoding}" is not supported. Use gzip or none.` };
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return tooLarge(maxBytes);
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: `Request body could not be read as ${encoding}.` };
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, bytes: all };
}

/** The body as UTF-8 text (same cap as readBytes). */
export async function readBody(req: Request, maxBytes: number): Promise<BodyResult> {
  const r = await readBytes(req, maxBytes);
  if (!r.ok) return r;
  return decodeUtf8(r.bytes);
}

export function decodeUtf8(bytes: Uint8Array): BodyResult {
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes) };
  } catch {
    return { ok: false, status: 400, error: "Request body is not valid UTF-8." };
  }
}

export type MediaKind = "json" | "protobuf" | "form" | "other";

/**
 * Classifies Content-Type. Protobuf is read only on OTLP paths; anything else is parsed as JSON
 * (a form body that is not JSON is read as fields on webhook paths) so a bare `curl -d` still
 * works, and a non-JSON body gets a clear 400.
 */
export function mediaKind(contentType: string | null): MediaKind {
  if (contentType === null || contentType.trim() === "") return "json";
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "application/json" || base.endsWith("+json")) return "json";
  if (base === "application/x-protobuf" || base === "application/protobuf") return "protobuf";
  if (base === "application/x-www-form-urlencoded") return "form";
  return "other";
}
