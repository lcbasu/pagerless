import { instrumentGlobalFetch } from "../edge.js";
import { getClient, init } from "../global.js";
import { attempt, report, sendSoon, started } from "./core.js";

/**
 * `pagerless/next`, for `instrumentation.ts`:
 *
 *   export { register, onRequestError } from "pagerless/next";
 *
 * Next.js catches errors in pages, layouts, route handlers, server actions and middleware and turns
 * them into error pages, so no process hook ever sees them; `onRequestError` (Next 15+) does, for the
 * app and pages routers, on the Node and edge runtimes. On Node the package's node build has already
 * installed the process hooks by the time `register` runs.
 */

/** Next's request info for onRequestError. */
export interface NextRequestInfo {
  path?: string;
  method?: string;
  headers?: unknown;
}

/** Next's context for onRequestError. */
export interface NextErrorContext {
  routerKind?: "Pages Router" | "App Router" | string;
  /** "/blog/[slug]" */
  routePath?: string;
  routeType?: "render" | "route" | "action" | "middleware" | "proxy" | string;
  renderSource?: string;
  revalidateReason?: string;
}

/** Control flow Next throws on purpose (redirect(), notFound(), dynamic bailouts), never a failure. */
const NEXT_CONTROL =
  /^(NEXT_REDIRECT|NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING)/;

function nextRuntime(): string | undefined {
  return attempt(
    () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NEXT_RUNTIME,
  );
}

/** Starts Pagerless when the Next server starts (from PAGERLESS_KEY). */
export async function register(): Promise<void> {
  try {
    if (getClient()) return;
    if (nextRuntime() === "edge") {
      // No timers on the edge runtime: each report is sent as it happens.
      init({ timers: false });
      instrumentGlobalFetch();
    } else started();
  } catch {
    // Never break the server's start.
  }
}

/** Vercel's request context (its waitUntil), when present. */
function vercelWaitUntil(): ((p: Promise<unknown>) => void) | undefined {
  return attempt(() => {
    const holder = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as
      | { get?: () => { waitUntil?: (p: Promise<unknown>) => void } | undefined }
      | undefined;
    const ctx = holder?.get?.();
    return typeof ctx?.waitUntil === "function" ? (p: Promise<unknown>) => ctx.waitUntil?.(p) : undefined;
  });
}

/** Next.js 15+ calls this for every server error it catches. Resolves once the report is sent (edge) or queued. */
export async function onRequestError(
  error: unknown,
  request?: NextRequestInfo,
  context?: NextErrorContext,
): Promise<void> {
  try {
    const digest = (error as { digest?: unknown } | null)?.digest;
    if (typeof digest === "string" && NEXT_CONTROL.test(digest)) return;
    const method = typeof request?.method === "string" ? request.method.toUpperCase() : undefined;
    const path = context?.routePath ?? request?.path?.replace(/[?#].*$/, "");
    const tags: Record<string, string> = {
      router: context?.routerKind === "Pages Router" ? "pages" : "app",
    };
    if (context?.routeType) tags.route_type = context.routeType;
    if (context?.renderSource) tags.render_source = context.renderSource;
    const fp = report(error, {
      framework: "next",
      route: path ? (method ? `${method} ${path}` : path) : undefined,
      tags,
    });
    const client = getClient();
    if (fp && client) await sendSoon(client, vercelWaitUntil());
  } catch {
    // Never break Next's own error handling.
  }
}

const pagerless: { register: typeof register; onRequestError: typeof onRequestError } = { register, onRequestError };

export default pagerless;
