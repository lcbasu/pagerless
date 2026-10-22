import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { BadResource, HostHttpError } from "../../http.js";
import { ctxWith } from "../a-test-utils.js";
import { expo } from "./expo.js";
import { koyeb } from "./koyeb.js";
import { neon, snapCu } from "./neon.js";
import { pickCompute, supabase } from "./supabase.js";

const NEON = "https://console.neon.tech/api/v2/projects/shiny-wind";

describe("neon", () => {
  const eps = {
    endpoints: [
      { id: "ep-ro", type: "read_only", autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 1 },
      { id: "ep-rw", type: "read_write", autoscaling_limit_min_cu: 0.5, autoscaling_limit_max_cu: 2 },
    ],
  };

  it("lists this branch's snapshots", async () => {
    const { ctx, calls } = ctxWith([
      {
        body: {
          snapshots: [
            { id: "s1", name: "nightly", timestamp: "2026-10-22T00:00:00Z", source_branch_id: "br-main" },
            { id: "s2", timestamp: "2026-10-21T00:00:00Z", source_branch_id: "br-other" },
            { id: "s3", timestamp: "2026-10-21T00:00:00Z", source_branch_id: "br-main" },
          ],
        },
      },
    ]);
    const v = await neon.listVersions(ctx, "shiny-wind/br-main");
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: `${NEON}/snapshots`,
      headers: { authorization: "Bearer tok_test" },
    });
    expect(v.map((x) => [x.id, x.label])).toEqual([
      ["snap:s1", 'Snapshot "nightly"'],
      ["snap:s3", "Snapshot from 2026-10-21 00:00 UTC"],
    ]);
  });

  it("undo to a snapshot restores into the branch and finalizes", async () => {
    const { ctx, calls } = ctxWith([{ body: { operations: [] } }]);
    await neon.undo(ctx, "shiny-wind/br-main", "snap:s1");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${NEON}/snapshots/s1/restore`,
      body: { target_branch_id: "br-main", finalize_restore: true },
    });
  });

  it("undo to a time restores the branch from itself and keeps a backup", async () => {
    const { ctx, calls } = ctxWith([{ body: { branch: {}, operations: [] } }]);
    const r = await neon.undo(ctx, "shiny-wind/br-main", "at:2026-10-22T03:00:00+00:00");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${NEON}/branches/br-main/restore`,
      body: {
        source_branch_id: "br-main",
        source_timestamp: "2026-10-22T03:00:00.000Z",
        preserve_under_name: "br-main-before-undo-20261022T0310",
      },
    });
    expect(r.detail).toContain('kept as "br-main-before-undo-20261022T0310"');
  });

  it("undo never guesses a point in time", async () => {
    const { ctx, calls } = ctxWith([]);
    await expect(neon.undo(ctx, "shiny-wind/br-main", "")).rejects.toBeInstanceOf(BadResource);
    await expect(neon.undo(ctx, "shiny-wind/br-main", "at:yesterday")).rejects.toBeInstanceOf(BadResource);
    expect(calls).toHaveLength(0);
  });

  it("restart restarts the read-write compute", async () => {
    const { ctx, calls } = ctxWith([{ body: eps }, { body: { endpoint: {} } }]);
    await neon.restart(ctx, "shiny-wind/br-main");
    expect(calls[0]?.url).toBe(`${NEON}/branches/br-main/endpoints`);
    expect(calls[1]).toMatchObject({ method: "POST", url: `${NEON}/endpoints/ep-rw/restart` });
  });

  it("scale raises the autoscaling ceiling to an allowed size", async () => {
    const { ctx, calls } = ctxWith([{ body: eps }, { body: { endpoint: {} } }]);
    const r = await neon.scale(ctx, "shiny-wind/br-main", 1.6);
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      url: `${NEON}/endpoints/ep-rw`,
      body: { endpoint: { autoscaling_limit_min_cu: 0.5, autoscaling_limit_max_cu: 4 } },
    });
    expect(r.detail).toBe("Neon can now grow the database compute up to 4 compute units (was 2).");
    expect([snapCu(0.3), snapCu(2.5), snapCu(40)]).toEqual([0.5, 3, 16]);
  });

  it("no compute on the branch is a typed not_found", async () => {
    const { ctx } = ctxWith([{ body: { endpoints: [] } }]);
    const err = await neon.restart(ctx, "shiny-wind/br-main").catch((e: unknown) => e);
    expect((err as HostHttpError).kind).toBe("not_found");
  });
});

describe("supabase", () => {
  it("restart", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }]);
    await supabase.restart(ctx, "abcdefghijklmnop");
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "https://api.supabase.com/v1/projects/abcdefghijklmnop/restart",
      headers: { authorization: "Bearer tok_test" },
    });
  });

  it("picks compute sizes by memory", () => {
    expect(pickCompute("ci_small", 2)?.to.id).toBe("ci_medium");
    expect(pickCompute("ci_small", 3)?.to.id).toBe("ci_large");
    expect(pickCompute(undefined, 2)?.to.id).toBe("ci_micro");
    expect(pickCompute("ci_large", 0.5)?.to.id).toBe("ci_medium");
    expect(pickCompute("ci_48xlarge", 2)?.to.id).toBe("ci_48xlarge");
    expect(pickCompute("ci_24xlarge_high_memory", 2)).toBeNull();
    expect(pickCompute("ci_small", 4, new Set(["ci_small", "ci_medium"]))?.to.id).toBe("ci_medium");
  });

  it("scale applies the next compute add-on and warns about the bill", async () => {
    const { ctx, calls } = ctxWith([
      { body: { selected_addons: [{ type: "compute_instance", variant: { id: "ci_small", name: "Small" } }] } },
      { body: {} },
    ]);
    const r = await supabase.scale(ctx, "ref1", 2);
    expect(calls[0]?.url).toBe("https://api.supabase.com/v1/projects/ref1/billing/addons");
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      url: "https://api.supabase.com/v1/projects/ref1/billing/addons",
      body: { addon_type: "compute_instance", addon_variant: "ci_medium" },
    });
    expect(r.detail).toMatch(/Small to Medium.*bill/);
  });

  it("scale at the top size changes nothing", async () => {
    const { ctx, calls } = ctxWith([
      { body: { selected_addons: [{ type: "compute_instance", variant: { id: "ci_48xlarge" } }] } },
    ]);
    expect((await supabase.scale(ctx, "ref1", 2)).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("undo and versions are not supported", async () => {
    const { ctx } = ctxWith([]);
    await expect(supabase.undo(ctx, "ref1", "")).rejects.toBeInstanceOf(NotSupported);
    await expect(supabase.listVersions(ctx, "ref1")).rejects.toBeInstanceOf(NotSupported);
    expect(supabase.capabilities.undo).toBe(false);
  });
});

describe("koyeb", () => {
  const K = "https://app.koyeb.com/v1";
  const gitDef = {
    git: { repository: "github.com/maya/shop", branch: "main" },
    scalings: [{ min: 1, max: 2, scopes: ["region:fra"] }],
  };
  const deployments = [
    { id: "d3", status: "ERROR", created_at: "2026-10-22T03:09:00Z" },
    {
      id: "d2",
      status: "HEALTHY",
      created_at: "2026-10-22T03:08:00Z",
      definition: gitDef,
      metadata: { trigger: { git: { sha: "9f1c2d3e", message: "Tax" } } },
    },
    {
      id: "d1",
      status: "STOPPED",
      created_at: "2026-10-21T03:08:00Z",
      deployment_group: "prod",
      definition: gitDef,
      metadata: { trigger: { git: { sha: "1a2b3c4d" } } },
    },
  ];

  it("lists deployments with the active one live", async () => {
    const { ctx, calls } = ctxWith([
      { body: { service: { id: "svc", active_deployment_id: "d2" } } },
      { body: { deployments } },
    ]);
    const v = await koyeb.listVersions(ctx, "svc");
    expect(calls.map((c) => c.url).sort()).toEqual([`${K}/deployments?service_id=svc&limit=20`, `${K}/services/svc`]);
    expect(v.map((x) => [x.id, x.live, x.label])).toEqual([
      ["d2", true, "Tax"],
      ["d1", false, "Commit 1a2b3c4"],
    ]);
  });

  it("undo of a git service redeploys the old commit", async () => {
    const { ctx, calls } = ctxWith([{ body: { deployment: deployments[2] } }, { body: { deployment: { id: "d4" } } }]);
    const r = await koyeb.undo(ctx, "svc", "d1");
    expect(calls[0]?.url).toBe(`${K}/deployments/d1`);
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: `${K}/services/svc/redeploy`,
      body: { sha: "1a2b3c4d", deployment_group: "prod" },
    });
    expect(r.detail).toBe("Koyeb is redeploying commit 1a2b3c4.");
  });

  it("undo of a docker service restores the old definition", async () => {
    const dockerDef = { docker: { image: "ghcr.io/maya/shop:v41" }, scalings: [{ min: 1, max: 1 }] };
    const { ctx, calls } = ctxWith([
      { body: { deployment: { id: "d1", definition: dockerDef } } },
      { body: { service: {} } },
    ]);
    await koyeb.undo(ctx, "svc", "d1");
    expect(calls[1]).toMatchObject({ method: "PUT", url: `${K}/services/svc`, body: { definition: dockerDef } });
  });

  it("restart redeploys without building", async () => {
    const { ctx, calls } = ctxWith([{ body: {} }]);
    await koyeb.restart(ctx, "svc");
    expect(calls[0]).toMatchObject({ method: "POST", url: `${K}/services/svc/redeploy`, body: { skip_build: true } });
  });

  it("scale multiplies min and max of every scaling", async () => {
    const { ctx, calls } = ctxWith([
      { body: { service: { id: "svc", active_deployment_id: "d2" } } },
      { body: { deployment: deployments[1] } },
      { body: { service: {} } },
    ]);
    const r = await koyeb.scale(ctx, "svc", 2);
    expect(calls[2]).toMatchObject({
      method: "PUT",
      url: `${K}/services/svc`,
      body: { definition: { ...gitDef, scalings: [{ min: 2, max: 4, scopes: ["region:fra"] }] }, skip_build: true },
    });
    expect(r.detail).toBe("Koyeb now runs between 2 and 4 instances.");
  });
});

describe("expo", () => {
  it("everything is NotSupported and the flags say so", async () => {
    const { ctx, calls } = ctxWith([]);
    expect(expo.capabilities).toEqual({ undo: false, restart: false, scale: false, events: false });
    await expect(expo.listVersions(ctx, "app")).rejects.toBeInstanceOf(NotSupported);
    await expect(expo.undo(ctx, "app", "")).rejects.toBeInstanceOf(NotSupported);
    await expect(expo.restart(ctx, "app")).rejects.toBeInstanceOf(NotSupported);
    await expect(expo.scale(ctx, "app", 2)).rejects.toBeInstanceOf(NotSupported);
    expect(calls).toHaveLength(0);
  });

  it("HostHttpError stays the type for host failures", () => {
    expect(new HostHttpError({ hostId: "x", kind: "server", status: 500, message: "m" }).retryable).toBe(true);
  });
});
