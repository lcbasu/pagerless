import type { ConnectorResult, Version } from "@pagerless/schema";
import { BadResource } from "../http.js";

/**
 * How a customer connects a host. Used by the api to render "Connect" and run the OAuth dance.
 * `authorizeUrl` is a template: `{client_id}`, `{redirect_uri}`, `{state}` and `{scope}` are URL-encoded
 * and substituted by the api. `{slug}` (Vercel) is the integration slug from config.
 */
export type ConnectInfo =
  | {
      kind: "oauth";
      authorizeUrl: string;
      tokenUrl: string;
      /** Requested scopes, least privilege for undo/restart/scale. Empty when the host has no scope model. */
      scopes: readonly string[];
      scopeSeparator: " " | ",";
      /** The host requires PKCE (S256) on the authorize + token calls. */
      pkce?: boolean;
      /** Shape of the `resource` string the connector expects, shown to whoever wires an app. */
      resource: string;
      notes?: string;
    }
  | {
      kind: "token";
      /** What the customer pastes, in plain words. */
      tokenLabel: string;
      helpUrl: string;
      resource: string;
      notes?: string;
    }
  | { kind: "none"; resource: string; notes?: string };

/** Fills an authorize URL template. Values are URL-encoded. */
export function fillAuthorizeUrl(
  info: Extract<ConnectInfo, { kind: "oauth" }>,
  values: { client_id: string; redirect_uri: string; state: string; slug?: string },
): string {
  const vars: Record<string, string> = {
    client_id: values.client_id,
    redirect_uri: values.redirect_uri,
    state: values.state,
    slug: values.slug ?? "",
    scope: info.scopes.join(info.scopeSeparator),
  };
  return info.authorizeUrl.replace(/\{(\w+)\}/g, (m, key: string) =>
    key in vars ? encodeURIComponent(vars[key] ?? "") : m,
  );
}

/** Splits `resource` on `/` into exactly `names.length` non-empty parts, or throws BadResource. */
export function splitResource<const N extends readonly string[]>(
  hostName: string,
  resource: string,
  names: N,
): { [K in N[number]]: string } {
  const parts = resource.split("/");
  if (parts.length !== names.length || parts.some((p) => p.trim() === "")) {
    throw new BadResource(hostName, resource, names.map((n) => `<${n}>`).join("/"));
  }
  const out: Record<string, string> = {};
  names.forEach((n, i) => {
    out[n] = parts[i] ?? "";
  });
  return out as { [K in N[number]]: string };
}

/** Newest first, stable. */
export function newestFirst(versions: Version[]): Version[] {
  return [...versions].sort((a, b) => b.createdAt - a.createdAt);
}

export class NothingToUndo extends Error {
  constructor(hostName: string) {
    super(`${hostName}: there is no earlier working version to go back to.`);
    this.name = "NothingToUndo";
  }
}

/**
 * Chooses where `undo` goes. A given id wins. Otherwise: the newest version older than the live one
 * (versions are newest first). Throws NothingToUndo when there is none.
 */
export function pickUndoTarget(hostName: string, versions: Version[], toVersionId: string): Version | { id: string } {
  if (toVersionId) return versions.find((v) => v.id === toVersionId) ?? { id: toVersionId };
  const liveIdx = versions.findIndex((v) => v.live);
  const target = versions.slice(liveIdx + 1).find((v) => !v.live);
  if (!target) throw new NothingToUndo(hostName);
  return target;
}

export function describeVersion(v: Version | { id: string }): string {
  return "label" in v && v.label ? `"${v.label}"` : v.id;
}

export function ok(detail: string): ConnectorResult {
  return { ok: true, detail };
}

/** Scale target from a current count and a factor. Rounds up so 1 × 1.5 → 2; never below 1. */
export function scaledCount(current: number, factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`scale factor must be > 0, got ${factor}`);
  return Math.max(1, Math.ceil(Math.max(1, current) * factor - 1e-9));
}

/** First line, trimmed to a readable length; host text is untrusted and only ever shown as a label. */
export function shortLabel(text: unknown, fallback: string): string {
  if (typeof text !== "string") return fallback;
  const line = text.split("\n")[0]?.trim() ?? "";
  if (!line) return fallback;
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}
