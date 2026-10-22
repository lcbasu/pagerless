/**
 * Drives checkouts at a steady rate. Requests are fired on a fixed schedule (open loop), so a slow
 * shop doesn't lower the offered load: that is how real customers behave.
 */

export type TrafficStats = {
  sent: number;
  ok: number;
  failed: number;
  errors: number;
  byStatus: Record<string, number>;
};

export type TrafficDeps = {
  url: string;
  ratePerS: number;
  /** Stop after this many seconds; null runs until `signal` aborts. */
  durationS: number | null;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  onTick?: (s: TrafficStats) => void;
  tickMs?: number;
};

export async function runTraffic(d: TrafficDeps): Promise<TrafficStats> {
  if (!(d.ratePerS > 0)) throw new Error("rate must be > 0");
  const stats: TrafficStats = { sent: 0, ok: 0, failed: 0, errors: 0, byStatus: {} };
  const interval = 1000 / d.ratePerS;
  const start = d.now();
  const end = d.durationS === null ? Number.POSITIVE_INFINITY : start + d.durationS * 1000;
  const inflight = new Set<Promise<void>>();
  let lastTick = start;

  const one = async () => {
    try {
      const res = await d.fetch(new URL("/checkout", d.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ productId: "candle", quantity: 1 }),
      });
      await res.arrayBuffer();
      stats.byStatus[res.status] = (stats.byStatus[res.status] ?? 0) + 1;
      if (res.ok) stats.ok++;
      else stats.failed++;
    } catch {
      stats.errors++;
    }
  };

  for (let i = 0; ; i++) {
    const due = start + i * interval;
    if (due >= end || d.signal?.aborted) break;
    const wait = due - d.now();
    if (wait > 0) await d.sleep(wait);
    if (d.signal?.aborted) break;
    stats.sent++;
    const p = one().finally(() => inflight.delete(p));
    inflight.add(p);
    if (d.onTick && d.now() - lastTick >= (d.tickMs ?? 5000)) {
      lastTick = d.now();
      d.onTick({ ...stats, byStatus: { ...stats.byStatus } });
    }
  }
  await Promise.all(inflight);
  return stats;
}

export function parseArgs(argv: string[]): { rate: number; seconds: number | null; url: string } {
  const get = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const rate = Number(get("rate") ?? process.env.TRAFFIC_RATE ?? 5);
  const secondsRaw = get("seconds") ?? process.env.TRAFFIC_SECONDS;
  const seconds = secondsRaw === undefined ? null : Number(secondsRaw);
  const url = get("url") ?? process.env.SAMPLE_SHOP_URL ?? "http://localhost:3100";
  if (!(rate > 0)) throw new Error(`--rate must be a positive number, got ${get("rate")}`);
  if (seconds !== null && !(seconds > 0)) throw new Error(`--seconds must be a positive number, got ${secondsRaw}`);
  return { rate, seconds, url };
}
