/**
 * `import "pagerless/auto"` on edge runtimes. There is no process-wide error hook on Workers or
 * Vercel Edge, so this starts the client when env vars are visible (Vercel Edge exposes
 * process.env; on Workers `withPagerless` starts it from the handler's env), reports failing
 * outbound fetches, and re-exports `withPagerless` for the handler.
 */
import { instrumentGlobalFetch } from "./edge.js";
import { getClient, init } from "./global.js";

if (!getClient()) init({ timers: false });
instrumentGlobalFetch();

export * from "./api.js";
