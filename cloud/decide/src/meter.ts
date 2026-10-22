/**
 * Helper AI allowance (D-8). The account's monthly allowance lives in core (AccountDO); this
 * library only reads what is left and reports what it spent. Units are the implementer's
 * choice (e.g. micro-dollars); `usage` carries raw tokens so core can price them.
 */

export type AiUsage = { model: string; inputTokens: number; outputTokens: number };

export interface Meter {
  /** Allowance left. Zero or less means exhausted: skip Jev and Claude. */
  remaining(): Promise<number>;
  /** Record spend for one model call. */
  charge(usage: AiUsage): Promise<void>;
}

/** In-memory meter for tests and local dev. Charges one unit per call by default. */
export class MemoryMeter implements Meter {
  readonly charges: AiUsage[] = [];

  constructor(
    private left: number,
    private readonly price: (u: AiUsage) => number = () => 1,
  ) {}

  async remaining(): Promise<number> {
    return this.left;
  }

  async charge(usage: AiUsage): Promise<void> {
    this.charges.push(usage);
    this.left -= this.price(usage);
  }
}

/** A meter with no limit, for self-hosted or paid plans. */
export const unlimitedMeter: Meter = {
  remaining: async () => Number.POSITIVE_INFINITY,
  charge: async () => {},
};
