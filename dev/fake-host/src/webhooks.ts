import { createHmac, timingSafeEqual } from "node:crypto";
import type { Logger } from "@pagerless/dev-kit";
import type { Webhook } from "./model.js";

/**
 * Deploy-event webhooks, shaped and signed like Vercel's:
 * body `{ id, type, createdAt, region, payload }`, header `x-vercel-signature` =
 * hex(HMAC-SHA1(secret, rawBody)) (vercel.com/docs/webhooks/webhooks-api#securing-webhooks).
 */

export type HostEventType =
  | "deployment.created"
  | "deployment.succeeded"
  | "deployment.promoted"
  | "deployment.rollback"
  | "project.scaled";

export type HostEvent = {
  id: string;
  type: HostEventType;
  createdAt: number;
  region: string;
  payload: Record<string, unknown>;
};

export const SIGNATURE_HEADER = "x-vercel-signature";

export function sign(secret: string, rawBody: string): string {
  return createHmac("sha1", secret).update(rawBody).digest("hex");
}

export function verify(secret: string, rawBody: string, signature: string): boolean {
  const expected = Buffer.from(sign(secret, rawBody), "utf8");
  const got = Buffer.from(signature, "utf8");
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export type Delivery = {
  eventId: string;
  type: HostEventType;
  url: string;
  attempts: number;
  ok: boolean;
  status: number | null;
  error: string | null;
  at: number;
};

export type SenderDeps = {
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  /** Backoff per retry; length + 1 = max attempts. */
  backoffMs?: number[];
};

/** Sends events with retries and keeps the last 100 delivery records for e2e assertions. */
export class WebhookSender {
  readonly deliveries: Delivery[] = [];
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SenderDeps) {}

  /** Queues the event; deliveries are sent in order. Returns once this one settles. */
  send(hook: Webhook | null, event: HostEvent): Promise<void> {
    if (!hook) {
      this.deps.log("webhook skipped: no webhook configured", { type: event.type });
      return Promise.resolve();
    }
    const run = this.pending.then(() => this.deliver(hook, event));
    this.pending = run;
    return run;
  }

  /** Resolves when every queued delivery has settled. */
  idle(): Promise<void> {
    return this.pending;
  }

  private async deliver(hook: Webhook, event: HostEvent): Promise<void> {
    const body = JSON.stringify(event);
    const backoff = this.deps.backoffMs ?? [500, 1000, 2000];
    let attempts = 0;
    let status: number | null = null;
    let error: string | null = null;
    for (;;) {
      attempts++;
      try {
        const res = await this.deps.fetch(hook.url, {
          method: "POST",
          headers: { "content-type": "application/json", [SIGNATURE_HEADER]: sign(hook.secret, body) },
          body,
        });
        status = res.status;
        error = res.ok ? null : `HTTP ${res.status}`;
      } catch (e) {
        status = null;
        error = e instanceof Error ? e.message : String(e);
      }
      const retryable = error !== null && (status === null || status >= 500 || status === 429);
      const wait = backoff[attempts - 1];
      if (!retryable || wait === undefined) break;
      await this.deps.sleep(wait);
    }
    const rec: Delivery = {
      eventId: event.id,
      type: event.type,
      url: hook.url,
      attempts,
      ok: error === null,
      status,
      error,
      at: this.deps.now(),
    };
    this.deliveries.push(rec);
    if (this.deliveries.length > 100) this.deliveries.shift();
    if (rec.ok) this.deps.log("webhook delivered", { type: event.type, attempts });
    else this.deps.log("ERROR webhook delivery failed", { type: event.type, url: hook.url, attempts, error });
  }
}
