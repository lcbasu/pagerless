import { newCanaryId, sendCanary } from "./canary.js";
import type { Config } from "./config.js";
import { type ChannelOutcome, type Fetch, notifyRecovery, outageMessage, page, recoveryMessage } from "./pager.js";

/**
 * Watchdog state machine over Durable Object SQLite. All time and I/O is injected so the
 * same code runs in the DO and in tests with a fake clock and fake providers.
 *
 * Outage lifecycle: a canary passes its deadline unacked → one outage opens and pages now;
 * while the operator has not acknowledged it, re-pages back off exponentially; the first
 * on-time canary ack closes it and sends one recovery message.
 */

export type Deps = { fetch: Fetch; now: () => number; random: (n: number) => Uint8Array };

export type StatusReport = {
  now: number;
  healthy: boolean;
  lastSent: { id: string; at: number; ok: boolean } | null;
  lastAcked: { id: string; sentAt: number; ackedAt: number; latencyMs: number } | null;
  lastHour: { sent: number; acked: number; missed: number; p50Ms: number | null; p99Ms: number | null };
  outage: { startedAt: number; pages: number; acknowledgedAt: number | null } | null;
};

export type AckOutcome =
  | { status: "unknown" }
  | { status: "duplicate" }
  | { status: "recorded"; latencyMs: number; onTime: boolean; recovered: boolean };

type OutageRow = {
  id: number;
  started_at: number;
  pages: number;
  next_page_at: number;
  operator_acked_at: number | null;
};

const HOUR_MS = 3_600_000;
const RETENTION_MS = 7 * 24 * HOUR_MS;
/** When every paging channel failed, try again soon rather than waiting out the backoff. */
const FAILED_PAGE_RETRY_MS = 30_000;

export function repageDelayMs(pagesSent: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** Math.max(0, pagesSent - 1), maxMs);
}

/** Nearest-rank percentile over an ascending array. */
export function percentile(sortedAsc: number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const i = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[i] ?? null;
}

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS canaries (
  id TEXT PRIMARY KEY,
  sent_at INTEGER NOT NULL,
  send_ok INTEGER,
  send_detail TEXT,
  acked_at INTEGER,
  missed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS canaries_sent_at ON canaries (sent_at);
CREATE TABLE IF NOT EXISTS outages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  pages INTEGER NOT NULL DEFAULT 0,
  next_page_at INTEGER NOT NULL,
  operator_acked_at INTEGER,
  operator_acked_via TEXT,
  recovered_at INTEGER
);
CREATE TABLE IF NOT EXISTS notifications (
  outage_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  channel TEXT NOT NULL,
  ok INTEGER NOT NULL,
  detail TEXT NOT NULL
);
`;

export class WatchdogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchdogError";
  }
}

export class Watchdog {
  constructor(
    private readonly sql: SqlStorage,
    private readonly cfg: Config,
    private readonly deps: Deps,
  ) {
    sql.exec(SCHEMA);
  }

  /** Cron: send one canary, then evaluate deadlines. Returns when the next check is due. */
  async tick(): Promise<number | null> {
    const now = this.deps.now();
    const id = newCanaryId(now, this.deps.random);
    // Recorded before sending so a crash mid-send still counts toward a missed deadline.
    this.sql.exec("INSERT INTO canaries (id, sent_at) VALUES (?, ?)", id, now);
    const r = await sendCanary(this.deps.fetch, this.cfg, id, now);
    this.sql.exec("UPDATE canaries SET send_ok = ?, send_detail = ? WHERE id = ?", r.ok ? 1 : 0, r.detail, id);
    if (!r.ok) console.warn(JSON.stringify({ msg: "canary send failed", id, detail: r.detail }));
    this.sql.exec("DELETE FROM canaries WHERE sent_at < ?", now - RETENTION_MS);
    return this.check();
  }

  /** Marks missed canaries, opens an outage, pages and re-pages. Returns the next wake time. */
  async check(): Promise<number | null> {
    const now = this.deps.now();
    const missed = this.sql
      .exec<{ id: string; sent_at: number }>(
        "SELECT id, sent_at FROM canaries WHERE acked_at IS NULL AND missed = 0 AND sent_at <= ? ORDER BY sent_at",
        now - this.cfg.ackTimeoutMs,
      )
      .toArray();
    if (missed.length > 0) {
      this.sql.exec(
        "UPDATE canaries SET missed = 1 WHERE acked_at IS NULL AND missed = 0 AND sent_at <= ?",
        now - this.cfg.ackTimeoutMs,
      );
      const first = missed[0];
      if (first && !this.openOutage()) {
        this.sql.exec("INSERT INTO outages (started_at, next_page_at) VALUES (?, ?)", first.sent_at, now);
        console.error(JSON.stringify({ msg: "canary missed: outage opened", canary: first.id, at: now }));
      }
    }

    const outage = this.openOutage();
    if (outage && outage.operator_acked_at === null && outage.next_page_at <= now) {
      await this.sendPage(outage, now);
    }
    return this.nextWake();
  }

  async ack(canaryId: string): Promise<AckOutcome> {
    const now = this.deps.now();
    const row = this.sql
      .exec<{ sent_at: number; acked_at: number | null }>(
        "SELECT sent_at, acked_at FROM canaries WHERE id = ?",
        canaryId,
      )
      .toArray()[0];
    if (!row) return { status: "unknown" };
    if (row.acked_at !== null) return { status: "duplicate" };
    this.sql.exec("UPDATE canaries SET acked_at = ? WHERE id = ?", now, canaryId);
    const latencyMs = now - row.sent_at;
    const onTime = latencyMs <= this.cfg.ackTimeoutMs;
    const outage = this.openOutage();
    // Late acks prove nothing about "now": only an on-time canary sent during the outage ends it.
    const recovered = onTime && outage !== null && row.sent_at >= outage.started_at;
    if (recovered && outage) await this.recover(outage, now);
    return { status: "recorded", latencyMs, onTime, recovered };
  }

  /** The operator has seen it: stop re-paging this outage (recovery message still goes out). */
  operatorAck(via: "call" | "api"): boolean {
    const outage = this.openOutage();
    if (!outage || outage.operator_acked_at !== null) return false;
    this.sql.exec(
      "UPDATE outages SET operator_acked_at = ?, operator_acked_via = ? WHERE id = ?",
      this.deps.now(),
      via,
      outage.id,
    );
    return true;
  }

  status(): StatusReport {
    const now = this.deps.now();
    const last = this.sql
      .exec<{ id: string; sent_at: number; send_ok: number | null }>(
        "SELECT id, sent_at, send_ok FROM canaries ORDER BY sent_at DESC LIMIT 1",
      )
      .toArray()[0];
    const lastAcked = this.sql
      .exec<{ id: string; sent_at: number; acked_at: number }>(
        "SELECT id, sent_at, acked_at FROM canaries WHERE acked_at IS NOT NULL ORDER BY acked_at DESC LIMIT 1",
      )
      .toArray()[0];
    const hour = this.sql
      .exec<{ sent_at: number; acked_at: number | null; missed: number }>(
        "SELECT sent_at, acked_at, missed FROM canaries WHERE sent_at >= ?",
        now - HOUR_MS,
      )
      .toArray();
    const latencies = hour.flatMap((r) => (r.acked_at === null ? [] : [r.acked_at - r.sent_at])).sort((a, b) => a - b);
    const outage = this.openOutage();
    return {
      now,
      healthy: outage === null,
      lastSent: last ? { id: last.id, at: last.sent_at, ok: last.send_ok === 1 } : null,
      lastAcked: lastAcked
        ? {
            id: lastAcked.id,
            sentAt: lastAcked.sent_at,
            ackedAt: lastAcked.acked_at,
            latencyMs: lastAcked.acked_at - lastAcked.sent_at,
          }
        : null,
      lastHour: {
        sent: hour.length,
        acked: latencies.length,
        missed: hour.filter((r) => r.missed === 1).length,
        p50Ms: percentile(latencies, 50),
        p99Ms: percentile(latencies, 99),
      },
      outage: outage
        ? { startedAt: outage.started_at, pages: outage.pages, acknowledgedAt: outage.operator_acked_at }
        : null,
    };
  }

  nextWake(): number | null {
    const pending = this.sql
      .exec<{ s: number | null }>("SELECT MIN(sent_at) AS s FROM canaries WHERE acked_at IS NULL AND missed = 0")
      .toArray()[0]?.s;
    const outage = this.openOutage();
    const times = [
      pending == null ? null : pending + this.cfg.ackTimeoutMs,
      outage && outage.operator_acked_at === null ? outage.next_page_at : null,
    ].filter((t): t is number => t !== null);
    return times.length ? Math.min(...times) : null;
  }

  private openOutage(): OutageRow | null {
    return (
      this.sql
        .exec<OutageRow>(
          "SELECT id, started_at, pages, next_page_at, operator_acked_at FROM outages WHERE recovered_at IS NULL ORDER BY id DESC LIMIT 1",
        )
        .toArray()[0] ?? null
    );
  }

  private async sendPage(outage: OutageRow, now: number): Promise<void> {
    const n = outage.pages + 1;
    const msg = outageMessage(outage.started_at, this.cfg.ackTimeoutMs, n, `${this.cfg.publicUrl}/status`);
    const outcomes = await page(this.deps.fetch, this.cfg, msg);
    this.log(outage.id, now, n === 1 ? "page" : "repage", outcomes);
    if (outcomes.some((o) => o.ok)) {
      const next = now + repageDelayMs(n, this.cfg.repageBaseMs, this.cfg.repageMaxMs);
      this.sql.exec("UPDATE outages SET pages = ?, next_page_at = ? WHERE id = ?", n, next, outage.id);
    } else {
      // Nobody has been reached. Get louder: retry soon, and fail the invocation so it shows up.
      this.sql.exec(
        "UPDATE outages SET next_page_at = ? WHERE id = ?",
        now + Math.min(FAILED_PAGE_RETRY_MS, this.cfg.repageBaseMs),
        outage.id,
      );
      throw new WatchdogError(
        `every paging channel failed: ${outcomes.map((o) => `${o.channel} ${o.detail}`).join("; ")}`,
      );
    }
  }

  private async recover(outage: OutageRow, now: number): Promise<void> {
    // Close first: a second ack racing this one must not send a second recovery message.
    this.sql.exec("UPDATE outages SET recovered_at = ? WHERE id = ?", now, outage.id);
    console.log(
      JSON.stringify({ msg: "canaries flowing again: outage closed", startedAt: outage.started_at, at: now }),
    );
    if (outage.pages === 0) return; // Nobody was told about it, so there is nothing to take back.
    const outcomes = await notifyRecovery(this.deps.fetch, this.cfg, recoveryMessage(outage.started_at, now));
    this.log(outage.id, now, "recovery", outcomes);
  }

  private log(outageId: number, at: number, kind: string, outcomes: ChannelOutcome[]): void {
    for (const o of outcomes) {
      this.sql.exec(
        "INSERT INTO notifications (outage_id, at, kind, channel, ok, detail) VALUES (?, ?, ?, ?, ?, ?)",
        outageId,
        at,
        kind,
        o.channel,
        o.ok ? 1 : 0,
        o.detail,
      );
    }
    console.log(JSON.stringify({ msg: `watchdog ${kind}`, outageId, outcomes }));
  }

  notifications(): Array<{ kind: string; channel: string; ok: number; at: number; detail: string }> {
    return this.sql
      .exec<{ kind: string; channel: string; ok: number; at: number; detail: string }>(
        "SELECT kind, channel, ok, at, detail FROM notifications ORDER BY rowid",
      )
      .toArray();
  }
}
