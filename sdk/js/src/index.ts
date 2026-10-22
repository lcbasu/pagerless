/**
 * `pagerless` for edge runtimes and browsers (Cloudflare Workers, Vercel Edge, and any bundle built
 * without the node condition). `init` starts the client; nothing global is patched.
 */
import { checkIn, monitor } from "./checkin.js";
import type { Client } from "./client.js";
import { withPagerless } from "./edge.js";
import { capture, close, event, flush, init as initClient } from "./global.js";
import type { PagerlessOptions } from "./types.js";

export * from "./api.js";

/** Starts Pagerless. Without a key (option or PAGERLESS_KEY) it stays off and returns undefined. */
export function init(options?: PagerlessOptions): Client | undefined {
  return initClient(options);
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
