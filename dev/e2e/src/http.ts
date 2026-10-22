import type { z } from "zod";

/**
 * One JSON-over-HTTP helper for every client in this package. Failures are typed and carry the
 * route, status and the start of the body, so a red step says exactly which piece answered what.
 * A 404 names the package that owns the route, because on this branch a 404 usually means
 * "not landed yet", and the report has to say whose it is.
 */

export class HttpFailure extends Error {
  constructor(
    readonly method: string,
    readonly url: string,
    readonly status: number,
    readonly body: string,
    readonly owner: string,
  ) {
    const hint = status === 404 ? ` (route missing? owner: ${owner})` : status === 0 ? ` (${owner} not running?)` : "";
    super(`${method} ${url} → ${status || "unreachable"}: ${body.slice(0, 300)}${hint}`);
    this.name = "HttpFailure";
  }

  /** Parsed `{ error: { code, details } }` body (cloud/api's error shape), when there is one. */
  get apiError(): { code: string | null; reason: string | null } {
    try {
      const j = JSON.parse(this.body) as { error?: { code?: unknown; details?: { reason?: unknown } } };
      const code = typeof j.error?.code === "string" ? j.error.code : null;
      const reason = typeof j.error?.details?.reason === "string" ? j.error.details.reason : null;
      return { code, reason };
    } catch {
      return { code: null, reason: null };
    }
  }
}

export class BadShape extends Error {
  constructor(what: string, issues: string) {
    super(`${what} answered with an unexpected shape: ${issues}`);
    this.name = "BadShape";
  }
}

export type Json = Record<string, unknown>;

export type HttpOptions = {
  base: string;
  /** Package that owns these routes, named in failures. */
  owner: string;
  fetch?: typeof fetch;
  headers?: () => Record<string, string>;
};

export class Http {
  private readonly doFetch: typeof fetch;
  constructor(private readonly o: HttpOptions) {
    this.doFetch = o.fetch ?? fetch;
  }

  /** Raw call: returns status and text, throws only when the piece is unreachable. */
  async raw(method: string, path: string, body?: unknown): Promise<{ status: number; text: string; url: string }> {
    const url = new URL(path, this.o.base).toString();
    const headers: Record<string, string> = { accept: "application/json", ...(this.o.headers?.() ?? {}) };
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await this.doFetch(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new HttpFailure(method, url, 0, e instanceof Error ? e.message : String(e), this.o.owner);
    }
    return { status: res.status, text: await res.text(), url };
  }

  async json<S extends z.ZodType>(method: string, path: string, schema: S, body?: unknown): Promise<z.infer<S>> {
    const r = await this.raw(method, path, body);
    if (r.status < 200 || r.status > 299) throw new HttpFailure(method, r.url, r.status, r.text, this.o.owner);
    let parsed: unknown;
    try {
      parsed = r.text ? JSON.parse(r.text) : {};
    } catch {
      throw new BadShape(`${method} ${path}`, `not JSON: ${r.text.slice(0, 200)}`);
    }
    const out = schema.safeParse(parsed);
    if (!out.success) {
      const issues = out.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
      throw new BadShape(`${method} ${path} (${this.o.owner})`, issues);
    }
    return out.data;
  }

  get<S extends z.ZodType>(path: string, schema: S): Promise<z.infer<S>> {
    return this.json("GET", path, schema);
  }

  post<S extends z.ZodType>(path: string, schema: S, body: unknown = {}): Promise<z.infer<S>> {
    return this.json("POST", path, schema, body);
  }
}
