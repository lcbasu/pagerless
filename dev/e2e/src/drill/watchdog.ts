import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import { REPO_ROOT, urls } from "../config.js";
import { Http } from "../http.js";

/**
 * cloud/watchdog (:8790) as the drill drives it. Locally Cloudflare does not fire crons, so the
 * drill plays the per-minute cron with wrangler's /cdn-cgi/local/scheduled; the ack deadline and
 * re-pages run on the watchdog's own Durable Object alarms, as in production.
 */

export const WATCHDOG_VARS = resolve(REPO_ROOT, "cloud/watchdog/.dev.vars");

export function watchdogVars(): { oncallPhone: string; operatorAckToken: string; ackTimeoutS: number } {
  if (!existsSync(WATCHDOG_VARS)) throw new Error(`${WATCHDOG_VARS} missing (make dev creates it)`);
  const v = parseEnv(readFileSync(WATCHDOG_VARS, "utf8"));
  if (!v.ONCALL_PHONE || !v.OPERATOR_ACK_TOKEN)
    throw new Error(`ONCALL_PHONE / OPERATOR_ACK_TOKEN missing in ${WATCHDOG_VARS}`);
  return {
    oncallPhone: v.ONCALL_PHONE,
    operatorAckToken: v.OPERATOR_ACK_TOKEN,
    ackTimeoutS: Number(v.ACK_TIMEOUT_S ?? 60),
  };
}

export const WatchdogStatus = z.looseObject({
  healthy: z.boolean(),
  lastSent: z.looseObject({ id: z.string(), at: z.number(), ok: z.boolean() }).nullable(),
  lastAcked: z.looseObject({ id: z.string(), sentAt: z.number(), ackedAt: z.number() }).nullable(),
  outage: z.looseObject({ startedAt: z.number().optional() }).nullable(),
});
export type WatchdogStatus = z.infer<typeof WatchdogStatus>;

export class Watchdog {
  readonly http = new Http({ base: urls.watchdog, owner: "cloud/watchdog" });
  status(): Promise<WatchdogStatus> {
    return this.http.get("/status", WatchdogStatus);
  }
  /** One cron run (send a canary, then check deadlines). Bounded: a hung ingest must not hang the drill. */
  async tick(timeoutMs = 10_000): Promise<void> {
    await fetch(`${urls.watchdog}/cdn-cgi/local/scheduled`, { signal: AbortSignal.timeout(timeoutMs) }).then(
      (r) => r.arrayBuffer(),
      () => undefined,
    );
  }
  /** The operator's "I'm on it": stops re-pages for the open outage. */
  async operatorAck(token: string): Promise<boolean> {
    const r = await new Http({
      base: urls.watchdog,
      owner: "cloud/watchdog",
      headers: () => ({ authorization: `Bearer ${token}` }),
    }).post("/outage/ack", z.object({ acknowledged: z.boolean() }));
    return r.acknowledged;
  }
}
