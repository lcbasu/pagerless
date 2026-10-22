import type { ConnectorContext } from "@pagerless/schema";

/**
 * Shared HTTP helpers for host connectors: JSON in/out, a hard timeout, typed errors with plain-words
 * messages, and Retry-After aware retries. Every connector goes through `requestJson` so behaviour is
 * the same across hosts and tests can assert one request shape.
 */

export type HttpErrorKind =
  | "auth" // 401: the saved login is no longer valid
  | "forbidden" // 403: valid login, missing permission
  | "not_found" // 404
  | "rate_limited" // 429
  | "server" // 5xx
  | "client" // other 4xx
  | "timeout"
  | "network"
  | "host"; // 2xx with an error payload (e.g. GraphQL `errors`)

/** A host call failed. `message` is safe to show a user; `hostBody` is untrusted host text, truncated. */
export class HostHttpError extends Error {
  readonly hostId: string;
  readonly kind: HttpErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly hostBody: string;

  constructor(init: {
    hostId: string;
    kind: HttpErrorKind;
    status: number | null;
    message: string;
    retryAfterMs?: number | null;
    hostBody?: string;
  }) {
    super(init.message);
    this.name = "HostHttpError";
    this.hostId = init.hostId;
    this.kind = init.kind;
    this.status = init.status;
    this.retryAfterMs = init.retryAfterMs ?? null;
    this.hostBody = init.hostBody ?? "";
  }

  /** True when trying the same call again later may succeed. */
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "server" || this.kind === "timeout" || this.kind === "network";
  }
}

/** The resource string a connector was given doesn't have the shape that host needs. */
export class BadResource extends Error {
  constructor(hostName: string, resource: string, expected: string) {
    super(`${hostName}: "${resource}" isn't a valid app reference; expected ${expected}`);
    this.name = "BadResource";
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

export type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Query;
  headers?: Record<string, string>;
  /** JSON-serialised when present. */
  body?: unknown;
  /** Hard timeout per attempt. Default 15 s. */
  timeoutMs?: number;
  /** Extra attempts on 429/5xx/timeout/network. Default 2 for GET, 0 otherwise (429 is always retried: the host did nothing). */
  retries?: number;
  /** Longest Retry-After we are willing to wait inside one call. Default 10 s; longer waits throw instead. */
  maxRetryWaitMs?: number;
  /** Don't add `Authorization: Bearer <accessToken>` (hosts that take the credential in another header). */
  noBearer?: boolean;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
};

export type HostInfo = { hostId: string; hostName: string };

const MAX_BODY_SNIPPET = 300;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function buildUrl(base: string, query?: Query): string {
  if (!query) return base;
  const url = new URL(base);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/** Parses Retry-After (seconds or HTTP date) into milliseconds from `now`. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now);
}

function errorForStatus(host: HostInfo, status: number, retryAfterMs: number | null, hostBody: string): HostHttpError {
  const { hostId, hostName } = host;
  const base = { hostId, status, retryAfterMs, hostBody };
  if (status === 401)
    return new HostHttpError({
      ...base,
      kind: "auth",
      message: `${hostName} no longer accepts the saved connection. Reconnect ${hostName}.`,
    });
  if (status === 403)
    return new HostHttpError({
      ...base,
      kind: "forbidden",
      message: `${hostName} says this connection isn't allowed to do that. Reconnect ${hostName} with the needed permissions.`,
    });
  if (status === 404)
    return new HostHttpError({
      ...base,
      kind: "not_found",
      message: `${hostName} couldn't find that app or version. It may have been renamed or deleted.`,
    });
  if (status === 429) {
    const wait = retryAfterMs !== null ? ` Try again in ${Math.ceil(retryAfterMs / 1000)} s.` : " Try again shortly.";
    return new HostHttpError({
      ...base,
      kind: "rate_limited",
      message: `${hostName} is limiting how fast we can call it.${wait}`,
    });
  }
  if (status >= 500)
    return new HostHttpError({
      ...base,
      kind: "server",
      message: `${hostName} had a problem on its side (${status}). Try again shortly.`,
    });
  return new HostHttpError({
    ...base,
    kind: "client",
    message: `${hostName} refused the request (${status}).`,
  });
}

async function readSnippet(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, MAX_BODY_SNIPPET);
  } catch {
    return "";
  }
}

/**
 * Sends one JSON request with bearer auth from `ctx` (unless `headers.authorization` is given) and returns the
 * parsed body (`undefined` for 204/empty). Throws HostHttpError on any failure; never swallows.
 */
export async function requestJson<T>(
  ctx: ConnectorContext,
  host: HostInfo,
  url: string,
  opts: RequestOptions = {},
): Promise<T> {
  const method = opts.method ?? "GET";
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const retries = opts.retries ?? (method === "GET" ? 2 : 0);
  const maxRetryWaitMs = opts.maxRetryWaitMs ?? 10_000;
  const sleep = opts.sleep ?? defaultSleep;
  const headers: Record<string, string> = { accept: "application/json", ...lowerKeys(opts.headers) };
  if (!opts.noBearer && !("authorization" in headers) && ctx.accessToken)
    headers.authorization = `Bearer ${ctx.accessToken}`;
  if (opts.body !== undefined) headers["content-type"] ??= "application/json";
  const fullUrl = buildUrl(url, opts.query);

  // Requests over a plain 429 are always safe to repeat: the host did not act. Others only when idempotent.
  const max429 = Math.max(retries, 2);
  let attempt = 0;
  for (;;) {
    let err: HostHttpError;
    try {
      const res = await ctx.fetch(fullUrl, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        if (!text) return undefined as T;
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new HostHttpError({
            hostId: host.hostId,
            kind: "host",
            status: res.status,
            message: `${host.hostName} sent a reply we couldn't read.`,
            hostBody: text.slice(0, MAX_BODY_SNIPPET),
          });
        }
      }
      err = errorForStatus(
        host,
        res.status,
        parseRetryAfter(res.headers.get("retry-after"), ctx.now()),
        await readSnippet(res),
      );
    } catch (e) {
      if (e instanceof HostHttpError) throw e;
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      err = new HostHttpError({
        hostId: host.hostId,
        kind: timedOut ? "timeout" : "network",
        status: null,
        message: timedOut
          ? `${host.hostName} didn't answer within ${Math.round(timeoutMs / 1000)} s.`
          : `Couldn't reach ${host.hostName}.`,
      });
    }

    const limit = err.kind === "rate_limited" ? max429 : retries;
    if (!err.retryable || attempt >= limit) throw err;
    const backoff = Math.min(250 * 2 ** attempt, 4_000);
    const wait = err.retryAfterMs ?? backoff;
    if (wait > maxRetryWaitMs) throw err;
    attempt += 1;
    await sleep(wait);
  }
}

type GraphQLResponse<T> = { data?: T | null; errors?: Array<{ message?: string }> };

/** POSTs a GraphQL operation. A 200 with `errors` becomes a HostHttpError of kind "host". */
export async function requestGraphQL<T>(
  ctx: ConnectorContext,
  host: HostInfo,
  url: string,
  query: string,
  variables: Record<string, unknown>,
  opts: Omit<RequestOptions, "method" | "body"> & { idempotent?: boolean } = {},
): Promise<T> {
  const { idempotent, ...rest } = opts;
  const res = await requestJson<GraphQLResponse<T>>(ctx, host, url, {
    ...rest,
    method: "POST",
    body: { query, variables },
    retries: rest.retries ?? (idempotent ? 2 : 0),
  });
  if (res?.errors?.length || !res?.data) {
    const hostBody = (res?.errors ?? [])
      .map((e) => e.message ?? "")
      .join("; ")
      .slice(0, MAX_BODY_SNIPPET);
    const notFound = /not found/i.test(hostBody);
    const denied = /not authori[sz]ed|unauthori[sz]ed|forbidden|permission/i.test(hostBody);
    throw new HostHttpError({
      hostId: host.hostId,
      kind: notFound ? "not_found" : denied ? "forbidden" : "host",
      status: 200,
      message: notFound
        ? `${host.hostName} couldn't find that app or version. It may have been renamed or deleted.`
        : denied
          ? `${host.hostName} says this connection isn't allowed to do that. Reconnect ${host.hostName} with the needed permissions.`
          : `${host.hostName} refused the request.`,
      hostBody,
    });
  }
  return res.data;
}

function lowerKeys(h: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
  return out;
}

/** Parses an ISO date or epoch (s or ms) into epoch ms; NaN-safe (returns 0 when unknown). */
export function toEpochMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const n = Date.parse(value);
    if (!Number.isNaN(n)) return n;
    if (/^\d+$/.test(value)) return toEpochMs(Number(value));
  }
  return 0;
}
