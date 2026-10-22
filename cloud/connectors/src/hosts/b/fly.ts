import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import type { HostInfo } from "../../http.js";
import { ok, pickUndoTarget, scaledCount } from "../a-common.js";
import { client, notFound, plural, seg, ulidTime } from "./common.js";

/**
 * Fly.io Machines API (docs.fly.io/api/machines, openapi.json; base https://api.machines.dev). Bearer token.
 * Resource: the app name. Fly has no app-level rollback, so undo = update every Machine to an earlier image.
 *   machines  GET  /v1/apps/{app}/machines
 *   versions  GET  /v1/apps/{app}/machines/{id}/versions → [{ version, user_config }] (images, deduped)
 *   undo      POST /v1/apps/{app}/machines/{id} { config: { ...config, image }, current_version }  (one at a time)
 *   restart   POST /v1/apps/{app}/machines/{id}/restart  (started Machines)
 *   scale     up: POST /v1/apps/{app}/machines { config, region } (clone); down: POST .../{id}/stop (never destroy)
 */
const host: HostInfo = { hostId: "fly", hostName: "Fly.io" };
const call = client(host, () => "https://api.machines.dev/v1");

type MachineConfig = { image?: string; [k: string]: unknown };
type Machine = {
  id: string;
  state?: string;
  region?: string;
  instance_id?: string;
  created_at?: string;
  config?: MachineConfig;
};
type MachineVersion = { version?: string; user_config?: MachineConfig };

const app = (resource: string) => `/apps/${seg(resource)}`;

async function machines(ctx: ConnectorContext, resource: string): Promise<Machine[]> {
  const list = (await call<Machine[]>(ctx, `${app(resource)}/machines`)) ?? [];
  return list.filter((m) => m.state !== "destroyed" && m.state !== "destroying");
}

const isRunning = (m: Machine) => m.state === "started" || m.state === "starting";

/** `registry.fly.io/shop:deployment-01J9...` → `deployment-01J9...` */
export function imageLabel(image: string): string {
  const at = image.split("@")[0] ?? image;
  const tag = at.slice(at.lastIndexOf("/") + 1);
  return tag.includes(":") ? tag.slice(tag.indexOf(":") + 1) : tag;
}

/** Distinct images a Machine has run, newest first. Version id = image reference. */
export function parseFlyVersions(versions: MachineVersion[], liveImage: string | undefined): Version[] {
  const seen = new Set<string>();
  const out: Version[] = [];
  const sorted = [...versions].sort((a, b) => ulidTime(b.version ?? "") - ulidTime(a.version ?? ""));
  for (const v of sorted) {
    const image = v.user_config?.image;
    if (!image || seen.has(image)) continue;
    seen.add(image);
    out.push({
      id: image,
      createdAt: ulidTime(v.version ?? ""),
      label: `Image ${imageLabel(image)}`,
      live: image === liveImage,
    });
  }
  return out;
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const all = await machines(ctx, resource);
  const ref = all.find(isRunning) ?? all[0];
  if (!ref) throw notFound(host, `any Machines in the app "${resource}"`);
  const versions = (await call<MachineVersion[]>(ctx, `${app(resource)}/machines/${seg(ref.id)}/versions`)) ?? [];
  const live = parseFlyVersions(versions, ref.config?.image);
  if (ref.config?.image && !live.some((v) => v.live)) {
    live.unshift({ id: ref.config.image, createdAt: 0, label: `Image ${imageLabel(ref.config.image)}`, live: true });
  }
  return live;
}

export const fly: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: false },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const target = pickUndoTarget(host.hostName, toVersionId ? [] : await listVersions(ctx, resource), toVersionId);
    const image = target.id;
    const all = await machines(ctx, resource);
    let updated = 0;
    // One Machine at a time so the app keeps serving while it rolls back.
    for (const m of all) {
      if (!m.config || m.config.image === image) continue;
      await call(ctx, `${app(resource)}/machines/${seg(m.id)}`, {
        method: "POST",
        body: { config: { ...m.config, image }, ...(m.instance_id ? { current_version: m.instance_id } : {}) },
        timeoutMs: 60_000,
      });
      updated += 1;
    }
    return ok(
      updated
        ? `Fly.io moved ${plural(updated, "Machine")} back to ${imageLabel(image)}.`
        : `Every Fly.io Machine already runs ${imageLabel(image)}.`,
    );
  },
  async restart(ctx, resource) {
    const running = (await machines(ctx, resource)).filter((m) => m.state === "started");
    if (!running.length)
      return { ok: false, detail: "No Fly.io Machines are running, so there is nothing to restart." };
    for (const m of running) {
      await call(ctx, `${app(resource)}/machines/${seg(m.id)}/restart`, { method: "POST", timeoutMs: 60_000 });
    }
    return ok(`Fly.io restarted ${plural(running.length, "Machine")}.`);
  },
  async scale(ctx, resource, factor) {
    const all = await machines(ctx, resource);
    const running = all.filter(isRunning);
    const template = running[0] ?? all[0];
    if (!template?.config) throw notFound(host, `any Machines in the app "${resource}" to copy`);
    const target = scaledCount(running.length, factor);
    if (target > running.length) {
      for (let i = running.length; i < target; i++) {
        await call(ctx, `${app(resource)}/machines`, {
          method: "POST",
          body: { config: template.config, region: template.region },
          timeoutMs: 60_000,
        });
      }
      return ok(`Fly.io now runs ${plural(target, "Machine")} (added ${target - running.length}).`);
    }
    if (target < running.length) {
      // Stop the newest first; stopped Machines can be started again, nothing is destroyed.
      const extra = [...running]
        .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))
        .slice(0, running.length - target);
      for (const m of extra) {
        await call(ctx, `${app(resource)}/machines/${seg(m.id)}/stop`, { method: "POST", body: {} });
      }
      return ok(`Fly.io now runs ${plural(target, "Machine")} (stopped ${extra.length}).`);
    }
    return ok(`Fly.io already runs ${plural(target, "Machine")}.`);
  },
};
