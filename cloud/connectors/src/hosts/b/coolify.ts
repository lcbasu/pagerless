import { type Connector, type ConnectorContext, NotSupported, type Version } from "@pagerless/schema";
import { BadResource, type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget } from "../a-common.js";
import { client, seg } from "./common.js";

/**
 * Coolify v4 API (coolify.io/docs/api-reference; openapi.yaml in coollabsio/coolify v4.x). Bearer team token.
 * Self-hosted: the API base comes from ConnectorContext.baseUrl (default Coolify Cloud).
 * Resource: the application UUID.
 *   versions  GET  /applications/{uuid}/rollback-images → { current, images: [{ tag, created_at, is_current }] }
 *   undo      POST /applications/{uuid}/rollback { commit: <image tag> }   (v4.3+)
 *   restart   POST /applications/{uuid}/restart
 *   scale     not offered by Coolify.
 */
const host: HostInfo = { hostId: "coolify", hostName: "Coolify" };
export const COOLIFY_CLOUD_API = "https://app.coolify.io/api/v1";

/** Accepts `https://host` or `https://host/api/v1`; only https (or http on localhost for dev). */
export function coolifyBase(ctx: ConnectorContext): string {
  const raw = (ctx.baseUrl ?? COOLIFY_CLOUD_API).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadResource(host.hostName, raw, "an https URL to your Coolify, like https://coolify.example.com");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new BadResource(host.hostName, raw, "an https URL to your Coolify (tokens are never sent over plain http)");
  }
  return raw.endsWith("/api/v1") ? raw : `${raw}/api/v1`;
}

const call = client(host, coolifyBase);

type RollbackImages = {
  current?: string | null;
  images?: Array<{ tag?: string; created_at?: string; is_current?: boolean; source?: string }>;
};

export function parseCoolifyImages(res: RollbackImages): Version[] {
  const seen = new Set<string>();
  const out: Version[] = [];
  for (const img of res.images ?? []) {
    if (!img.tag || seen.has(img.tag)) continue;
    seen.add(img.tag);
    out.push({
      id: img.tag,
      createdAt: toEpochMs(img.created_at),
      label: `Build ${img.tag.slice(0, 7)}`,
      live: img.is_current === true || img.tag === res.current,
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  return parseCoolifyImages((await call<RollbackImages>(ctx, `/applications/${seg(resource)}/rollback-images`)) ?? {});
}

export const coolify: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: false, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    await call(ctx, `/applications/${seg(resource)}/rollback`, { method: "POST", body: { commit: target.id } });
    return ok(`Coolify is going back to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    await call(ctx, `/applications/${seg(resource)}/restart`, { method: "POST" });
    return ok("Coolify is restarting the app.");
  },
  async scale() {
    throw new NotSupported(host.hostId, "scale");
  },
};
