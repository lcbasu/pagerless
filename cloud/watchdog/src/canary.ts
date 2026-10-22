import { IngestBatch, type IngestEvent } from "@pagerless/schema";
import type { Config } from "./config.js";
import type { Fetch } from "./pager.js";

/** Canary IDs: `cnr_` + 26 lowercase base32 chars (time-sortable: 10 time + 16 random). */
export const CANARY_ID = /cnr_[0-9a-hjkmnp-tv-z]{26}/;
const B32 = "0123456789abcdefghjkmnpqrstvwxyz";

export function newCanaryId(nowMs: number, random: (n: number) => Uint8Array): string {
  let t = "";
  let ms = nowMs;
  for (let i = 0; i < 10; i++) {
    t = B32[ms % 32] + t;
    ms = Math.floor(ms / 32);
  }
  const r = Array.from(random(16), (b) => B32[b % 32]).join("");
  return `cnr_${t}${r}`;
}

/** First canary ID found in a webhook body. The deliver payload shape is not ours to rely on. */
export function findCanaryId(body: string): string | null {
  return CANARY_ID.exec(body)?.[0] ?? null;
}

export function canaryEvent(id: string, nowMs: number): IngestEvent {
  return {
    v: 1,
    id,
    type: "custom",
    ts: nowMs,
    service: "pagerless-canary",
    env: "canary",
    count: 1,
    // Each canary is its own problem so it is never grouped into an already-open one.
    fingerprint: id,
    severity: "wake",
    title: `Canary ${id}`,
    tags: { canary_id: id },
  };
}

export type SendResult = { ok: boolean; detail: string };

/**
 * A canary send never waits longer than this. A hung core (connection accepted, no answer) would
 * otherwise hold the watchdog's Durable Object, and the missed-ack page would wait for core to return.
 */
export const CANARY_SEND_TIMEOUT_MS = 10_000;

export async function sendCanary(
  fetchFn: Fetch,
  cfg: Config,
  id: string,
  nowMs: number,
  timeoutMs = CANARY_SEND_TIMEOUT_MS,
): Promise<SendResult> {
  const body = IngestBatch.parse({ events: [canaryEvent(id, nowMs)] });
  try {
    const res = await fetchFn(cfg.ingestUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.canaryIngestKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    await res.body?.cancel();
    return { ok: res.ok, detail: res.ok ? `accepted (${res.status})` : `ingest returned ${res.status}` };
  } catch (e) {
    return { ok: false, detail: `network error: ${e instanceof Error ? e.name : "unknown"}` };
  }
}
