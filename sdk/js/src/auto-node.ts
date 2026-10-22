/**
 * `import "pagerless/auto"` on Node: reads PAGERLESS_KEY (and PAGERLESS_ENDPOINT, PAGERLESS_SERVICE,
 * PAGERLESS_ENV, PAGERLESS_RELEASE) and installs every Node hook. Without a key it does nothing.
 */
import { getClient, init } from "./global.js";
import { installNode } from "./node.js";

if (getClient() || init()) installNode();

export * from "./api.js";
