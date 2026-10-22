import type { Env as ApiEnv } from "../src/env.js";

declare global {
  namespace Cloudflare {
    // `env` from "cloudflare:workers" in tests carries the bindings from wrangler.jsonc.
    interface Env extends ApiEnv {}
  }
}
