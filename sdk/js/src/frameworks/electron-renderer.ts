import { type BrowserOptions, init as initBrowser } from "../browser.js";
import type { Client } from "../client.js";

/**
 * `pagerless/electron/renderer`: a renderer is a web page, so this is the browser SDK with
 * tags.process = "renderer". Pass the key (a renderer has no environment variables).
 */
export function init(options: BrowserOptions = {}): Client | undefined {
  return initBrowser({ ...options, tags: { process: "renderer", ...options.tags } });
}

export default init;
