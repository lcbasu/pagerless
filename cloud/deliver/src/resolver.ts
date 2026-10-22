import type { DeliverEnv } from "./env.js";
import {
  AccountSecretResolver,
  accountSecretsStub,
  ChainSecretResolver,
  EnvSecretResolver,
  type SecretResolver,
} from "./secrets.js";

/**
 * Secret resolution for one delivery: the account's AccountDO first (customer secrets), then
 * Worker env (platform and local-dev secrets). Without an account id or an ACCOUNT binding only
 * env resolves.
 *
 * Env SECRET_* values are reachable from any account's channel config, so they must only hold
 * values that are safe for every account to reference (platform or dev fixtures), never one
 * customer's credential.
 */
export function secretResolverFor(env: DeliverEnv, accountId: string | null): SecretResolver {
  const envResolver = new EnvSecretResolver(env as unknown as Record<string, unknown>);
  if (!accountId || !env.ACCOUNT) return envResolver;
  return new ChainSecretResolver([new AccountSecretResolver(accountSecretsStub(env.ACCOUNT, accountId)), envResolver]);
}
