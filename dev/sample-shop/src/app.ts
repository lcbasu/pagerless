import { escapeHtml, HttpError, html, jsonBody, type Logger, Router } from "@pagerless/dev-kit";
import { z } from "zod";
import { HostUnreachable, type LiveWatcher } from "./live.js";
import type { Reporter } from "./pagerless.js";
import { charge, PaymentFailed } from "./payment.js";

export const PRODUCTS = {
  candle: { id: "candle", name: "Fig & Cedar Candle", price: 2400, blurb: "Hand-poured soy wax, 40-hour burn." },
} as const;
type ProductId = keyof typeof PRODUCTS;

const CheckoutBody = z.object({
  productId: z.enum(Object.keys(PRODUCTS) as [ProductId, ...ProductId[]]).default("candle"),
  quantity: z.number().int().min(1).max(10).default(1),
});

export type ShopDeps = {
  live: LiveWatcher;
  reporter: Reporter;
  rand: () => number;
  orderId: () => string;
  now: () => number;
  log: Logger;
};

/** Rolling outcome log so e2e can assert "error rate 0 for the verify window". */
export class Outcomes {
  private readonly entries: Array<{ at: number; ok: boolean; release: string }> = [];
  constructor(private readonly max = 20_000) {}
  record(at: number, ok: boolean, release: string): void {
    this.entries.push({ at, ok, release });
    if (this.entries.length > this.max) this.entries.splice(0, this.entries.length - this.max);
  }
  summary(since: number) {
    const inWindow = this.entries.filter((e) => e.at >= since);
    const failed = inWindow.filter((e) => !e.ok).length;
    const byRelease: Record<string, { ok: number; failed: number }> = {};
    for (const e of inWindow) {
      const r = byRelease[e.release] ?? { ok: 0, failed: 0 };
      byRelease[e.release] = r;
      if (e.ok) r.ok++;
      else r.failed++;
    }
    return {
      total: inWindow.length,
      ok: inWindow.length - failed,
      failed,
      errorRate: inWindow.length ? failed / inWindow.length : 0,
      byRelease,
    };
  }
}

export function buildApp(d: ShopDeps): { router: Router; outcomes: Outcomes } {
  const r = new Router();
  const outcomes = new Outcomes();

  const liveOr503 = async () => {
    try {
      return await d.live.get();
    } catch (e) {
      if (e instanceof HostUnreachable)
        throw new HttpError(503, { error: { code: "host_unreachable", message: e.message } });
      throw e;
    }
  };

  r.get("/health", () => ({ status: 200, body: { ok: true, reporter: d.reporter.mode } }));

  r.get("/", async () => {
    const live = await liveOr503();
    return html(200, page(live.label));
  });

  r.post("/checkout", async (req) => {
    const parsed = CheckoutBody.safeParse(jsonBody(req));
    if (!parsed.success)
      throw new HttpError(400, { error: { code: "bad_request", message: "Unknown product or quantity" } });
    const { productId, quantity } = parsed.data;
    const live = await liveOr503();
    const amount = PRODUCTS[productId].price * quantity;
    const result = charge({ amount, buggy: live.buggy }, d.rand, () => `ch_${d.orderId()}`);
    const at = d.now();
    outcomes.record(at, result.ok, live.label);
    if (!result.ok) {
      d.reporter.captureError(new PaymentFailed(result.error), {
        route: "POST /checkout",
        status: result.status,
        release: live.label,
      });
      return { status: result.status, body: { error: result.error } };
    }
    return {
      status: 200,
      body: { ok: true, orderId: `ord_${d.orderId()}`, chargeId: result.chargeId, amount, release: live.label },
    };
  });

  r.get("/stats", (req) => {
    const windowS = Number(req.query.get("windowS") ?? 60);
    if (!Number.isFinite(windowS) || windowS <= 0) throw new HttpError(400, { error: { code: "bad_request" } });
    return { status: 200, body: { windowS, ...outcomes.summary(d.now() - windowS * 1000) } };
  });

  return { router: r, outcomes };
}

function page(release: string): string {
  const p = PRODUCTS.candle;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Maya's Shop</title><style>
body{font:16px/1.5 Georgia,serif;margin:0;background:#fbf8f2;color:#2b2622}
main{max-width:520px;margin:0 auto;padding:40px 16px}h1{font-size:28px;margin:0 0 24px}
.card{background:#fff;border:1px solid #e6dfd3;border-radius:14px;padding:24px}
.price{font-size:22px;margin:8px 0 16px}button{font:inherit;background:#2b2622;color:#fff;border:0;border-radius:10px;padding:12px 22px;cursor:pointer}
#msg{margin-top:14px;min-height:1.5em}.ok{color:#1f7a3a}.err{color:#b3261e}footer{color:#8a8178;font-size:13px;margin-top:28px}
</style></head><body><main><h1>Maya's Shop</h1><div class="card"><h2>${escapeHtml(p.name)}</h2><p>${escapeHtml(p.blurb)}</p>
<div class="price">$${(p.price / 100).toFixed(2)}</div><button id="buy">Buy now</button><div id="msg"></div></div>
<footer>Running build ${escapeHtml(release)}</footer></main><script>
document.getElementById("buy").onclick=async()=>{const m=document.getElementById("msg");m.textContent="Paying…";m.className="";
const r=await fetch("/checkout",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({productId:"candle"})});
if(r.ok){m.textContent="Thank you! Your order is on its way.";m.className="ok"}else{m.textContent="Sorry, your payment didn't go through. Please try again.";m.className="err"}};
</script></body></html>`;
}
