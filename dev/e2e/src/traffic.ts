import { runTraffic, type TrafficStats } from "@pagerless/sample-shop/src/traffic.js";
import { urls } from "./config.js";

/**
 * Checkout traffic in the background for the length of the night, using the sample shop's own
 * open-loop driver (the same one `pnpm --filter @pagerless/sample-shop traffic` runs).
 */
export type Traffic = { stop: () => Promise<TrafficStats> };

export function startTraffic(ratePerS: number, url: string = urls.shop): Traffic {
  const ac = new AbortController();
  const done = runTraffic({
    url,
    ratePerS,
    durationS: null,
    fetch,
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    signal: ac.signal,
  });
  return {
    stop: async () => {
      ac.abort();
      return done;
    },
  };
}
