import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A tiny router over node:http for the local stand-ins. No framework: each fake is a handful of
 * routes, and keeping the platform makes the request shapes we test exactly what goes on the wire.
 */

export type Req = {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  headers: Record<string, string>;
  rawBody: string;
  /** Full URL as the client addressed it (used by Twilio-style signatures). */
  url: string;
};

export type Res = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

export type Handler = (req: Req) => Res | Promise<Res>;

type Route = { method: string; parts: string[]; handler: Handler };

/** Thrown by handlers to answer with a specific status and JSON body. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(typeof body === "object" && body !== null ? JSON.stringify(body) : String(body));
    this.name = "HttpError";
  }
}

export class Router {
  private readonly routes: Route[] = [];

  on(method: string, pattern: string, handler: Handler): this {
    this.routes.push({ method: method.toUpperCase(), parts: split(pattern), handler });
    return this;
  }
  get(p: string, h: Handler): this {
    return this.on("GET", p, h);
  }
  post(p: string, h: Handler): this {
    return this.on("POST", p, h);
  }
  delete(p: string, h: Handler): this {
    return this.on("DELETE", p, h);
  }

  match(method: string, path: string): { handler: Handler; params: Record<string, string> } | "method" | null {
    const segs = split(path);
    let pathMatched = false;
    for (const r of this.routes) {
      const params = matchParts(r.parts, segs);
      if (!params) continue;
      pathMatched = true;
      if (r.method === method.toUpperCase()) return { handler: r.handler, params };
    }
    return pathMatched ? "method" : null;
  }

  async handle(req: Omit<Req, "params">): Promise<Res> {
    const m = this.match(req.method, req.path);
    if (m === null) return { status: 404, body: { error: { code: "not_found", message: `No route ${req.path}` } } };
    if (m === "method") return { status: 405, body: { error: { code: "method_not_allowed", message: req.method } } };
    try {
      return await m.handler({ ...req, params: m.params });
    } catch (err) {
      if (err instanceof HttpError) return { status: err.status, body: err.body };
      throw err;
    }
  }
}

function split(p: string): string[] {
  return p.split("/").filter((s) => s.length > 0);
}

function matchParts(pattern: string[], segs: string[]): Record<string, string> | null {
  if (pattern.length !== segs.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i] as string;
    const s = segs[i] as string;
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(s);
    else if (p !== s) return null;
  }
  return params;
}

const MAX_BODY = 1_000_000;

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = c as Buffer;
    size += b.length;
    if (size > MAX_BODY) throw new HttpError(413, { error: { code: "too_large", message: "Body over 1 MB" } });
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function headerMap(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

function write(res: ServerResponse, r: Res): void {
  const headers: Record<string, string> = { ...(r.headers ?? {}) };
  let payload = "";
  if (r.body !== undefined) {
    if (typeof r.body === "string") {
      payload = r.body;
      headers["content-type"] ??= "text/plain; charset=utf-8";
    } else {
      payload = JSON.stringify(r.body);
      headers["content-type"] ??= "application/json";
    }
  }
  res.writeHead(r.status, headers);
  res.end(payload);
}

export type Logger = (msg: string, data?: Record<string, unknown>) => void;

export function logger(name: string): Logger {
  return (msg, data) => {
    const line = data ? `${msg} ${JSON.stringify(data)}` : msg;
    process.stdout.write(`[${name}] ${line}\n`);
  };
}

/** Wraps a router as a node:http server. Unhandled errors answer 500 and are logged loudly, never hidden. */
export function toServer(router: Router, log: Logger): Server {
  return createServer((req, res) => {
    void (async () => {
      try {
        const host = req.headers.host ?? "localhost";
        const url = new URL(req.url ?? "/", `http://${host}`);
        const rawBody = await readBody(req);
        const r = await router.handle({
          method: req.method ?? "GET",
          path: url.pathname,
          query: url.searchParams,
          headers: headerMap(req),
          rawBody,
          url: url.toString(),
        });
        write(res, r);
      } catch (err) {
        if (err instanceof HttpError) return write(res, { status: err.status, body: err.body });
        log("ERROR unhandled", { error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
        write(res, { status: 500, body: { error: { code: "internal", message: "Internal error (see server log)" } } });
      }
    })();
  });
}

/** Starts listening; resolves with the bound port (use 0 in tests). */
export function listen(server: Server, port: number, host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

export function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.closeAllConnections();
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

/** Parses a JSON body; a bad body is the client's fault (400), never a crash. */
export function jsonBody(req: Req): unknown {
  if (req.rawBody.trim() === "") return {};
  try {
    return JSON.parse(req.rawBody) as unknown;
  } catch {
    throw new HttpError(400, { error: { code: "bad_json", message: "Body is not valid JSON" } });
  }
}

/** Parses application/x-www-form-urlencoded into ordered pairs (Twilio signs every value of a repeated key). */
export function formBody(req: Req): URLSearchParams {
  return new URLSearchParams(req.rawBody);
}

export function html(status: number, body: string): Res {
  return { status, body, headers: { "content-type": "text/html; charset=utf-8" } };
}

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function envInt(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer, got "${v}"`);
  return n;
}
