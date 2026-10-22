import type { ConnectorContext } from "@pagerless/schema";
import { HostHttpError, type HostInfo, type RequestOptions, requestJson } from "../../http.js";

/** Typed "not there" for lookups that return 200 with nothing usable. */
export function notFound(host: HostInfo, what: string): HostHttpError {
  return new HostHttpError({
    hostId: host.hostId,
    kind: "not_found",
    status: null,
    message: `${host.hostName} couldn't find ${what}. It may have been renamed or deleted.`,
  });
}

/** Bound JSON client for one host with a fixed API base and extra headers. */
export function client(host: HostInfo, base: (ctx: ConnectorContext) => string, extra: Record<string, string> = {}) {
  return <T>(ctx: ConnectorContext, path: string, opts: RequestOptions = {}) =>
    requestJson<T>(ctx, host, `${base(ctx)}${path}`, { ...opts, headers: { ...extra, ...opts.headers } });
}

/** Encodes one path segment. */
export const seg = (s: string) => encodeURIComponent(s);

/** Plural helper for plain-words results. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A ULID's first 10 characters are a 48-bit millisecond timestamp in Crockford base32. Returns 0 when the
 * id isn't a ULID (Fly machine versions are ULIDs, but we never rely on it for correctness).
 */
export function ulidTime(id: string): number {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(id)) return 0;
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let t = 0;
  for (const ch of id.slice(0, 10).toUpperCase()) t = t * 32 + alphabet.indexOf(ch);
  return t;
}
