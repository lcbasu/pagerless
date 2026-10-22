/** Typed errors. Every one of them makes the cascade louder (tell), never quieter. */

export class DecideError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The model declined (stop_reason "refusal"), after any server-side fallback. */
export class RefusalError extends DecideError {
  constructor(
    readonly model: string,
    readonly category: string | null,
  ) {
    super(`${model} declined${category ? ` (${category})` : ""}`);
  }
}

/** The model hit max_tokens; the output is incomplete and is not read. */
export class TruncatedError extends DecideError {
  constructor(readonly model: string) {
    super(`${model} stopped at max_tokens`);
  }
}

/** The model's output was not valid JSON or failed schema validation. */
export class OutputInvalidError extends DecideError {}

/** A call failed at the transport or API level (timeout, 5xx, 429, auth). */
export class ModelUnavailableError extends DecideError {}

/** AI=replay and no fixture matches the input. */
export class ReplayMissError extends DecideError {
  constructor(readonly key: string) {
    super(`no replay fixture for key ${key.slice(0, 12)}…`);
  }
}

/** Missing key or bad mode at startup. */
export class ConfigError extends DecideError {}

export function errorSummary(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`.slice(0, 300);
  return String(e).slice(0, 300);
}
