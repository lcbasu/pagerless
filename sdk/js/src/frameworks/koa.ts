// Node only: starts Pagerless and installs the Node hooks on import, like "pagerless/auto".
import "../auto-node.js";
import { report, routeOf } from "./core.js";

/**
 * `pagerless/koa`: `app.use(pagerlessKoa())` as the first middleware. It wraps everything after it,
 * reports 5xx and unknown errors and re-throws them, so Koa's own error handling is unchanged.
 */

interface KoaContextLike {
  method?: string;
  path?: string;
  _matchedRoute?: unknown;
}

export function pagerlessKoa(): (ctx: KoaContextLike, next: () => Promise<unknown>) => Promise<void> {
  return async (ctx, next) => {
    try {
      await next();
    } catch (err) {
      const pattern = typeof ctx?._matchedRoute === "string" ? ctx._matchedRoute : undefined;
      report(err, { framework: "koa", route: routeOf(ctx?.method, pattern ?? ctx?.path) });
      throw err;
    }
  };
}

export default pagerlessKoa;
