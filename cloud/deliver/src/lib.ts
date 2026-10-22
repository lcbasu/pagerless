/**
 * Library surface of @pagerless/deliver for other packages (no `cloudflare:workers` import):
 * webhook event shape (sign/verify live in @pagerless/schema), callback paths for cloud/api, category/channel ids
 * for the apps, and the Deliverer for tests and in-process use.
 */
export type { Adapter, AdapterContext, HttpRequest, Logger } from "./adapter.js";
export { DeliveryError } from "./adapter.js";
export { ApnsCategory } from "./adapters/apns.js";
export { TwilioCallbackPath } from "./adapters/call.js";
export { AndroidChannel } from "./adapters/fcm.js";
export type { WebhookEvent } from "./adapters/webhook.js";
export { TEST_PROBLEM_ID } from "./copy.js";
export { Deliverer, type DelivererDeps } from "./deliver.js";
export type { DeliverEnv } from "./env.js";
export { customerSecretsFor, platformSecretsFor } from "./resolver.js";
export {
  AccountSecretResolver,
  envBindingName,
  PLATFORM_SCOPE,
  PlatformSecretResolver,
  parseSecretRef,
  type SecretResolver,
} from "./secrets.js";
export { TokenCache } from "./tokens.js";
