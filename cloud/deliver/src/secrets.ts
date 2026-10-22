/**
 * Secret references. Channel config never holds raw secrets, only references like
 * `secret:twilio_auth_token:con_x`. Adapters resolve them through a SecretResolver at send time.
 *
 * Every value resolved during a send is recorded by a ScopedSecrets so it can be scrubbed from
 * error text and logs (Telegram puts the bot token in the URL; a Slack webhook URL is itself a
 * credential; provider error bodies sometimes echo request fields).
 */

export const SECRET_PREFIX = "secret:";

export type SecretRef = { name: string; scope: string };

export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretError";
  }
}

export interface SecretResolver {
  /** Returns the secret value. Throws SecretError (with no secret material in the message) when missing. */
  resolve(ref: SecretRef): Promise<string>;
}

const REF_RE = /^secret:([a-z0-9_]{1,64}):([A-Za-z0-9_-]{1,64})$/;

export function isSecretRef(value: string): boolean {
  return value.startsWith(SECRET_PREFIX);
}

export function parseSecretRef(value: string): SecretRef {
  const m = REF_RE.exec(value);
  if (!m?.[1] || !m[2]) throw new SecretError("Secret reference is malformed. Expected secret:<name>:<scope>.");
  return { name: m[1], scope: m[2] };
}

/** Env binding name for a reference: secret:twilio_auth_token:con_x → SECRET_TWILIO_AUTH_TOKEN_CON_X. */
export function envBindingName(ref: SecretRef): string {
  return `SECRET_${ref.name}_${ref.scope}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_");
}

/** A Secrets Store binding (`secrets_store_secrets` in wrangler config). */
type SecretsStoreBinding = { get(): Promise<string> };

function isSecretsStoreBinding(v: unknown): v is SecretsStoreBinding {
  return typeof v === "object" && v !== null && typeof (v as { get?: unknown }).get === "function";
}

/**
 * Resolves references from Worker env: a plain secret (`wrangler secret put`) or a Secrets Store
 * binding, both under the name from envBindingName().
 */
export class EnvSecretResolver implements SecretResolver {
  constructor(private readonly env: Record<string, unknown>) {}

  async resolve(ref: SecretRef): Promise<string> {
    const name = envBindingName(ref);
    const v = this.env[name];
    let value: string | undefined;
    if (typeof v === "string") value = v;
    else if (isSecretsStoreBinding(v)) value = await v.get();
    if (!value) throw new SecretError(`Secret ${ref.name} for ${ref.scope} is not set.`);
    return value;
  }
}

/** Records every resolved value for one send so it can be scrubbed from anything we emit. */
export class ScopedSecrets {
  private readonly seen = new Set<string>();

  constructor(private readonly resolver: SecretResolver) {}

  /** Resolve a config value that must be a reference. Raw values are refused: config is stored and logged. */
  async ref(configValue: string | undefined, field: string): Promise<string> {
    if (!configValue) throw new SecretError(`Channel setting "${field}" is missing.`);
    if (!isSecretRef(configValue)) {
      throw new SecretError(`Channel setting "${field}" must be a saved secret, not a raw value.`);
    }
    const value = await this.resolver.resolve(parseSecretRef(configValue));
    this.track(value);
    return value;
  }

  /** Track a value that came from env (our own provider keys) so it is scrubbed too. */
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
