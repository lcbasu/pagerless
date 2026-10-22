/**
 * pnpm --filter @pagerless/sample-shop traffic -- --rate 20 --seconds 60 [--url http://localhost:3100]
 * Without --seconds it runs until Ctrl-C. Prints a line every 5 s and a summary at the end.
 */
import { sleep } from "@pagerless/dev-kit";
import { parseArgs, runTraffic, type TrafficStats } from "../src/traffic.js";

const args = parseArgs(process.argv.slice(2));
const ac = new AbortController();
process.once("SIGINT", () => ac.abort());
process.once("SIGTERM", () => ac.abort());

const line = (s: TrafficStats) => {
  const done = s.ok + s.failed;
  const rate = done ? ((s.failed / done) * 100).toFixed(1) : "0.0";
  return `sent ${s.sent} · ok ${s.ok} · failed ${s.failed} (${rate}%) · network errors ${s.errors} · ${JSON.stringify(s.byStatus)}`;
};

console.log(
  `[traffic] ${args.rate} checkouts/s → ${args.url}${args.seconds ? ` for ${args.seconds}s` : " (Ctrl-C to stop)"}`,
);
const stats = await runTraffic({
  url: args.url,
  ratePerS: args.rate,
  durationS: args.seconds,
  fetch,
  now: Date.now,
  sleep,
  signal: ac.signal,
  onTick: (s) => console.log(`[traffic] ${line(s)}`),
});
console.log(`[traffic] done: ${line(stats)}`);
if (stats.errors > 0 && stats.ok + stats.failed === 0) process.exitCode = 1;
