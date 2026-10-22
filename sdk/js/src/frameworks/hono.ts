import { attempt, report, routeOf, waitUntilOf } from "./core.js";

/**
 * `pagerless/hono`: `app.use(pagerlessMiddleware())`, right after `new Hono()`.
 * Hono catches handler errors and answers 500 itself (app.onError), so a wrapper around the app
 * never sees them; this middleware reads `c.error` after the handler ran. On Workers the client
 * starts from `c.env` and the send is kept alive with `c.executionCtx.waitUntil`.
 */

interface HonoContextLike {
  error?: unknown;
  env?: unknown;
  executionCtx?: unknown;
  req: { method?: string; path?: string; routePath?: string };
}

export function pagerlessMiddleware(): (c: HonoContextLike, next: () => Promise<void>) => Promise<void> {
  return async (c, next) => {
    await next();
    const err = attempt(() => c.error);
    if (err === undefined || err === null) return;
    report(err, {
      framework: "hono",
      route: routeOf(c.req.method, c.req.path),
      env: attempt(() => c.env),
      waitUntil: waitUntilOf(attempt(() => c.executionCtx)),
    });
  };
}

export default pagerlessMiddleware;
