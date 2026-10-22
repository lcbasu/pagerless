import { report, routeOf } from "./core.js";

/**
 * Remix and React Router (framework mode) catch errors in loaders, actions and rendering and pass
 * them to `handleError` in `app/entry.server.tsx`:
 *
 *   export { handleError } from "pagerless/react-router";   // or "pagerless/remix"
 *
 * Requests the browser aborted are not errors and are skipped; thrown 4xx responses are not reported.
 */

export interface HandleErrorArgs {
  request?: { method?: string; url?: string; signal?: { aborted?: boolean } };
  params?: unknown;
  context?: unknown;
}

export function handlerFor(framework: string): (error: unknown, args?: HandleErrorArgs) => void {
  return (error, args) => {
    try {
      if (args?.request?.signal?.aborted) return;
      let path: string | undefined;
      try {
        path = args?.request?.url ? new URL(args.request.url).pathname : undefined;
      } catch {
        path = undefined;
      }
      report(error, { framework, route: routeOf(args?.request?.method, path) });
    } catch {
      // never throw into the router
    }
  };
}

export const handleError: (error: unknown, args?: HandleErrorArgs) => void = handlerFor("remix");

export default handleError;
