// Node only: starts Pagerless and installs the Node hooks on import, like "pagerless/auto".
import "../auto-node.js";
import { report, routeOf } from "./core.js";

/**
 * `pagerless/fastify`: `pagerlessFastify(app)` right after creating the app. Adds an `onError` hook,
 * which Fastify calls for every error a route throws before it sends its own error reply (that
 * reply is unchanged). 5xx and unknown errors are reported.
 */

interface FastifyRequestLike {
  method?: string;
  url?: string;
  routeOptions?: { url?: unknown };
  routerPath?: unknown;
}

interface FastifyLike {
  addHook(name: "onError", fn: (request: FastifyRequestLike, reply: unknown, error: unknown) => Promise<void>): unknown;
}

export async function pagerlessOnError(request: FastifyRequestLike, _reply: unknown, error: unknown): Promise<void> {
  const pattern = [request?.routeOptions?.url, request?.routerPath].find((x) => typeof x === "string") as
    | string
    | undefined;
  report(error, { framework: "fastify", route: routeOf(request?.method, pattern ?? request?.url) });
}

export function pagerlessFastify<A extends FastifyLike>(app: A): A {
  try {
    app.addHook("onError", pagerlessOnError);
  } catch {
    // leave the app as it was
  }
  return app;
}

export default pagerlessFastify;
