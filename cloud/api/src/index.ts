import { createApp } from "./app.js";
import type { Env } from "./env.js";

export { DirectoryDO } from "./directory.js";

const app = createApp();

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
