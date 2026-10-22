import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, describeVersion, ok, pickUndoTarget, scaledCount, shortLabel } from "./a-common.js";

/**
 * Heroku Platform API v3 (devcenter.heroku.com/articles/platform-api-reference).
 * Resource: the app name or id.
 *   releases  GET    /apps/{app}/releases   Range: version ..; order=desc, max=50
 *   rollback  POST   /apps/{app}/releases   { release }
 *   restart   DELETE /apps/{app}/dynos
 *   scale     GET/PATCH /apps/{app}/formation   { updates: [{ type, quantity }] }
 */
const API = "https://api.heroku.com";
const host: HostInfo = { hostId: "heroku", hostName: "Heroku" };
const HEADERS = { accept: "application/vnd.heroku+json; version=3" };

type Release = {
  id: string;
  version: number;
  created_at: string;
  description?: string;
  status?: string;
  current?: boolean;
  eligible_for_rollback?: boolean;
};
type Formation = { type: string; quantity: number };

const call = <T>(ctx: ConnectorContext, path: string, opts: RequestOptions = {}) =>
  requestJson<T>(ctx, host, `${API}${path}`, { ...opts, headers: { ...HEADERS, ...opts.headers } });

const app = (resource: string) => `/apps/${encodeURIComponent(resource)}`;

export function parseHerokuReleases(list: Release[]): Version[] {
  return list
    .filter(
      (r) =>
        r.current === true ||
        ((r.status === undefined || r.status === "succeeded") && r.eligible_for_rollback !== false),
    )
    .map((r) => ({
      id: r.id,
      createdAt: toEpochMs(r.created_at),
      label: shortLabel(r.description, `Release ${r.version}`),
      live: r.current === true,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const list = await call<Release[]>(ctx, `${app(resource)}/releases`, {
    headers: { range: "version ..; order=desc, max=50" },
  });
  return parseHerokuReleases(list ?? []);
}

export const heroku: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, `${app(resource)}/releases`, { method: "POST", body: { release: target.id } });
    return ok(`Heroku is rolling back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    await call(ctx, `${app(resource)}/dynos`, { method: "DELETE" });
    return ok("Restarted every running process on Heroku.");
  },
  async scale(ctx, resource, factor) {
    const formation = (await call<Formation[]>(ctx, `${app(resource)}/formation`)) ?? [];
    // Capacity means the web tier; apps without one scale every running process type.
    const web = formation.filter((f) => f.type === "web");
    const targets = (web.length ? web : formation.filter((f) => f.quantity > 0)).map((f) => ({
      type: f.type,
      quantity: scaledCount(f.quantity, factor),
    }));
    if (!targets.length) throw new Error("Heroku: this app has no running processes to scale.");
    await call(ctx, `${app(resource)}/formation`, { method: "PATCH", body: { updates: targets } });
    return ok(`Heroku now runs ${targets.map((t) => `${t.quantity} ${t.type}`).join(", ")}.`);
  },
};

export const herokuConnect: ConnectInfo = {
  kind: "oauth",
  // Heroku takes the redirect URI from the registered client, not the request.
  authorizeUrl:
    "https://id.heroku.com/oauth/authorize?client_id={client_id}&response_type=code&scope={scope}&state={state}",
  tokenUrl: "https://id.heroku.com/oauth/token",
  scopes: ["write"],
  scopeSeparator: " ",
  resource: "<app name>",
  notes: "write = read/write on apps, excluding account details and config vars.",
};
