import type { Env as IngestEnv } from "./env.js";

declare global {
  namespace Cloudflare {
    // `env` from "cloudflare:workers" in tests carries the bindings from wrangler.jsonc.
    interface Env extends IngestEnv {}
    // Types `exports.default` from "cloudflare:workers" (what `wrangler types` would generate).
    interface GlobalProps {
      mainModule: typeof import("./index.js");
    }
  }
}
