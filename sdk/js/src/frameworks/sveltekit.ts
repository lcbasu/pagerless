import { attempt, report, routeOf, waitUntilOf } from "./core.js";

/**
 * `pagerless/sveltekit`, for `src/hooks.server.ts` (and `src/hooks.client.ts`):
 *
 *   export { handleError } from "pagerless/sveltekit";
 *
 * SvelteKit sends every unexpected error to `handleError` (load functions, actions, endpoints,
 * rendering); 404s and other expected errors are not reported. To keep your own handler, wrap it:
 * `export const handleError = handleErrorWithPagerless(myHandler)`. In the browser, start the client
 * first with `init` from "pagerless/browser".
 */

export interface SvelteKitErrorInput {
  error: unknown;
  event?: {
    request?: { method?: string };
    url?: { pathname?: string };
    route?: { id?: string | null };
    platform?: unknown;
  };
  status?: number;
  message?: string;
}

function platformParts(platform: unknown): { env?: unknown; waitUntil?: (p: Promise<unknown>) => void } {
  const p = platform as { env?: unknown; context?: unknown; ctx?: unknown } | undefined;
  return {
    env: attempt(() => p?.env),
    waitUntil: waitUntilOf(attempt(() => p?.context)) ?? waitUntilOf(attempt(() => p?.ctx)),
  };
}

/** Reports the error; returns nothing, so SvelteKit's default message is kept. */
export function handleError(input: SvelteKitErrorInput): void {
  try {
    const event = input.event;
    const path = event?.route?.id ?? event?.url?.pathname;
    report(input.error, {
      framework: "sveltekit",
      route: routeOf(event?.request?.method, path ?? undefined),
      status: input.status,
      ...platformParts(attempt(() => event?.platform)),
    });
  } catch {
    // never throw into SvelteKit
  }
}

/** Reports, then calls your own handleError and returns what it returns. */
export function handleErrorWithPagerless<I extends SvelteKitErrorInput, R>(
  handler?: (input: I) => R,
): (input: I) => R | undefined {
  return (input: I) => {
    handleError(input);
    return handler ? handler(input) : undefined;
  };
}

export default handleError;
