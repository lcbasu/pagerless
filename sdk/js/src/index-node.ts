/**
 * `pagerless` on Node. Same API as the edge build; `init` also installs the Node hooks
 * (uncaught errors, unhandled rejections, HTTP server status and latency, failing outbound calls,
 * flush on shutdown) unless `instrument: false`.
 */
import { checkIn, monitor } from "./checkin.js";
import type { Client } from "./client.js";
import { withPagerless } from "./edge.js";
import { capture, close, event, flush, init as initClient } from "./global.js";
import { installNode } from "./node.js";
import type { PagerlessOptions } from "./types.js";

export * from "./api.js";

export interface NodeOptions extends PagerlessOptions {
  /** Install process and diagnostics_channel hooks. Default true. */
  instrument?: boolean;
}

/** Starts Pagerless. Without a key (option or PAGERLESS_KEY) it stays off and returns undefined. */
export function init(options: NodeOptions = {}): Client | undefined {
  const { instrument, ...rest } = options;
  const client = initClient(rest);
  if (client && instrument !== false) installNode();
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
