import { type Connector, type ConnectorContext, NotSupported, type Version } from "@pagerless/schema";
import { BadResource, type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget, scaledCount, shortLabel } from "../a-common.js";
import { client, notFound } from "./common.js";

/* ---------------------------------------------------------------- Cloud Run -------------------------------------------------------------- */

/**
 * Cloud Run Admin API v2 (cloud.google.com/run/docs/reference/rest/v2). Google OAuth access token.
 * Resource: `projects/<project>/locations/<region>/services/<service>`.
 * Writes are read-modify-write on the whole Service with its etag, so a concurrent change fails instead of
 * being overwritten.
 *   versions  GET   v2/{service}/revisions?pageSize=20  + GET v2/{service} (trafficStatuses = live)
 *   undo      PATCH v2/{service} { ...service, traffic: [{ type: REVISION, revision, percent: 100 }] }
 *   restart   PATCH v2/{service} with a changed template label → a fresh revision (only when traffic follows latest)
 *   scale     PATCH v2/{service} template.scaling.maxInstanceCount × factor (same rule)
 */
const runHost: HostInfo = { hostId: "gcp-cloud-run", hostName: "Google Cloud Run" };
const runCall = client(runHost, () => "https://run.googleapis.com/v2");
const RUN_EXPECTED = "projects/<project>/locations/<region>/services/<service>";
const LATEST = "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST";
const REVISION = "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION";

export function parseRunResource(resource: string): string {
  if (!/^projects\/[a-z0-9-:.]+\/locations\/[a-z0-9-]+\/services\/[a-z0-9-]+$/i.test(resource)) {
    throw new BadResource(runHost.hostName, resource, RUN_EXPECTED);
  }
  return resource;
}

type Traffic = { type?: string; revision?: string; percent?: number; tag?: string };
type RunService = {
  name?: string;
  etag?: string;
  latestReadyRevision?: string;
  traffic?: Traffic[];
  trafficStatuses?: Traffic[];
  template?: {
    revision?: string;
    labels?: Record<string, string>;
    scaling?: { minInstanceCount?: number; maxInstanceCount?: number };
    [k: string]: unknown;
  };
  [k: string]: unknown;
};
type Revision = { name: string; createTime?: string; reconciling?: boolean; conditions?: unknown[] };

const shortName = (full: string | undefined) => (full ?? "").split("/").pop() ?? "";

/** Short revision names now receiving traffic. */
export function servingRevisions(svc: RunService): Set<string> {
  const out = new Set<string>();
  for (const t of svc.trafficStatuses ?? svc.traffic ?? []) {
    if ((t.percent ?? 0) <= 0) continue;
    if (t.type === REVISION && t.revision) out.add(t.revision);
    else if (t.type === LATEST && svc.latestReadyRevision) out.add(shortName(svc.latestReadyRevision));
  }
  return out;
}

/** True when 100% of traffic follows the latest revision, so a new revision actually serves. */
export function followsLatest(svc: RunService): boolean {
  const t = svc.traffic ?? [];
  return t.length === 0 || t.every((x) => x.type === LATEST || (x.percent ?? 0) === 0);
}

async function getService(ctx: ConnectorContext, name: string): Promise<RunService> {
  const svc = await runCall<RunService>(ctx, `/${name}`);
  if (!svc?.name) throw notFound(runHost, `the service "${name}"`);
  return svc;
}

async function runVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const name = parseRunResource(resource);
  const [svc, revs] = await Promise.all([
    getService(ctx, name),
    runCall<{ revisions?: Revision[] }>(ctx, `/${name}/revisions`, { query: { pageSize: 20 } }),
  ]);
  const serving = servingRevisions(svc);
  return (revs?.revisions ?? [])
    .map((r) => {
      const id = shortName(r.name);
      return { id, createdAt: toEpochMs(r.createTime), label: `Version ${id}`, live: serving.has(id) };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function writeService(ctx: ConnectorContext, name: string, svc: RunService) {
  return runCall(ctx, `/${name}`, { method: "PATCH", body: svc });
}

const PINNED =
  "Cloud Run is sending traffic to a chosen version, so a new version wouldn't get any. Undo or move traffic back to the latest version first.";

export const gcpCloudRun: Connector = {
  hostId: runHost.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions: runVersions,
  async undo(ctx, resource, toVersionId) {
    const name = parseRunResource(resource);
    const target = pickUndoTarget(runHost.hostName, toVersionId ? [] : await runVersions(ctx, resource), toVersionId);
    const svc = await getService(ctx, name);
    await writeService(ctx, name, { ...svc, traffic: [{ type: REVISION, revision: target.id, percent: 100 }] });
    return ok(`Google Cloud Run now sends all traffic to ${describeVersion(target)}.`);
  },
  async restart(ctx, resource) {
    const name = parseRunResource(resource);
    const svc = await getService(ctx, name);
    if (!followsLatest(svc)) return { ok: false, detail: PINNED };
    const { revision: _fixedName, ...template } = svc.template ?? {};
    await writeService(ctx, name, {
      ...svc,
      template: { ...template, labels: { ...(template.labels ?? {}), "pagerless-restart": String(ctx.now()) } },
    });
    return ok("Google Cloud Run is starting a fresh copy of the current version.");
  },
  async scale(ctx, resource, factor) {
    const name = parseRunResource(resource);
    const svc = await getService(ctx, name);
    if (!followsLatest(svc)) return { ok: false, detail: PINNED };
    const { revision: _fixedName, ...template } = svc.template ?? {};
    // Cloud Run's default ceiling is 100 instances when none is set.
    const curMax = template.scaling?.maxInstanceCount ?? 100;
    const max = scaledCount(curMax, factor);
    const min = Math.min(template.scaling?.minInstanceCount ?? 0, max);
    await writeService(ctx, name, {
      ...svc,
      template: { ...template, scaling: { ...(template.scaling ?? {}), minInstanceCount: min, maxInstanceCount: max } },
    });
    return ok(`Google Cloud Run can now run up to ${max} instances (was ${curMax}).`);
  },
};

/* ------------------------------------------------------------- Firebase Hosting ---------------------------------------------------------- */

/**
 * Firebase Hosting REST API v1beta1 (firebase.google.com/docs/reference/hosting/rest). Google OAuth access token.
 * Resource: `sites/<site>` (live channel) or `sites/<site>/channels/<channel>`.
 *   versions  GET  v1beta1/{channel}/releases?pageSize=20  (newest first; the newest is live)
 *   undo      POST v1beta1/{channel}/releases?versionName=sites/<site>/versions/<id>   (release an old version)
 *   restart, scale: not applicable to static hosting.
 */
const fbHost: HostInfo = { hostId: "firebase-hosting", hostName: "Firebase Hosting" };
const fbCall = client(fbHost, () => "https://firebasehosting.googleapis.com/v1beta1");
const FB_EXPECTED = "sites/<site> or sites/<site>/channels/<channel>";

export function parseFirebaseResource(resource: string): { site: string; channel: string } {
  const m = /^sites\/([a-z0-9-]+)(?:\/channels\/([a-z0-9_-]+))?$/i.exec(resource);
  if (!m?.[1]) throw new BadResource(fbHost.hostName, resource, FB_EXPECTED);
  return { site: m[1], channel: `sites/${m[1]}/channels/${m[2] ?? "live"}` };
}

type Release = {
  name?: string;
  type?: string;
  releaseTime?: string;
  message?: string;
  version?: { name?: string; createTime?: string; status?: string };
};

export function parseFirebaseReleases(list: Release[]): Version[] {
  const out: Version[] = [];
  const seen = new Set<string>();
  const sorted = [...list].sort((a, b) => toEpochMs(b.releaseTime) - toEpochMs(a.releaseTime));
  sorted.forEach((r, i) => {
    const v = r.version?.name;
    if (!v || r.type === "SITE_DISABLE" || seen.has(v)) return;
    seen.add(v);
    out.push({
      id: v,
      createdAt: toEpochMs(r.releaseTime ?? r.version?.createTime),
      label: shortLabel(r.message, `Release of ${shortName(v)}`),
      live: i === 0,
    });
  });
  return out;
}

async function fbVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const { channel } = parseFirebaseResource(resource);
  const res = await fbCall<{ releases?: Release[] }>(ctx, `/${channel}/releases`, { query: { pageSize: 20 } });
  return parseFirebaseReleases(res?.releases ?? []);
}

export const firebaseHosting: Connector = {
  hostId: fbHost.hostId,
  capabilities: { undo: true, restart: false, scale: false, events: true },
  listVersions: fbVersions,
  async undo(ctx, resource, toVersionId) {
    const { site, channel } = parseFirebaseResource(resource);
    const target = pickUndoTarget(fbHost.hostName, toVersionId ? [] : await fbVersions(ctx, resource), toVersionId);
    if (!target.id.startsWith(`sites/${site}/versions/`)) {
      throw new BadResource(fbHost.hostName, target.id, `sites/${site}/versions/<version id>`);
    }
    await fbCall(ctx, `/${channel}/releases`, {
      method: "POST",
      query: { versionName: target.id },
      body: { message: "Undo by Pagerless" },
    });
    return ok(`Firebase Hosting is serving ${describeVersion(target)} again.`);
  },
  async restart() {
    throw new NotSupported(fbHost.hostId, "restart");
  },
  async scale() {
    throw new NotSupported(fbHost.hostId, "scale");
  },
};
