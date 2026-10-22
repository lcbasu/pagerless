import { DurableObject } from "cloudflare:workers";
import { type Env, loadConfig } from "./config.js";
import { type AckOutcome, type Deps, type StatusReport, Watchdog } from "./watchdog.js";

export const WATCHDOG_NAME = "global";

const realDeps: Deps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  random: (n) => crypto.getRandomValues(new Uint8Array(n)),
};

/** One instance (name "global"), placed by location hint away from core's region (D-5). */
export class WatchdogDO extends DurableObject<Env> {
  private core: Watchdog | null = null;

  private get wd(): Watchdog {
    // Config is loaded lazily so a misconfigured deploy fails loudly on first use, with field names only.
    this.core ??= new Watchdog(this.ctx.storage.sql, loadConfig(this.env), realDeps);
    return this.core;
  }

  /** Runs a step, then arms the alarm for the next deadline even if the step threw. */
  private async step<T>(fn: (wd: Watchdog) => Promise<T> | T): Promise<T> {
    try {
      return await fn(this.wd);
    } finally {
      await this.arm();
    }
  }

  private async arm(): Promise<void> {
    if (!this.core) return;
    const next = this.core.nextWake();
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  async tick(): Promise<void> {
    await this.step((wd) => wd.tick());
  }

  async ack(canaryId: string): Promise<AckOutcome> {
    return this.step((wd) => wd.ack(canaryId));
  }

  async operatorAck(via: "call" | "api"): Promise<boolean> {
    return this.step((wd) => wd.operatorAck(via));
  }

  async status(): Promise<StatusReport> {
    return this.wd.status();
  }

  override async alarm(): Promise<void> {
    await this.step((wd) => wd.check());
  }
}

export function watchdogStub(env: Env, locationHint: DurableObjectLocationHint): DurableObjectStub<WatchdogDO> {
  return env.WATCHDOG.get(env.WATCHDOG.idFromName(WATCHDOG_NAME), {
    locationHint,
  });
}
