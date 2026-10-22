import { type Connector, NotSupported } from "@pagerless/schema";
import type { HostInfo } from "../../http.js";
import { ok } from "../a-common.js";
import { client, seg } from "./common.js";

/**
 * Supabase Management API (api.supabase.com/api/v1-json). Bearer token (PAT or OAuth app).
 * Resource: the project ref.
 *   restart  POST  /v1/projects/{ref}/restart
 *   scale    GET   /v1/projects/{ref}/billing/addons → selected_addons[type=compute_instance].variant.id
 *            PATCH /v1/projects/{ref}/billing/addons { addon_type: "compute_instance", addon_variant }
 *   undo     NotSupported: Supabase has no safe "go back" for a database; point-in-time recovery replaces data.
 */
const host: HostInfo = { hostId: "supabase", hostName: "Supabase" };
const call = client(host, () => "https://api.supabase.com/v1");

/** Compute sizes by memory (GB), from Supabase's compute add-on table. Variants outside the general line are left alone. */
export const SUPABASE_COMPUTE: ReadonlyArray<{ id: string; memGb: number; name: string }> = [
  { id: "ci_micro", memGb: 1, name: "Micro" },
  { id: "ci_small", memGb: 2, name: "Small" },
  { id: "ci_medium", memGb: 4, name: "Medium" },
  { id: "ci_large", memGb: 8, name: "Large" },
  { id: "ci_xlarge", memGb: 16, name: "XL" },
  { id: "ci_2xlarge", memGb: 32, name: "2XL" },
  { id: "ci_4xlarge", memGb: 64, name: "4XL" },
  { id: "ci_8xlarge", memGb: 128, name: "8XL" },
  { id: "ci_12xlarge", memGb: 192, name: "12XL" },
  { id: "ci_16xlarge", memGb: 256, name: "16XL" },
  { id: "ci_24xlarge", memGb: 384, name: "24XL" },
  { id: "ci_48xlarge", memGb: 768, name: "48XL" },
];

type Addons = {
  selected_addons?: Array<{ type?: string; variant?: { id?: string } }>;
  available_addons?: Array<{ type?: string; variants?: Array<{ id?: string }> }>;
};

/**
 * Picks the compute size for `factor`: the smallest size with at least current × factor memory when growing,
 * the largest with at most that when shrinking. `null` when the current size isn't a general-purpose one.
 */
export function pickCompute(currentId: string | undefined, factor: number, allowed?: ReadonlySet<string>) {
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`scale factor must be > 0, got ${factor}`);
  // Projects without a compute add-on run the smallest paid size's predecessor (Nano, 0.5 GB).
  const cur = currentId
    ? SUPABASE_COMPUTE.find((c) => c.id === currentId)
    : { id: "ci_nano", memGb: 0.5, name: "Nano" };
  if (!cur) return null;
  const want = cur.memGb * factor;
  const options = SUPABASE_COMPUTE.filter((c) => !allowed || allowed.has(c.id));
  const next =
    factor >= 1
      ? (options.find((c) => c.memGb >= want - 1e-9 && c.memGb > cur.memGb) ?? options[options.length - 1])
      : [...options].reverse().find((c) => c.memGb <= want + 1e-9);
  return next ? { from: cur, to: next } : null;
}

export const supabase: Connector = {
  hostId: host.hostId,
  capabilities: { undo: false, restart: true, scale: true, events: false },
  async listVersions() {
    throw new NotSupported(host.hostId, "listVersions");
  },
  async undo() {
    throw new NotSupported(host.hostId, "undo");
  },
  async restart(ctx, resource) {
    await call(ctx, `/projects/${seg(resource)}/restart`, { method: "POST" });
    return ok("Supabase is restarting the project. It is usually back within a few minutes.");
  },
  async scale(ctx, resource, factor) {
    const addons = (await call<Addons>(ctx, `/projects/${seg(resource)}/billing/addons`)) ?? {};
    const current = addons.selected_addons?.find((a) => a.type === "compute_instance")?.variant?.id;
    const avail = addons.available_addons?.find((a) => a.type === "compute_instance")?.variants;
    const allowed = avail?.length ? new Set(avail.map((v) => v.id ?? "")) : undefined;
    const pick = pickCompute(current, factor, allowed);
    if (!pick || pick.to.id === pick.from.id) {
      return {
        ok: false,
        detail: "Supabase has no compute size to move to from here. Change it in the Supabase dashboard.",
      };
    }
    await call(ctx, `/projects/${seg(resource)}/billing/addons`, {
      method: "PATCH",
      body: { addon_type: "compute_instance", addon_variant: pick.to.id },
    });
    return ok(
      `Supabase is moving the database from ${pick.from.name} to ${pick.to.name} compute. This changes your Supabase bill and briefly restarts the database.`,
    );
  },
};
