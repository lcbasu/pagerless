import { z } from "zod";
import { urls } from "../config.js";
import { Http } from "../http.js";

/**
 * The dev stand-ins' test APIs: fake-host /_control, fake-twilio /_e2e, push-bridge /pushes,
 * sample-shop /stats, Mailpit search. Shapes are the stand-ins' own (not wire contracts), so they
 * are declared here, loosely: only the fields the scenario asserts on.
 */

// ---- fake-host ----
export const LiveDeployment = z.object({
  projectId: z.string(),
  id: z.string(),
  label: z.string(),
  buggy: z.boolean(),
  scaleFactor: z.number(),
});
export type LiveDeployment = z.infer<typeof LiveDeployment>;

export class FakeHost {
  readonly http = new Http({ base: urls.fakeHost, owner: "dev/fake-host" });
  live(): Promise<LiveDeployment> {
    return this.http.get("/_control/live", LiveDeployment);
  }
  async deploy(label: string, buggy: boolean): Promise<{ id: string; live: boolean }> {
    const r = await this.http.post(
      "/_control/deploy",
      z.object({ deployment: z.looseObject({ id: z.string() }), live: z.boolean() }),
      { label, buggy },
    );
    return { id: r.deployment.id, live: r.live };
  }
  /** Back to only v1 live (keeps the deploy webhook). */
  async reset(): Promise<void> {
    await this.http.post("/_control/reset", z.looseObject({}));
  }
  /** Signed deploy webhooks the host sent (to Pagerless's host hook). */
  async webhooks() {
    const D = z.looseObject({
      url: z.string(),
      status: z.number().nullable().optional(),
      event: z.looseObject({ type: z.string() }).optional(),
    });
    return (await this.http.get("/_control/webhooks", z.object({ deliveries: z.array(D) }))).deliveries;
  }
}

// ---- fake-twilio ----
export const TwilioCall = z.looseObject({
  sid: z.string(),
  to: z.string(),
  from: z.string(),
  status: z.string(),
  createdAt: z.number(),
  said: z.array(z.string()),
  gather: z.unknown().nullable(),
});
export type TwilioCall = z.infer<typeof TwilioCall>;
export const TwilioMessage = z.looseObject({
  sid: z.string(),
  to: z.string(),
  body: z.string(),
  createdAt: z.number(),
});
export type TwilioMessage = z.infer<typeof TwilioMessage>;

export class FakeTwilio {
  readonly http = new Http({ base: urls.fakeTwilio, owner: "dev/fake-twilio" });
  async calls(): Promise<TwilioCall[]> {
    return (await this.http.get("/_e2e/calls", z.object({ calls: z.array(TwilioCall) }))).calls;
  }
  async messages(): Promise<TwilioMessage[]> {
    return (await this.http.get("/_e2e/messages", z.object({ messages: z.array(TwilioMessage) }))).messages;
  }
}

// ---- push-bridge ----
export const PushRecord = z.looseObject({
  id: z.string(),
  at: z.number(),
  platform: z.enum(["ios", "android"]),
  deviceToken: z.string(),
  payload: z.record(z.string(), z.unknown()),
  status: z.string(),
});
export type PushRecord = z.infer<typeof PushRecord>;

export class PushBridge {
  readonly http = new Http({ base: urls.pushBridge, owner: "dev/push-bridge" });
  /** Newest first. */
  async pushes(): Promise<PushRecord[]> {
    return (await this.http.get("/pushes", z.object({ pushes: z.array(PushRecord) }))).pushes;
  }
}

/** cloud/deliver's APNs payload keeps Pagerless fields under `pl`, beside `aps`. */
function plField(p: PushRecord, key: "problemId" | "deepLink" | "actionId"): string | null {
  const pl = p.payload.pl;
  if (typeof pl !== "object" || pl === null) return null;
  const v = (pl as Record<string, unknown>)[key];
  return typeof v === "string" ? v : null;
}
export const pushProblemId = (p: PushRecord): string | null => plField(p, "problemId");
export const pushDeepLink = (p: PushRecord): string | null => plField(p, "deepLink");
export const pushActionId = (p: PushRecord): string | null => plField(p, "actionId");

function aps(p: PushRecord): Record<string, unknown> {
  const a = p.payload.aps;
  return typeof a === "object" && a !== null ? (a as Record<string, unknown>) : {};
}
/** UNNotificationCategory id: PL_APPROVE (Approve / Take over) or PL_ALERT (I'm on it / Open). */
export const pushCategory = (p: PushRecord): string | null => {
  const c = aps(p).category;
  return typeof c === "string" ? c : null;
};
/** The lock-screen text, title and body. */
export const pushText = (p: PushRecord): { title: string; body: string } => {
  const alert = aps(p).alert;
  if (typeof alert === "string") return { title: "", body: alert };
  const a = typeof alert === "object" && alert !== null ? (alert as Record<string, unknown>) : {};
  return { title: typeof a.title === "string" ? a.title : "", body: typeof a.body === "string" ? a.body : "" };
};

// ---- sample-shop ----
export const ShopStats = z.object({
  windowS: z.number(),
  total: z.number(),
  ok: z.number(),
  failed: z.number(),
  errorRate: z.number(),
  byRelease: z.record(z.string(), z.object({ ok: z.number(), failed: z.number() })),
});
export type ShopStats = z.infer<typeof ShopStats>;

export class Shop {
  readonly http = new Http({ base: urls.shop, owner: "dev/sample-shop" });
  health() {
    return this.http.get("/health", z.object({ ok: z.boolean(), reporter: z.string() }));
  }
  stats(windowS: number): Promise<ShopStats> {
    return this.http.get(`/stats?windowS=${windowS}`, ShopStats);
  }
}

// ---- Mailpit (shared inbox: read-only, search by recipient, never delete) ----
const Summary = z.looseObject({ ID: z.string(), Created: z.string() });

export function extractToken(text: string): string | null {
  const m = /[?&#]token=([A-Za-z0-9._~-]{16,})/.exec(text);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

export class Mailpit {
  readonly http = new Http({ base: urls.mailpit, owner: "Mailpit" });
  /** Messages to `to` created at or after `since` (2 s clock-skew allowance), newest first. */
  async since(to: string, since: number): Promise<Array<{ id: string; text: string }>> {
    const q = encodeURIComponent(`to:"${to}"`);
    const list = await this.http.get(
      `/api/v1/search?query=${q}&limit=10`,
      z.object({ messages: z.array(Summary).nullable() }),
    );
    const fresh = (list.messages ?? []).filter((m) => Date.parse(m.Created) >= since - 2000);
    const out: Array<{ id: string; text: string }> = [];
    for (const m of fresh) {
      const full = await this.http.get(
        `/api/v1/message/${encodeURIComponent(m.ID)}`,
        z.looseObject({ Text: z.string().optional(), HTML: z.string().optional(), Subject: z.string().optional() }),
      );
      out.push({ id: m.ID, text: `${full.Subject ?? ""}\n${full.Text ?? ""}\n${full.HTML ?? ""}` });
    }
    return out;
  }
}
