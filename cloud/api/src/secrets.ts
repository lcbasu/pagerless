import { type AccountSecretsApi, accountErrorCode, type ChannelKind, SECRET_REF_RE } from "@pagerless/schema";
import type { Deps } from "./env.js";

/**
 * Channel credentials (customer Twilio auth token, Slack webhook URL / bot token, Telegram bot
 * token, webhook signing secret) are stored in the account's AccountDO secret store. Channel.config
 * only ever holds the reference `secret:<name>:<scope>` that pl-deliver resolves at send time.
 * Raw values are never returned after creation (the webhook secret is shown once, by design).
 */

/** Secret config fields per channel kind, as pl-deliver's adapters read them. */
export const SECRET_FIELDS: Partial<Record<ChannelKind, readonly string[]>> = {
  call: ["authToken"],
  slack: ["webhookUrl", "botToken"],
  telegram: ["botToken"],
  webhook: ["secret"],
};

export function isSecretRef(v: string): boolean {
  return SECRET_REF_RE.test(v);
}

/** `call` + `authToken` → `call_auth_token`. */
export function secretName(kind: ChannelKind, field: string): string {
  return `${kind}_${field.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`)}`.slice(0, 64);
}

function secretsOf(deps: Deps, accountId: string): AccountSecretsApi {
  return deps.account(accountId);
}

/** Moves every secret field of a new channel into the store, scoped to the channel id. */
export async function sealChannelConfig(
  deps: Deps,
  accountId: string,
  channelId: string,
  kind: ChannelKind,
  config: Record<string, string>,
  actor: string,
): Promise<Record<string, string>> {
  const fields = SECRET_FIELDS[kind] ?? [];
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(config)) {
    if (fields.includes(k) && !isSecretRef(v)) {
      out[k] = await secretsOf(deps, accountId).putSecret(secretName(kind, k), channelId, v, actor);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export async function readSecret(deps: Deps, accountId: string, ref: string): Promise<string | null> {
  if (!isSecretRef(ref)) return null;
  try {
    return await secretsOf(deps, accountId).resolveSecret(ref);
  } catch (err) {
    if (accountErrorCode(err) === "not_found") return null;
    throw err;
  }
}
