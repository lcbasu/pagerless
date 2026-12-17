import type { IngestEvent } from "@pagerless/schema";
import { z } from "zod";
import { plain } from "../cloudwatch.js";
import {
  type HookInput,
  type HookResult,
  hexHmacMatches,
  invalid,
  type Secrets,
  sha256Hex,
  type Verdict,
} from "./common.js";

/**
 * Stripe: failed payments as a payments signal. A failed payment is an "error" event on a payment
 * route, which core counts toward the payments_failing floor (several failures in five minutes
 * wake someone); a single decline does not. Successful payments are counted as payment requests
 * so the failure rate has a denominator. Test-mode events are ignored unless the URL says ?test=1.
 */

const FAILED = new Set([
  "payment_intent.payment_failed",
  "charge.failed",
  "invoice.payment_failed",
  "checkout.session.async_payment_failed",
]);
const SUCCEEDED = new Set(["payment_intent.succeeded"]);

const PaymentError = z
  .object({
    code: z.string().max(100).nullable().optional(),
    decline_code: z.string().max(100).nullable().optional(),
    message: z.string().max(2000).nullable().optional(),
    type: z.string().max(100).nullable().optional(),
  })
  .passthrough();

const StripeObject = z
  .object({
    id: z.string().max(255),
    object: z.string().max(100).optional(),
    payment_intent: z
      .union([z.string(), z.object({ id: z.string() }).passthrough()])
      .nullable()
      .optional(),
    latest_charge: z
      .union([z.string(), z.object({ id: z.string() }).passthrough()])
      .nullable()
      .optional(),
    charge: z
      .union([z.string(), z.object({ id: z.string() }).passthrough()])
      .nullable()
      .optional(),
    last_payment_error: PaymentError.nullable().optional(),
    failure_code: z.string().max(100).nullable().optional(),
    failure_message: z.string().max(2000).nullable().optional(),
    outcome: z
      .object({ reason: z.string().max(100).nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
    amount: z.number().optional(),
    currency: z.string().max(10).optional(),
  })
  .passthrough();

const StripeEvent = z.object({
  id: z.string().min(1).max(255),
  type: z.string().max(100),
  livemode: z.boolean().optional(),
  created: z.number().optional(),
  data: z.object({ object: StripeObject }),
});

const idOf = (v: string | { id: string } | null | undefined): string | undefined =>
  v == null ? undefined : typeof v === "string" ? v : v.id;

export async function mapStripe(input: HookInput): Promise<HookResult> {
  const p = StripeEvent.safeParse(input.body);
  if (!p.success) return invalid("Not a Stripe event.", p.error);
  const e = p.data;
  if (e.livemode === false && input.url.searchParams.get("test") !== "1") {
    return { kind: "ignored", reason: "Test-mode Stripe event. Add ?test=1 to the URL to count these." };
  }
  const failed = FAILED.has(e.type);
  if (!failed && !SUCCEEDED.has(e.type))
    return { kind: "ignored", reason: `Stripe ${e.type} is not a payment result.` };
  const o = e.data.object;
  // One payment attempt can arrive as payment_intent.payment_failed and charge.failed: key the event
  // by the charge (attempt) so the pair counts once.
  const attempt =
    idOf(o.latest_charge) ??
    idOf(o.charge) ??
    (o.object === "charge" ? o.id : undefined) ??
    idOf(o.payment_intent) ??
    o.id;
  const id = `stripe_${(await sha256Hex(`${attempt}\n${failed ? "failed" : "ok"}`)).slice(0, 40)}`;
  const base = {
    v: 1 as const,
    id,
    ts: e.created !== undefined ? Math.floor(e.created * 1000) : input.now,
    service: input.rules.service ?? "payments",
    env: input.rules.env ?? (e.livemode === false ? "test" : "production"),
    route: "/stripe/payments",
    count: 1,
    tags: { source: "stripe", stripe_event: plain(e.type, 100) },
  };
  if (!failed) {
    const ok: IngestEvent = { ...base, type: "metric", status: 200, metric: { name: "stripe.payment", value: 1 } };
    return { kind: "events", events: [ok] };
  }
  const err = o.last_payment_error;
  const code =
    plain(err?.decline_code ?? err?.code ?? o.failure_code ?? o.outcome?.reason ?? "payment_failed", 100) ||
    "payment_failed";
  const why = plain(err?.message ?? o.failure_message ?? "", 300);
  const amount =
    o.amount !== undefined && o.currency ? ` of ${(o.amount / 100).toFixed(2)} ${o.currency.toUpperCase()}` : "";
  const failedEvent: IngestEvent = {
    ...base,
    type: "error",
    status: 402,
    fingerprint: `stripe:${code}`,
    title: `Stripe: payment failed (${code.replace(/_/g, " ")})`,
    error: { type: "Payment failed", message: `A payment${amount} failed: ${why || code.replace(/_/g, " ")}.` },
    tags: { ...base.tags, decline_code: code },
  };
  return { kind: "events", events: [failedEvent] };
}

const TOLERANCE_S = 300;

/**
 * Stripe-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>"> with the endpoint's whsec_ secret.
 * Stripe makes the secret, so it is checked against the one saved for the key; with none saved
 * there is nothing to check it against and the delivery is refused.
 */
export async function verifyStripe(headers: Headers, raw: string, secrets: Secrets, now: number): Promise<Verdict> {
  // Stripe always signs. With no signing secret saved for this key there is
  // nothing to check the delivery against, so it is refused rather than
  // accepted on the ingest key alone - a forged payment alert must not be able
  // to reach the customer just because the setup was never finished.
  if (!secrets.saved) return { ok: false, configFault: true, reason: "no Stripe signing secret saved for this key" };
  const header = headers.get("stripe-signature");
  if (!header) return { ok: false, reason: "missing Stripe-Signature" };
  let t: string | undefined;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t") t = v;
    else if (k === "v1" && v) sigs.push(v);
  }
  if (!t || !/^\d+$/.test(t) || sigs.length === 0) return { ok: false, reason: "malformed Stripe-Signature" };
  if (Math.abs(now / 1000 - Number(t)) > TOLERANCE_S) return { ok: false, reason: "Stripe-Signature is too old" };
  for (const s of sigs) if (await hexHmacMatches(secrets.saved, `${t}.${raw}`, s)) return { ok: true };
  return { ok: false, reason: "signature does not match" };
}
