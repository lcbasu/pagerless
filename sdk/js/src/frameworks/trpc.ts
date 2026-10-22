import { attempt, report } from "./core.js";

/**
 * `pagerless/trpc`: the adapter's `onError` option (fetchRequestHandler, createNextApiHandler,
 * createExpressMiddleware, createHTTPServer…):
 *
 *   onError: pagerlessTrpcOnError,
 *
 * tRPC turns procedure errors into responses; only INTERNAL_SERVER_ERROR is reported (BAD_REQUEST,
 * UNAUTHORIZED, NOT_FOUND… are the caller's), with the original error when tRPC wrapped one.
 * `trpcOnError(yourHandler)` reports and then calls yours.
 */

export interface TrpcErrorOptions {
  error: unknown;
  type?: string;
  path?: string | undefined;
}

export function pagerlessTrpcOnError(opts: TrpcErrorOptions): void {
  try {
    const e = opts.error as { code?: unknown; cause?: unknown } | null;
    if (attempt(() => e?.code) !== "INTERNAL_SERVER_ERROR") return;
    const cause = attempt(() => e?.cause);
    report(cause instanceof Error ? cause : opts.error, {
      framework: "trpc",
      status: 500,
      route: opts.path ? `trpc ${opts.path}` : undefined,
      tags: typeof opts.type === "string" ? { trpc_type: opts.type } : undefined,
    });
  } catch {
    // never throw into tRPC
  }
}

export function trpcOnError<O extends TrpcErrorOptions>(handler?: (opts: O) => void): (opts: O) => void {
  return (opts) => {
    pagerlessTrpcOnError(opts);
    handler?.(opts);
  };
}

export default pagerlessTrpcOnError;
