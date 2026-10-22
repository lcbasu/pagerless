import { attempt, report, routeOf, waitUntilOf } from "./core.js";

/**
 * `pagerless/astro`. Either the integration, in astro.config:
 *
 *   import pagerless from "pagerless/astro";
 *   export default defineConfig({ integrations: [pagerless()] });
 *
 * or, in `src/middleware.ts`: `export { onRequest } from "pagerless/astro";`
 *
 * The middleware runs first, sees every error a page, endpoint or later middleware throws, reports
 * it and throws it on unchanged, so Astro's own error page still renders.
 */

interface AstroContextLike {
  request?: { method?: string };
  url?: { pathname?: string };
  routePattern?: string;
  locals?: { runtime?: { env?: unknown; ctx?: unknown } };
}

/** Astro middleware: reports what `next()` throws and re-throws it. */
export async function onRequest<R>(context: AstroContextLike, next: () => Promise<R>): Promise<R> {
  try {
    return await next();
  } catch (err) {
    const runtime = attempt(() => context.locals?.runtime);
    report(err, {
      framework: "astro",
      route: routeOf(context.request?.method, context.routePattern ?? context.url?.pathname),
      env: attempt(() => runtime?.env),
      waitUntil: waitUntilOf(attempt(() => runtime?.ctx)),
    });
    throw err;
  }
}

export interface AstroIntegrationLike {
  name: string;
  hooks: Record<
    string,
    (options: { addMiddleware?: (m: { entrypoint: string; order: "pre" | "post" }) => void }) => void
  >;
}

/** The integration: adds the middleware first in the chain. */
export default function pagerless(): AstroIntegrationLike {
  return {
    name: "pagerless",
    hooks: {
      "astro:config:setup": ({ addMiddleware }) => {
        addMiddleware?.({ entrypoint: "pagerless/astro", order: "pre" });
      },
    },
  };
}
