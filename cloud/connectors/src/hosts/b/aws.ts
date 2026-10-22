import type { AwsCredentials, ConnectorContext } from "@pagerless/schema";
import { BadResource, buildUrl, HostHttpError, type HostInfo, type Query, requestJson } from "../../http.js";
import { signV4 } from "./sigv4.js";

/**
 * AWS plumbing shared by the ECS, Lambda and Amplify connectors: STS AssumeRole with the customer's
 * ExternalId (docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html), a short-lived credential
 * cache per isolate, and SigV4-signed JSON calls.
 */

export type AwsArn = { partition: string; service: string; region: string; account: string; resource: string };

/** `arn:partition:service:region:account:resource` (the resource part may itself contain `:` and `/`). */
export function parseArn(hostName: string, arn: string, service: string, expected: string): AwsArn {
  const parts = arn.split(":");
  const [prefix, partition, svc, region, account] = parts;
  const resource = parts.slice(5).join(":");
  if (prefix !== "arn" || !partition || svc !== service || !region || !account || !resource) {
    throw new BadResource(hostName, arn, expected);
  }
  return { partition, service: svc, region, account, resource };
}

/** Public-partition hostname; China partitions use amazonaws.com.cn. */
export function awsHost(service: string, region: string): string {
  return region.startsWith("cn-") ? `${service}.${region}.amazonaws.com.cn` : `${service}.${region}.amazonaws.com`;
}

type CachedCreds = { creds: AwsCredentials; expiresAt: number };
const credCache = new Map<string, CachedCreds>();
/** Refresh this long before STS says they expire. */
const EXPIRY_MARGIN_MS = 2 * 60_000;
const SESSION_SECONDS = 900;

/** Test hook: clears cached role credentials. */
export function clearAwsCredentialCache(): void {
  credCache.clear();
}

function xmlTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  return m?.[1] ? m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : null;
}

/** Assumes the customer's role (cached until shortly before expiry). Throws HostHttpError on refusal. */
export async function assumeRole(ctx: ConnectorContext, host: HostInfo, region: string): Promise<AwsCredentials> {
  const grant = ctx.aws;
  if (!grant) {
    throw new HostHttpError({
      hostId: host.hostId,
      kind: "auth",
      status: null,
      message: `${host.hostName} isn't connected yet. Connect your AWS account to Pagerless.`,
    });
  }
  const key = `${grant.source.accessKeyId}|${grant.roleArn}|${grant.externalId}|${region}`;
  const hit = credCache.get(key);
  if (hit && hit.expiresAt - EXPIRY_MARGIN_MS > ctx.now()) return hit.creds;

  const url = `https://${awsHost("sts", region)}/`;
  const body = new URLSearchParams({
    Action: "AssumeRole",
    Version: "2011-06-15",
    RoleArn: grant.roleArn,
    RoleSessionName: "pagerless",
    ExternalId: grant.externalId,
    DurationSeconds: String(SESSION_SECONDS),
  }).toString();
  const headers = await signV4({
    method: "POST",
    url,
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body,
    region,
    service: "sts",
    credentials: grant.source,
    now: ctx.now(),
  });
  let res: Response;
  try {
    res = await ctx.fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new HostHttpError({
      hostId: host.hostId,
      kind: "network",
      status: null,
      message: "Couldn't reach AWS to sign in to your account.",
    });
  }
  const text = await res.text();
  if (!res.ok) {
    const code = xmlTag(text, "Code") ?? "";
    const denied = res.status === 403 || code === "AccessDenied";
    throw new HostHttpError({
      hostId: host.hostId,
      kind: denied ? "forbidden" : res.status >= 500 ? "server" : "client",
      status: res.status,
      message: denied
        ? "AWS didn't let Pagerless into your account. Check the Pagerless role still exists and trusts our account with your ExternalId."
        : `AWS refused to sign in to your account (${res.status}).`,
      hostBody: text.slice(0, 300),
    });
  }
  const accessKeyId = xmlTag(text, "AccessKeyId");
  const secretAccessKey = xmlTag(text, "SecretAccessKey");
  const sessionToken = xmlTag(text, "SessionToken");
  const expiration = Date.parse(xmlTag(text, "Expiration") ?? "");
  if (!accessKeyId || !secretAccessKey || !sessionToken) {
    throw new HostHttpError({
      hostId: host.hostId,
      kind: "host",
      status: res.status,
      message: "AWS sent a sign-in reply we couldn't read.",
    });
  }
  const creds = { accessKeyId, secretAccessKey, sessionToken };
  credCache.set(key, {
    creds,
    expiresAt: Number.isNaN(expiration) ? ctx.now() + SESSION_SECONDS * 1000 : expiration,
  });
  return creds;
}

export type AwsCall = {
  region: string;
  /** Signing name, e.g. "ecs", "lambda", "amplify". */
  service: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  query?: Query;
  /** JSON body. */
  body?: unknown;
  headers?: Record<string, string>;
};

/** One SigV4-signed JSON call into the customer's account (via the assumed role). */
export async function awsJson<T>(ctx: ConnectorContext, host: HostInfo, call: AwsCall): Promise<T> {
  const creds = await assumeRole(ctx, host, call.region);
  const url = buildUrl(`https://${awsHost(call.service, call.region)}${call.path}`, call.query);
  const body = call.body === undefined ? "" : JSON.stringify(call.body);
  const base: Record<string, string> = { ...(call.headers ?? {}) };
  if (call.body !== undefined && !Object.keys(base).some((k) => k.toLowerCase() === "content-type")) {
    base["content-type"] = "application/json";
  }
  const headers = await signV4({
    method: call.method,
    url,
    headers: base,
    body,
    region: call.region,
    service: call.service,
    credentials: creds,
    now: ctx.now(),
  });
  // requestJson re-serialises `body` with JSON.stringify, which is deterministic for the same value,
  // so the signed payload hash matches what goes on the wire.
  return requestJson<T>(ctx, host, url, {
    method: call.method,
    headers,
    body: call.body,
  });
}

/** AWS JSON 1.1 protocol (ECS): POST / with X-Amz-Target. */
export function awsTarget<T>(
  ctx: ConnectorContext,
  host: HostInfo,
  region: string,
  service: string,
  target: string,
  body: unknown,
): Promise<T> {
  return awsJson<T>(ctx, host, {
    region,
    service,
    method: "POST",
    path: "/",
    body,
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": target },
  });
}
