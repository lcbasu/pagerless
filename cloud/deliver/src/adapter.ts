import type { ChannelKind, DeliveryRequest } from "@pagerless/schema";
import type { DeliverEnv } from "./env.js";
import type { ScopedSecrets } from "./secrets.js";
import type { TokenCache } from "./tokens.js";

/** An outbound HTTP request, built by a pure function so tests can snapshot it exactly. */
export type HttpRequest = {
  method: "POST" | "GET";
  url: string;
  headers: Record<string, string>;
  body: string;
};

export type Logger = (event: string, fields: Record<string, string | number | boolean | null>) => void;

export type AdapterContext = {
  env: DeliverEnv;
  fetch: typeof fetch;
  now: () => number;
  /** Random id, injected for determinism (webhook delivery ids). */
  randomId: () => string;
  secrets: ScopedSecrets;
  tokens: TokenCache;
  timeoutMs: number;
};

/** Delivered successfully; providerId is the provider's message id when it gives one. */
export type SendOk = { providerId?: string };

export interface Adapter {
  readonly kind: ChannelKind;
  send(req: DeliveryRequest, ctx: AdapterContext): Promise<SendOk>;
}

/**
 * A delivery failure with plain-words text safe to show the account owner.
 * `retryable` is informational (logs); the Escalate workflow owns retries and escalation.
 */
export class DeliveryError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "DeliveryError";
  }
}

export async function execute(ctx: AdapterContext, req: HttpRequest): Promise<Response> {
  try {
    return await ctx.fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === "GET" ? undefined : req.body,
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    const host = safeHost(req.url);
    throw new DeliveryError(
      timedOut
        ? `${host} did not answer within ${Math.round(ctx.timeoutMs / 1000)} seconds.`
        : `Could not reach ${host}.`,
      true,
    );
  }
}

export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "the provider";
  }
}

/** Reads a response body as text, capped, never throwing. Provider error text is untrusted data. */
export async function readText(res: Response, max = 2000): Promise<string> {
  try {
    return (await res.text()).slice(0, max);
  } catch {
    return "";
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Validates a URL taken from channel config. */
export function checkUrl(raw: string | undefined, field: string, env: DeliverEnv): URL {
  if (!raw) throw new DeliveryError(`Channel setting "${field}" is missing.`, false);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DeliveryError(`Channel setting "${field}" is not a valid web address.`, false);
  }
  const insecureOk = env.ALLOW_INSECURE_URLS === "1" && url.protocol === "http:";
  if (url.protocol !== "https:" && !insecureOk) {
    throw new DeliveryError(`Channel setting "${field}" must start with https://.`, false);
  }
  return url;
}

export function requireConfig(value: string | undefined, field: string): string {
  if (!value) throw new DeliveryError(`Channel setting "${field}" is missing.`, false);
  return value;
}

export function requireEnv(value: string | undefined, name: string): string {
  if (!value) throw new DeliveryError(`Pagerless is missing its ${name} setting. This is our bug, not yours.`, false);
  return value;
}
