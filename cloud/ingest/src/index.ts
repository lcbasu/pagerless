import { createIngest } from "./app.js";
import type { Env } from "./env.js";

export { createIngest } from "./app.js";
export type { Env } from "./env.js";

/** One app per isolate: the dedupe LRU, key cache and fallback buckets live here. */
const app = createIngest({ now: () => Date.now(), randomId: () => crypto.randomUUID() });

export default {
  fetch: (req, env) => app.fetch(req, env),
} satisfies ExportedHandler<Env>;
