/**
 * Secret references (`secret:<name>:<scope>`) and the two places they resolve from:
 *
 * - Customer secrets: references in channel config (`secret:twilio_auth_token:con_x`). They resolve
 *   ONLY through the account's AccountDO (AccountSecretsApi.resolveSecret), never through Worker env,
 *   so no account can reach a platform key or another account's value by naming it.
 * - Platform secrets: our own provider keys (APNs, FCM, Resend), read only by deliver's own code via
 *   the reserved scope `platform` (`secret:apns_private_key:platform` → env SECRET_APNS_PRIVATE_KEY_PLATFORM).
 *   A `platform` reference inside channel config is refused.
 *
 * Every value resolved during a send is recorded by ScopedSecrets so it can be scrubbed from error
 * text and logs (Telegram puts the bot token in the URL; a Slack webhook URL is itself a credential;
 * provider error bodies sometimes echo request fields).
 */

import { type AccountSecretsApi, accountErrorCode, SECRET_REF_RE } from "@pagerless/schema";

export const SECRET_PREFIX = "secret:";
/** Reserved scope for Pagerless's own provider keys. Never valid in customer channel config. */
export const PLATFORM_SCOPE = "platform";

export type SecretRef = { name: string; scope: string };

export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretError";
  }
}

/** The secret store could not be reached (as opposed to the secret not existing). */
export class SecretUnavailableError extends SecretError {
  constructor(message: string) {
    super(message);
    this.name = "SecretUnavailableError";
  }
}

export interface SecretResolver {
  /** Returns the secret value. Throws SecretError (with no secret material in the message) when missing. */
  resolve(ref: SecretRef): Promise<string>;
}

export function isSecretRef(value: string): boolean {
  return value.startsWith(SECRET_PREFIX);
}

export function parseSecretRef(value: string): SecretRef {
  const m = SECRET_REF_RE.exec(value);
  if (!m?.[1] || !m[2]) throw new SecretError("Secret reference is malformed. Expected secret:<name>:<scope>.");
  return { name: m[1], scope: m[2] };
}

export function formatSecretRef(ref: SecretRef): string {
  return `${SECRET_PREFIX}${ref.name}:${ref.scope}`;
}

/** Env binding name for a platform reference: secret:apns_private_key:platform → SECRET_APNS_PRIVATE_KEY_PLATFORM. */
export function envBindingName(ref: SecretRef): string {
  return `SECRET_${ref.name}_${ref.scope}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
}

/** A Secrets Store binding (`secrets_store_secrets` in wrangler config). */
type SecretsStoreBinding = { get(): Promise<string> };

function isSecretsStoreBinding(v: unknown): v is SecretsStoreBinding {
  return typeof v === "object" && v !== null && typeof (v as { get?: unknown }).get === "function";
}

/**
 * Platform secrets from Worker env: a plain secret (`wrangler secret put`) or a Secrets Store
 * binding under envBindingName(). Only the `platform` scope resolves; anything else is refused
 * without touching env.
 */
export class PlatformSecretResolver implements SecretResolver {
  constructor(private readonly env: Record<string, unknown>) {}

  async resolve(ref: SecretRef): Promise<string> {
    if (ref.scope !== PLATFORM_SCOPE) throw new SecretError("Only Pagerless system secrets resolve here.");
    const v = this.env[envBindingName(ref)];
    let value: string | undefined;
    if (typeof v === "string") value = v;
    else if (isSecretsStoreBinding(v)) value = await v.get();
    if (!value) {
      throw new SecretError(`Pagerless is missing its ${ref.name} system secret. This is our bug, not yours.`);
    }
    return value;
  }
}

/** The slice of AccountSecretsApi (packages/schema) this resolver needs. */
export type AccountSecretsStub = Pick<AccountSecretsApi, "resolveSecret">;

/** Minimal Durable Object namespace shape, so tests can pass a fake without the workers runtime. */
export type AccountNamespace = { idFromName(name: string): unknown; get(id: never): unknown };

export function accountSecretsStub(ns: AccountNamespace, accountId: string): AccountSecretsStub {
  // The cast is the RPC boundary: AccountDO in pl-core implements AccountSecretsApi.
  return ns.get(ns.idFromName(accountId) as never) as AccountSecretsStub;
}

/**
 * Customer secrets, held by the account's AccountDO (ACCOUNT binding, script pl-core). The value
 * crosses RPC between our own Workers only and is never logged; RPC failures are reported without
 * their error text, which could echo arguments.
 */
export class AccountSecretResolver implements SecretResolver {
  constructor(private readonly stub: AccountSecretsStub) {}

  async resolve(ref: SecretRef): Promise<string> {
    let value: string;
    try {
      value = await this.stub.resolveSecret(formatSecretRef(ref));
    } catch (e) {
      // AccountDO throws AccountError "[not_found]" for an unknown reference; anything else is an outage.
      if (accountErrorCode(e) === "not_found") {
        throw new SecretError(`Secret ${ref.name} for ${ref.scope} is not saved. Save it again in settings.`);
      }
      throw new SecretUnavailableError("Pagerless could not read this account's saved secrets right now.");
    }
    if (!value) throw new SecretError(`Secret ${ref.name} for ${ref.scope} is not saved. Save it again in settings.`);
    return value;
  }
}

/** Used when a send has no account (or no ACCOUNT binding): customer secrets cannot resolve. */
export class NoAccountSecretResolver implements SecretResolver {
  async resolve(): Promise<string> {
    throw new SecretError("This channel's saved secrets can only be read for its account.");
  }
}

/** Records every resolved value for one send so it can be scrubbed from anything we emit. */
export class ScopedSecrets {
  private readonly seen = new Set<string>();

  constructor(
    private readonly customer: SecretResolver,
    private readonly platformResolver: SecretResolver,
  ) {}

  /**
   * Resolve a customer channel-config value, which must be a reference to the account's own secret.
   * Raw values are refused (config is stored and shown), and so is the reserved `platform` scope.
   */
  async ref(configValue: string | undefined, field: string): Promise<string> {
    if (!configValue) throw new SecretError(`Channel setting "${field}" is missing.`);
    if (!isSecretRef(configValue)) {
      throw new SecretError(`Channel setting "${field}" must be a saved secret, not a raw value.`);
    }
    const ref = parseSecretRef(configValue);
    if (ref.scope === PLATFORM_SCOPE) {
      throw new SecretError(`Channel setting "${field}" points at a Pagerless system secret. Save your own instead.`);
    }
    const value = await this.customer.resolve(ref);
    this.track(value);
    return value;
  }

  /** Resolve one of Pagerless's own provider keys (`secret:<name>:platform`). Deliver code only. */
  async platform(name: string): Promise<string> {
    const value = await this.platformResolver.resolve({ name, scope: PLATFORM_SCOPE });
    this.track(value);
    return value;
  }

  /** Track a derived value (minted tokens, encoded headers) so it is scrubbed too. */
  track(value: string): void {
    if (value.length >= 4) {
      this.seen.add(value);
      const enc = encodeURIComponent(value);
      if (enc !== value) this.seen.add(enc);
    }
  }

  scrub(text: string): string {
    let out = text;
    // Longest first so a value containing another is fully replaced.
    for (const s of [...this.seen].sort((a, b) => b.length - a.length)) out = out.split(s).join("[secret]");
    return out;
  }
}
