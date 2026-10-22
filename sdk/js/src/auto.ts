/**
 * `import "pagerless/auto"` on edge runtimes, Bun and Deno. On Bun and Deno it also installs their
 * process-wide error hooks (runtimes.ts). There is no process-wide error hook on Workers or
 * Vercel Edge, so this starts the client when env vars are visible (Vercel Edge exposes
 * process.env; on Workers `withPagerless` starts it from the handler's env), reports failing
 * outbound fetches, and re-exports `withPagerless` for the handler.
 */

import { detectRuntime } from "./config.js";
import { instrumentGlobalFetch } from "./edge.js";
import { getClient, init } from "./global.js";
import { installRuntimeHooks } from "./runtimes.js";

const runtime = detectRuntime();
if (runtime === "bun" || runtime === "deno") {
  // Long-running servers: timers on (the default there), and their own hooks.
  if (getClient() || init()) installRuntimeHooks();
} else {
  if (!getClient()) init({ timers: false });
  instrumentGlobalFetch();
}

export * from "./api.js";
