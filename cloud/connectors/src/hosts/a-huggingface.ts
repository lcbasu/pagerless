import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { type HostInfo, type RequestOptions, requestJson, toEpochMs } from "../http.js";
import { type ConnectInfo, NothingToUndo, ok, shortLabel, splitResource } from "./a-common.js";

/**
 * Hugging Face Spaces (huggingface.co/docs/hub/api). Resource: "<owner>/<space>".
 * A Space runs the head of its `main` branch, so versions are commits on main.
 *   versions  GET  /api/spaces/{repo}/commits/main
 *   undo      POST /api/spaces/{repo}/branch/{backup}  { startingPoint: head }            keep the bad head reachable
 *             POST /api/spaces/{repo}/branch/main      { startingPoint: target, overwrite: true }
 *             (No revert API exists. `overwrite` is in huggingface_hub/huggingface.js; whether the Hub allows it on the
 *             default branch is unverified until the M5 contract test against a sandbox Space.)
 *   restart   POST /api/spaces/{repo}/restart
 *   scale     GET  /api/spaces/{repo}/runtime -> hardware; POST /api/spaces/{repo}/hardware { flavor }
 */
const API = "https://huggingface.co/api/spaces";
const host: HostInfo = { hostId: "huggingface", hostName: "Hugging Face" };

type Commit = { id: string; title?: string; message?: string; date?: string };
type Runtime = { stage?: string; hardware?: { current?: string | null; requested?: string | null } };

/** Hardware ladders, smallest first. Scaling moves one step along the ladder the Space is on. */
export const HF_LADDERS: readonly (readonly string[])[] = [
  ["cpu-basic", "cpu-upgrade"],
  ["t4-small", "t4-medium", "l4x1", "a10g-small", "a10g-large", "a10g-largex2", "a10g-largex4"],
];

export function nextFlavor(current: string, factor: number): string | null {
  if (!Number.isFinite(factor) || factor <= 0) throw new RangeError(`scale factor must be > 0, got ${factor}`);
  if (factor === 1) return null;
  for (const ladder of HF_LADDERS) {
    const i = ladder.indexOf(current);
    if (i < 0) continue;
    return ladder[factor > 1 ? i + 1 : i - 1] ?? null;
  }
  return null;
}

const space = (resource: string) => {
  const { owner, name } = splitResource(host.hostName, resource, ["owner", "name"] as const);
  return `${API}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
};
const call = <T>(ctx: ConnectorContext, url: string, opts: RequestOptions = {}) => requestJson<T>(ctx, host, url, opts);

export function parseHfCommits(list: Commit[]): Version[] {
  return list.map((c, i) => ({
    id: c.id,
    createdAt: toEpochMs(c.date),
    label: shortLabel(c.title ?? c.message, `Commit ${c.id.slice(0, 7)}`),
    live: i === 0,
  }));
}

async function listVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  // The API returns newest first; keep that order (it's the branch order, robust to clock skew).
  return parseHfCommits((await call<Commit[]>(ctx, `${space(resource)}/commits/main`)) ?? []);
}

export const huggingface: Connector = {
  hostId: host.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions,
  async undo(ctx, resource, toVersionId) {
    const versions = await listVersions(ctx, resource);
    const head = versions[0];
    const target = toVersionId ? (versions.find((v) => v.id === toVersionId) ?? { id: toVersionId }) : versions[1];
    if (!head || !target) throw new NothingToUndo(host.hostName);
    if (target.id === head.id) return ok("That version is already live.");
    const backup = `pagerless-before-undo-${ctx.now()}`;
    await call(ctx, `${space(resource)}/branch/${backup}`, { method: "POST", body: { startingPoint: head.id } });
    await call(ctx, `${space(resource)}/branch/main`, {
      method: "POST",
      body: { startingPoint: target.id, overwrite: true },
    });
    const label = "label" in target ? `"${target.label}"` : target.id.slice(0, 7);
    return ok(`The Space is rebuilding from ${label}. The undone version is saved on branch ${backup}.`);
  },
  async restart(ctx, resource) {
    await call(ctx, `${space(resource)}/restart`, { method: "POST" });
    return ok("Restarted the Space.");
  },
  async scale(ctx, resource, factor) {
    const runtime = await call<Runtime>(ctx, `${space(resource)}/runtime`);
    const current = runtime?.hardware?.requested ?? runtime?.hardware?.current ?? "";
    const flavor = nextFlavor(current, factor);
    if (!flavor) throw new Error(`Hugging Face: no ${factor > 1 ? "larger" : "smaller"} hardware after "${current}".`);
    await call(ctx, `${space(resource)}/hardware`, { method: "POST", body: { flavor } });
    return ok(`The Space is moving from ${current} to ${flavor} hardware (billed by Hugging Face).`);
  },
};

export const huggingfaceConnect: ConnectInfo = {
  kind: "oauth",
  authorizeUrl:
    "https://huggingface.co/oauth/authorize?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&scope={scope}&state={state}",
  tokenUrl: "https://huggingface.co/oauth/token",
  scopes: ["openid", "profile", "write-repos", "manage-repos"],
  pkce: true,
  scopeSeparator: " ",
  resource: "<owner>/<space>",
};
