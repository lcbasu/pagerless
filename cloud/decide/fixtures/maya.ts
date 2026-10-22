import type { DecideInput, DiagnoseInput } from "@pagerless/schema";

/**
 * Maya's night (plan: "The mock: Maya's story", step 7). Thursday 22 Oct 2026, 3:08 am:
 * deploy v2 changes how card payments are sent and checkout starts failing at 3:09.
 * Times are UTC so "3:08" renders the same everywhere; pass timeZone "UTC".
 * Used by the replay fixtures, dev/e2e and the tests. Keep in sync with replay.json
 * (replay.test.ts fails if a key no longer matches its input).
 */

export const MAYA_V1_AT = Date.UTC(2026, 9, 20, 14, 2);
export const MAYA_V2_AT = Date.UTC(2026, 9, 22, 3, 8);
export const MAYA_NOW = Date.UTC(2026, 9, 22, 3, 9, 30);

export const MAYA_DECIDE_INPUT: DecideInput = {
  problemKey: "prj_maya:error:CardError:/api/checkout",
  title: "Card payments are failing at checkout",
  floor: "payments_failing",
  rate: { now: 42, baseline: 0.4 },
  recentDeploy: { release: "v2", at: MAYA_V2_AT },
  samples: [
    {
      type: "StripeInvalidRequestError",
      message: "Received unknown parameter: payment_method_data[card_details]. Did you mean card?",
      route: "/api/checkout",
    },
  ],
};

export const MAYA_DIAGNOSE_INPUT: DiagnoseInput = {
  ...MAYA_DECIDE_INPUT,
  deploys: [
    { release: "v1", at: MAYA_V1_AT },
    {
      release: "v2",
      at: MAYA_V2_AT,
      diffSummary:
        "app/api/checkout/route.ts: build payment_method_data.card_details instead of payment_method_data.card when creating the PaymentIntent.",
    },
  ],
  allowedKinds: ["undo_update", "restart", "add_capacity"],
};

/**
 * A non-floor problem with no baseline: Jev is unsure, so Claude decides. Exercises the
 * jev → claude path in replay mode.
 */
export const SLOW_IMAGES_DECIDE_INPUT: DecideInput = {
  problemKey: "prj_maya:error:TimeoutError:/api/images",
  title: "Product images time out",
  floor: null,
  rate: { now: 3, baseline: null },
  recentDeploy: null,
  samples: [{ type: "TimeoutError", message: "Image resize took longer than 10s", route: "/api/images" }],
};
