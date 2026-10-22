import type { AiUsage, Meter } from "@pagerless/decide";

/**
 * Helper AI allowance (D-8), stored in the AccountDO. Units are micro-dollars; the allowance
 * resets each calendar month (UTC). Prices per million tokens follow D-7 for Opus; smaller
 * models are priced conservatively high so the allowance never under-counts.
 */
export const DEFAULT_MONTHLY_ALLOWANCE_MICRO_USD = 2_000_000;

export function priceMicroUsd(u: AiUsage): number {
  const m = u.model.toLowerCase();
  // $ per million tokens = micro-dollars per token.
  const [inP, outP] = m.includes("opus") ? [4, 20] : m.includes("sonnet") ? [3, 15] : [1, 5];
  return Math.ceil(Math.max(0, u.inputTokens) * inP + Math.max(0, u.outputTokens) * outP);
}

export function monthKey(now: number): string {
  const d = new Date(now);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Meter over the DO's SQLite meta table. Reads and writes are synchronous, so charges never race. */
export class SqlMeter implements Meter {
  constructor(
    private readonly sql: SqlStorage,
    private readonly now: () => number,
    private readonly allowance: number,
  ) {}

  private spent(): number {
    const row = this.sql
      .exec<{ v: string }>("SELECT v FROM meta WHERE k = ?", `ai_spent:${monthKey(this.now())}`)
      .toArray()[0];
    return row ? Number(row.v) : 0;
  }

  async remaining(): Promise<number> {
    return this.allowance - this.spent();
  }

  async charge(usage: AiUsage): Promise<void> {
    const key = `ai_spent:${monthKey(this.now())}`;
    this.sql.exec(
      `INSERT INTO meta (k, v) VALUES (?, ?)
       ON CONFLICT(k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + CAST(excluded.v AS INTEGER) AS TEXT)`,
      key,
      String(priceMicroUsd(usage)),
    );
  }
}
