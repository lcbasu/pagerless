// Node only: starts Pagerless and installs the Node hooks on import, like "pagerless/auto".
import "../auto-node.js";
import { report, routeOf } from "./core.js";

/**
 * `pagerless/express`: `app.use(pagerlessErrorHandler())` after your routes (before your own error
 * handler, if any). Express answers route errors with a 500 itself, so Node never sees them; this
 * reports 5xx and unknown errors and passes the error on with next(err), unchanged.
 */

interface ExpressReq {
  method?: string;
  baseUrl?: string;
  originalUrl?: string;
  url?: string;
  route?: { path?: unknown };
}

export function pagerlessErrorHandler(): (
  err: unknown,
  req: ExpressReq,
  res: unknown,
  next: (err?: unknown) => void,
) => void {
  // Four parameters: that is how Express knows an error handler.
  return function pagerlessErrorHandler(err, req, _res, next) {
    const pattern = typeof req?.route?.path === "string" ? `${req.baseUrl ?? ""}${req.route.path}` : undefined;
    report(err, { framework: "express", route: routeOf(req?.method, pattern ?? req?.originalUrl ?? req?.url) });
    next(err);
  };
}

export default pagerlessErrorHandler;
