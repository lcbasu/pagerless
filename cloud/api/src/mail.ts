import type { DeliveryRequest } from "@pagerless/schema";
import type { Deps } from "./env.js";

/**
 * Account emails (sign-in links, invites) go through the DELIVER email adapter as a one-off
 * DeliveryRequest: an email channel with no stored id, addressed to `to`. Locally that lands in Mailpit.
 */
const ACCOUNT_EMAIL_ID = "account-email";

export async function sendAccountEmail(
  deps: Deps,
  msg: { to: string; name: string; subject: string; body: string; link: string; accountId?: string },
): Promise<{ ok: boolean; error?: string }> {
  const at = deps.now();
  const req: DeliveryRequest = {
    // pl-deliver requires both ids; account emails have no problem (and sign-in links no account yet).
    accountId: msg.accountId ?? ACCOUNT_EMAIL_ID,
    problemId: ACCOUNT_EMAIL_ID,
    level: "tell",
    person: { id: "", name: msg.name, email: msg.to, role: "member", order: 0, phoneE164: null },
    channel: {
      id: "",
      kind: "email",
      personId: null,
      config: { to: msg.to },
      levels: ["tell"],
      lastTestAt: null,
      lastTestOk: null,
    },
    title: msg.subject,
    body: msg.body,
    buttons: ["open"],
    deepLink: msg.link,
  };
  try {
    const r = await deps.deliver.send(req);
    return r.ok ? { ok: true } : { ok: false, error: r.error ?? "email adapter said no" };
  } catch (err) {
    console.error(JSON.stringify({ level: "error", what: "send account email", at, error: String(err) }));
    return { ok: false, error: "email service unreachable" };
  }
}
