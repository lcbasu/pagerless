import { Client } from "./client.js";
import { resolveConfig } from "./config.js";
import type { CaptureContext, EventInput, PagerlessOptions } from "./types.js";

/**
 * One client per process/isolate, kept on globalThis under a registered symbol so the ESM and CJS
 * builds (and `pagerless` + `pagerless/auto`) share it instead of double-reporting.
 */
const CLIENT = Symbol.for("pagerless.client");
const LAZY_TRIED = Symbol.for("pagerless.lazyTried");
const REPORTED = Symbol.for("pagerless.reported");
/** Set on a wrapped global fetch, pointing at the original, so our own sends are never instrumented. */
export const ORIGINAL_FETCH: unique symbol = Symbol.for("pagerless.originalFetch") as never;

type Store = { [CLIENT]?: Client; [LAZY_TRIED]?: boolean; [REPORTED]?: WeakSet<object> };

function store(): Store {
  return globalThis as unknown as Store;
}

export function getClient(): Client | undefined {
  return store()[CLIENT];
}

/**
 * Swaps in a client built by an entry point with its own wiring (`pagerless/extension`), or removes
 * the current one (undefined). The previous client is not flushed: the caller decides.
 */
export function setClient(client: Client | undefined): void {
  const s = store();
  if (client) s[CLIENT] = client;
  else delete s[CLIENT];
}

/**
 * True when this error object was already reported. A framework hook and a process hook can both see
 * the same error (Next's onRequestError, then an unhandled rejection): it is sent once. Shared by
 * every build through globalThis, like the client.
 */
export function alreadyReported(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const s = store();
  const seen = s[REPORTED] ?? new WeakSet<object>();
  s[REPORTED] = seen;
  if (seen.has(err)) return true;
  seen.add(err);
  return false;
}

export function platformFetch(): typeof fetch | undefined {
  const f = (globalThis as { fetch?: typeof fetch }).fetch;
  if (typeof f !== "function") return undefined;
  const original = (f as unknown as Record<symbol, unknown>)[ORIGINAL_FETCH];
  const raw = (typeof original === "function" ? original : f) as typeof fetch;
  // Bind through a plain closure so the runtime sees a detached call (no "Illegal invocation").
  return (input, init) => raw(input, init);
}

/**
 * Starts Pagerless. Without a key (option or PAGERLESS_KEY) it stays off and returns undefined.
 * Calling it again replaces the running client after flushing it.
 */
export function init(options: PagerlessOptions = {}): Client | undefined {
  try {
    const config = resolveConfig(options);
    if (!config) return undefined;
    const doFetch = options.fetch ?? platformFetch();
    if (!doFetch) return undefined;
    const previous = getClient();
    const client = new Client(config, {
      fetch: doFetch,
      now: options.now ?? (() => Date.now()),
      random: options.random ?? Math.random,
    });
    store()[CLIENT] = client;
    if (previous) void previous.close();
    client.start();
    return client;
  } catch {
    return undefined;
  }
}

/** Current client, or one started from environment variables on first use. */
export function ensureClient(): Client | undefined {
  const s = store();
  const existing = s[CLIENT];
  if (existing || s[LAZY_TRIED]) return existing;
  s[LAZY_TRIED] = true;
  return init();
}

/** Test helper: forget the global client without sending anything. */
export function resetForTests(): void {
  const s = store();
  delete s[CLIENT];
  delete s[LAZY_TRIED];
}

/** Report an error. Returns its grouping fingerprint, or undefined when Pagerless is off. Never throws. */
export function capture(error: unknown, context?: CaptureContext): string | undefined {
  try {
    return ensureClient()?.capture(error, context);
  } catch {
    return undefined;
  }
}

/** "Tell me when X happens": a custom event with its own loudness. Never throws. */
export function event(input: EventInput): string | undefined {
  try {
    return ensureClient()?.event(input);
  } catch {
    return undefined;
  }
}

/** Send everything queued now. Resolves false on failure or timeout; never rejects. */
export function flush(timeoutMs?: number): Promise<boolean> {
  try {
    const c = getClient();
    if (!c) return Promise.resolve(true);
    c.tick();
    return c.flush(timeoutMs);
  } catch {
    return Promise.resolve(false);
  }
}

/** Report the open window, send it, and stop timers. */
export function close(timeoutMs?: number): Promise<boolean> {
  try {
    return getClient()?.close(timeoutMs) ?? Promise.resolve(true);
  } catch {
    return Promise.resolve(false);
  }
}
