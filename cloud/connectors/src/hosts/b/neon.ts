import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { BadResource, type HostInfo, toEpochMs } from "../../http.js";
import { ok, splitResource } from "../a-common.js";
import { client, notFound, plural, seg } from "./common.js";

/**
 * Neon API v2 (neon.com/api_spec/release/v2.json). Bearer API key.
 * Resource: `<projectId>/<branchId>` (the branch the app reads and writes).
 * Undo is a branch restore. The current state is always kept as a backup branch, so the undo itself can be undone.
 *   versions  GET   /projects/{p}/snapshots → snapshots of this branch (`snap:<id>`)
 *   undo      `snap:<id>` → POST /projects/{p}/snapshots/{id}/restore { target_branch_id, finalize_restore: true }
 *             `at:<RFC3339>` → POST /projects/{p}/branches/{b}/restore
 *                             { source_branch_id: b, source_timestamp, preserve_under_name }
 *   restart   GET /projects/{p}/branches/{b}/endpoints → POST /projects/{p}/endpoints/{e}/restart (read_write first)
 *   scale     PATCH /projects/{p}/endpoints/{e} { endpoint: { autoscaling_limit_min_cu, autoscaling_limit_max_cu } }
 */
const host: HostInfo = { hostId: "neon", hostName: "Neon" };
const call = client(host, () => "https://console.neon.tech/api/v2");

/** Compute sizes Neon accepts for autoscaling (CU). */
export const NEON_CU = [0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] as const;

type Snapshot = { id: string; name?: string; timestamp?: string; created_at?: string; source_branch_id?: string };
type Endpoint = {
  id: string;
  type?: "read_write" | "read_only";
  autoscaling_limit_min_cu?: number;
  autoscaling_limit_max_cu?: number;
};

function parse(resource: string) {
  const r = splitResource(host.hostName, resource, ["projectId", "branchId"] as const);
  return { ...r, project: `/projects/${seg(r.projectId)}` };
}

export function parseNeonSnapshots(list: Snapshot[], branchId: string): Version[] {
  return list
    .filter((s) => s.source_branch_id === undefined || s.source_branch_id === branchId)
    .map((s) => {
      const at = toEpochMs(s.timestamp ?? s.created_at);
      return {
        id: `snap:${s.id}`,
        createdAt: at,
        label: s.name
          ? `Snapshot "${s.name}"`
          : `Snapshot from ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`,
        live: false,
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function endpoints(ctx: ConnectorContext, resource: string): Promise<Endpoint[]> {
  const r = parse(resource);
  const res = await call<{ endpoints?: Endpoint[] }>(ctx, `${r.project}/branches/${seg(r.branchId)}/endpoints`);
  const list = res?.endpoints ?? [];
  if (!list.length) throw notFound(host, `a compute for the branch "${r.branchId}"`);
  return [...list].sort((a, b) => (a.type === "read_write" ? -1 : 0) - (b.type === "read_write" ? -1 : 0));
}

/** Smallest allowed size at or above `cu` (or the largest when beyond it). */
export function snapCu(cu: number): number {
  return NEON_CU.find((v) => v >= cu - 1e-9) ?? NEON_CU[NEON_CU.length - 1] ?? 16;
}

function backupName(branchId: string, now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").slice(0, 13);
  return `${branchId}-before-undo-${stamp}`;
}

export const neon: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: false },
  async listVersions(ctx, resource) {
    const r = parse(resource);
    const res = await call<{ snapshots?: Snapshot[] }>(ctx, `${r.project}/snapshots`);
    return parseNeonSnapshots(res?.snapshots ?? [], r.branchId);
  },
  async undo(ctx, resource, toVersionId) {
    const r = parse(resource);
    if (toVersionId.startsWith("snap:")) {
      const id = toVersionId.slice(5);
      await call(ctx, `${r.project}/snapshots/${seg(id)}/restore`, {
        method: "POST",
        body: { target_branch_id: r.branchId, finalize_restore: true },
      });
      return ok("Neon is putting the database back to that snapshot. The current data is kept as a backup branch.");
    }
    if (toVersionId.startsWith("at:")) {
      const at = Date.parse(toVersionId.slice(3));
      if (Number.isNaN(at)) throw new BadResource(host.hostName, toVersionId, "at:<RFC 3339 time>");
      const preserve = backupName(r.branchId, ctx.now());
      await call(ctx, `${r.project}/branches/${seg(r.branchId)}/restore`, {
        method: "POST",
        body: {
          source_branch_id: r.branchId,
          source_timestamp: new Date(at).toISOString(),
          preserve_under_name: preserve,
        },
      });
      return ok(
        `Neon put the database back to ${new Date(at).toISOString()}. The data from before is kept as "${preserve}".`,
      );
    }
    // A database has no "previous deploy" to guess at: the caller must say which point in time.
    throw new BadResource(host.hostName, toVersionId || "(empty)", "snap:<snapshot id> or at:<RFC 3339 time>");
  },
  async restart(ctx, resource) {
    const r = parse(resource);
    const [primary] = await endpoints(ctx, resource);
    if (!primary) throw notFound(host, "a compute to restart");
    await call(ctx, `${r.project}/endpoints/${seg(primary.id)}/restart`, { method: "POST" });
    return ok("Neon is restarting the database compute. Open connections will reconnect.");
  },
  async scale(ctx, resource, factor) {
    if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`scale factor must be > 0, got ${factor}`);
    const r = parse(resource);
    const [primary] = await endpoints(ctx, resource);
    if (!primary) throw notFound(host, "a compute to resize");
    const curMax = primary.autoscaling_limit_max_cu ?? 0.25;
    const curMin = primary.autoscaling_limit_min_cu ?? 0.25;
    const max = snapCu(curMax * factor);
    const min = Math.min(curMin, max);
    await call(ctx, `${r.project}/endpoints/${seg(primary.id)}`, {
      method: "PATCH",
      body: { endpoint: { autoscaling_limit_min_cu: min, autoscaling_limit_max_cu: max } },
    });
    return ok(`Neon can now grow the database compute up to ${plural(max, "compute unit")} (was ${curMax}).`);
  },
};
