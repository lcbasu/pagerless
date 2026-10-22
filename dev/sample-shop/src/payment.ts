/**
 * The fake payment step. The buggy build "changed how card payments are sent" and drops
 * payment_method_options on ~40% of attempts, which the (fake) processor rejects, Stripe-style.
 */

export const BUGGY_FAILURE_RATE = 0.4;

export type PaymentError = {
  type: "invalid_request_error";
  code: "parameter_missing";
  param: "payment_method_options";
  message: string;
  doc_url: string;
};

export type ChargeResult =
  | { ok: true; chargeId: string; amount: number }
  | { ok: false; status: 502; error: PaymentError };

export function charge(input: { amount: number; buggy: boolean }, rand: () => number, id: () => string): ChargeResult {
  if (input.buggy && rand() < BUGGY_FAILURE_RATE) {
    return {
      ok: false,
      status: 502,
      error: {
        type: "invalid_request_error",
        code: "parameter_missing",
        param: "payment_method_options",
        message: "parameter_missing: payment_method_options",
        doc_url: "https://docs.stripe.com/error-codes/parameter-missing",
      },
    };
  }
  return { ok: true, chargeId: id(), amount: input.amount };
}

/** Thrown into the error reporter so the SDK sees a real Error with a stable type. */
export class PaymentFailed extends Error {
  constructor(readonly detail: PaymentError) {
    super(detail.message);
    this.name = "StripeInvalidRequestError";
  }
}
