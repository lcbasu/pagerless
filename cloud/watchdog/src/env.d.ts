// Types the `env` from "cloudflare:test" (Cloudflare.Env) as this Worker's Env.
type WatchdogEnv = import("./config.js").Env;
declare namespace Cloudflare {
  interface Env extends WatchdogEnv {}
}
