/**
 * `pagerless` for edge runtimes and browsers (Cloudflare Workers, Vercel Edge, and any bundle built
 * without the node condition), and for Bun and Deno. `init` starts the client; on Bun and Deno it
 * also installs their error hooks (runtimes.ts); elsewhere nothing global is patched.
 */
import { checkIn, monitor } from "./checkin.js";
import type { Client } from "./client.js";
import { withPagerless } from "./edge.js";
import { capture, close, event, flush, init as initClient } from "./global.js";
import { installRuntimeHooks } from "./runtimes.js";
import type { PagerlessOptions } from "./types.js";

export * from "./api.js";

/** Starts Pagerless. Without a key (option or PAGERLESS_KEY) it stays off and returns undefined. */
export function init(options?: PagerlessOptions): Client | undefined {
  const client = initClient(options);
  if (client) installRuntimeHooks();
  return client;
}

const pagerless: {
  init: typeof init;
  capture: typeof capture;
  event: typeof event;
  flush: typeof flush;
  close: typeof close;
  withPagerless: typeof withPagerless;
  checkIn: typeof checkIn;
  monitor: typeof monitor;
} = { init, capture, event, flush, close, withPagerless, checkIn, monitor };

export default pagerless;
