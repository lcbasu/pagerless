/**
 * Polling with a deadline. Every wait in the scenario goes through here, so a timeout always says
 * what it was waiting for and what it last saw (never a bare "timed out").
 */

export class WaitTimeout extends Error {
  constructor(
    readonly what: string,
    readonly ms: number,
    readonly last: unknown,
    readonly lastError: unknown,
  ) {
    const seen = lastError
      ? `last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
      : `last seen: ${describe(last)}`;
    super(`Timed out after ${Math.round(ms / 100) / 10}s waiting for ${what}; ${seen}`);
    this.name = "WaitTimeout";
  }
}

function describe(v: unknown): string {
  if (v === undefined) return "nothing yet";
  try {
    const s = JSON.stringify(v);
    return s.length > 600 ? `${s.slice(0, 600)}…` : s;
  } catch {
    return String(v);
  }
}

export type WaitDeps = { now: () => number; sleep: (ms: number) => Promise<void> };

export const realClock: WaitDeps = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export type WaitOptions = {
  what: string;
  timeoutMs: number;
  intervalMs?: number;
  /** Errors thrown by `probe` are retried until the deadline unless this says otherwise. */
  retryOn?: (e: unknown) => boolean;
};

/**
 * Calls `probe` until `done(value)` is true. Returns that value. `probe` errors are kept and
 * retried (a piece may still be warming up) unless `retryOn` rejects them.
 */
export async function waitFor<T>(
  probe: () => Promise<T>,
  done: (v: T) => boolean,
  o: WaitOptions,
  d: WaitDeps = realClock,
): Promise<T> {
  const start = d.now();
  const interval = o.intervalMs ?? 500;
  let last: T | undefined;
  let lastError: unknown = null;
  for (;;) {
    try {
      const v = await probe();
      last = v;
      lastError = null;
      if (done(v)) return v;
    } catch (e) {
      if (o.retryOn && !o.retryOn(e)) throw e;
      lastError = e;
    }
    const elapsed = d.now() - start;
    if (elapsed >= o.timeoutMs) throw new WaitTimeout(o.what, elapsed, last, lastError);
    await d.sleep(Math.min(interval, Math.max(0, o.timeoutMs - elapsed)));
  }
}
