import type { DeliverEnv } from "./env.js";
import {
  AccountSecretResolver,
  accountSecretsStub,
  NoAccountSecretResolver,
  PlatformSecretResolver,
  type SecretResolver,
} from "./secrets.js";

/**
 * Customer secrets for one delivery: only the account's AccountDO. There is deliberately no env
 * fallback, so channel config can never reach a platform key or a value seeded for another account.
 * Local dev fixtures are saved through AccountDO.putSecret by the seed, like real customer secrets.
 */
export function customerSecretsFor(env: DeliverEnv, accountId: string | null): SecretResolver {
  if (!accountId || !env.ACCOUNT) return new NoAccountSecretResolver();
  return new AccountSecretResolver(accountSecretsStub(env.ACCOUNT, accountId));
}

/** Pagerless's own provider keys, `secret:<name>:platform` → env SECRET_<NAME>_PLATFORM. */
export function platformSecretsFor(env: DeliverEnv): SecretResolver {
  return new PlatformSecretResolver(env as unknown as Record<string, unknown>);
}
