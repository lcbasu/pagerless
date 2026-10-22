import { NotSupported } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { BadResource } from "../../http.js";
import { ctxWith } from "../a-test-utils.js";
import { azureAppService, azureContainerApps } from "./azure.js";
import { firebaseHosting, gcpCloudRun, parseFirebaseResource } from "./google.js";

const RUN = "projects/maya-shop/locations/us-central1/services/web";
const RUN_URL = `https://run.googleapis.com/v2/${RUN}`;
const svcLatest = {
  name: RUN,
  etag: '"e1"',
  latestReadyRevision: `${RUN}/revisions/web-00042-abc`,
  traffic: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", percent: 100 }],
  trafficStatuses: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", percent: 100 }],
  template: {
    revision: "web-custom",
    labels: { team: "shop" },
    scaling: { maxInstanceCount: 20 },
    containers: [{ image: "x" }],
  },
};

describe("gcp-cloud-run", () => {
  it("validates the resource", async () => {
    const { ctx } = ctxWith([]);
    await expect(gcpCloudRun.restart(ctx, "web")).rejects.toBeInstanceOf(BadResource);
  });

  it("lists revisions with the serving one live", async () => {
    const { ctx, calls } = ctxWith([
      { body: svcLatest },
      {
        body: {
          revisions: [
            { name: `${RUN}/revisions/web-00041-xyz`, createTime: "2026-10-21T03:08:00Z" },
            { name: `${RUN}/revisions/web-00042-abc`, createTime: "2026-10-22T03:08:00Z" },
          ],
        },
      },
    ]);
    const v = await gcpCloudRun.listVersions(ctx, RUN);
    expect(calls.map((c) => c.url).sort()).toEqual([RUN_URL, `${RUN_URL}/revisions?pageSize=20`]);
    expect(calls[0]?.headers.authorization).toBe("Bearer tok_test");
    expect(v.map((x) => [x.id, x.live])).toEqual([
      ["web-00042-abc", true],
      ["web-00041-xyz", false],
    ]);
  });

  it("undo sends 100% of traffic to the old revision, keeping the etag", async () => {
    const { ctx, calls } = ctxWith([{ body: svcLatest }, { body: { name: "operations/1" } }]);
    const r = await gcpCloudRun.undo(ctx, RUN, "web-00041-xyz");
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      url: RUN_URL,
      body: {
        etag: '"e1"',
        traffic: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION", revision: "web-00041-xyz", percent: 100 }],
      },
    });
    expect(r.ok).toBe(true);
  });

  it("restart bumps a template label and drops a fixed revision name", async () => {
    const { ctx, calls } = ctxWith([{ body: svcLatest }, { body: { name: "operations/2" } }]);
    await gcpCloudRun.restart(ctx, RUN);
    const body = (calls[1]?.body ?? { template: {} }) as { template: Record<string, unknown> };
    expect(body.template.labels).toEqual({ team: "shop", "pagerless-restart": String(Date.UTC(2026, 9, 22, 3, 10)) });
    expect(body.template.revision).toBeUndefined();
    expect(body.template.containers).toEqual([{ image: "x" }]);
  });

  it("scale raises template.scaling.maxInstanceCount", async () => {
    const { ctx, calls } = ctxWith([{ body: svcLatest }, { body: { name: "operations/3" } }]);
    const r = await gcpCloudRun.scale(ctx, RUN, 2);
    expect(calls[1]?.body).toMatchObject({
      template: { scaling: { minInstanceCount: 0, maxInstanceCount: 40 } },
    });
    expect(r.detail).toBe("Google Cloud Run can now run up to 40 instances (was 20).");
  });

  it("restart and scale refuse when traffic is pinned to an old revision", async () => {
    const pinned = {
      ...svcLatest,
      traffic: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION", revision: "web-00041-xyz", percent: 100 }],
    };
    const { ctx, calls } = ctxWith([{ body: pinned }, { body: pinned }]);
    expect((await gcpCloudRun.restart(ctx, RUN)).ok).toBe(false);
    expect((await gcpCloudRun.scale(ctx, RUN, 2)).ok).toBe(false);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});

describe("firebase-hosting", () => {
  it("parses site and channel", () => {
    expect(parseFirebaseResource("sites/maya-shop")).toEqual({
      site: "maya-shop",
      channel: "sites/maya-shop/channels/live",
    });
    expect(parseFirebaseResource("sites/maya-shop/channels/beta").channel).toBe("sites/maya-shop/channels/beta");
    expect(() => parseFirebaseResource("maya-shop")).toThrow(BadResource);
  });

  it("lists releases and re-releases the previous version", async () => {
    const releases = [
      {
        type: "DEPLOY",
        releaseTime: "2026-10-22T03:08:00Z",
        message: "New checkout",
        version: { name: "sites/maya-shop/versions/v3" },
      },
      { type: "DEPLOY", releaseTime: "2026-10-21T03:08:00Z", version: { name: "sites/maya-shop/versions/v2" } },
      { type: "DEPLOY", releaseTime: "2026-10-20T03:08:00Z", version: { name: "sites/maya-shop/versions/v3" } },
    ];
    const { ctx, calls } = ctxWith([{ body: { releases } }, { body: { name: "r" } }]);
    const r = await firebaseHosting.undo(ctx, "sites/maya-shop", "");
    expect(calls[0]?.url).toBe(
      "https://firebasehosting.googleapis.com/v1beta1/sites/maya-shop/channels/live/releases?pageSize=20",
    );
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://firebasehosting.googleapis.com/v1beta1/sites/maya-shop/channels/live/releases?versionName=sites%2Fmaya-shop%2Fversions%2Fv2",
      body: { message: "Undo by Pagerless" },
    });
    expect(r.detail).toBe('Firebase Hosting is serving "Release of v2" again.');
  });

  it("refuses a version from another site", async () => {
    const { ctx } = ctxWith([]);
    await expect(firebaseHosting.undo(ctx, "sites/maya-shop", "sites/evil/versions/v1")).rejects.toBeInstanceOf(
      BadResource,
    );
  });

  it("restart and scale are not supported", async () => {
    const { ctx } = ctxWith([]);
    await expect(firebaseHosting.restart(ctx, "sites/a")).rejects.toBeInstanceOf(NotSupported);
    await expect(firebaseHosting.scale(ctx, "sites/a", 2)).rejects.toBeInstanceOf(NotSupported);
  });
});

const SITE = "/subscriptions/0000-1111/resourceGroups/shop-rg/providers/Microsoft.Web/sites/maya-shop";
const PLAN = "/subscriptions/0000-1111/resourceGroups/shop-rg/providers/Microsoft.Web/serverfarms/shop-plan";
const ARM = "https://management.azure.com";

describe("azure-app-service", () => {
  it("lists production plus slots, staging first", async () => {
    const { ctx, calls } = ctxWith([
      {
        body: {
          value: [
            { name: "maya-shop/canary", properties: { lastModifiedTimeUtc: "2026-10-22T03:00:00Z" } },
            { name: "maya-shop/staging", properties: { lastModifiedTimeUtc: "2026-10-21T03:00:00Z" } },
          ],
        },
      },
    ]);
    const v = await azureAppService.listVersions(ctx, SITE);
    expect(calls[0]?.url).toBe(`${ARM}${SITE}/slots?api-version=2024-04-01`);
    expect(v.map((x) => [x.id, x.live])).toEqual([
      ["production", true],
      ["staging", false],
      ["canary", false],
    ]);
  });

  it("undo swaps the slot back into production", async () => {
    const { ctx, calls } = ctxWith([{ body: { value: [{ name: "maya-shop/staging" }] } }, { status: 202 }]);
    const r = await azureAppService.undo(ctx, SITE, "");
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: `${ARM}${SITE}/slotsswap?api-version=2024-04-01`,
      body: { targetSlot: "staging", preserveVnet: true },
    });
    expect(r.detail).toBe('Azure is swapping the "staging" slot back into production.');
  });

  it("restart", async () => {
    const { ctx, calls } = ctxWith([{ status: 200 }]);
    await azureAppService.restart(ctx, SITE);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${ARM}${SITE}/restart?api-version=2024-04-01&softRestart=false`,
    });
  });

  it("scale changes the plan's instance count", async () => {
    const plan = {
      location: "westeurope",
      kind: "linux",
      sku: { name: "P1v3", tier: "PremiumV3", capacity: 2 },
      properties: { reserved: true },
    };
    const { ctx, calls } = ctxWith([{ body: { properties: { serverFarmId: PLAN } } }, { body: plan }, { body: plan }]);
    const r = await azureAppService.scale(ctx, SITE, 2);
    expect(calls[1]?.url).toBe(`${ARM}${PLAN}?api-version=2024-04-01`);
    expect(calls[2]).toMatchObject({ method: "PUT", body: { ...plan, sku: { ...plan.sku, capacity: 4 } } });
    expect(r.detail).toMatch(/^Azure now runs 4 instances/);
  });

  it("rejects a non-site resource id", async () => {
    const { ctx } = ctxWith([]);
    await expect(azureAppService.restart(ctx, "maya-shop")).rejects.toBeInstanceOf(BadResource);
  });
});

const ACA = "/subscriptions/0000-1111/resourceGroups/shop-rg/providers/Microsoft.App/containerApps/api";
const revisions = {
  value: [
    {
      name: "api--v2",
      properties: { createdTime: "2026-10-22T03:08:00Z", trafficWeight: 100, provisioningState: "Provisioned" },
    },
    {
      name: "api--bad",
      properties: { createdTime: "2026-10-22T03:09:00Z", trafficWeight: 0, provisioningState: "Failed" },
    },
    {
      name: "api--v1",
      properties: { createdTime: "2026-10-21T03:08:00Z", trafficWeight: 0, provisioningState: "Provisioned" },
    },
  ],
};

describe("azure-container-apps", () => {
  it("lists healthy revisions and undoes by traffic in multiple-revision mode", async () => {
    const { ctx, calls } = ctxWith([
      { body: revisions },
      { body: { properties: { configuration: { activeRevisionsMode: "Multiple" } } } },
      { status: 200 },
      { body: {} },
    ]);
    const r = await azureContainerApps.undo(ctx, ACA, "");
    expect(calls[0]?.url).toBe(`${ARM}${ACA}/revisions?api-version=2024-03-01`);
    expect(calls[2]).toMatchObject({
      method: "POST",
      url: `${ARM}${ACA}/revisions/api--v1/activate?api-version=2024-03-01`,
    });
    expect(calls[3]).toMatchObject({
      method: "PATCH",
      url: `${ARM}${ACA}?api-version=2024-03-01`,
      body: { properties: { configuration: { ingress: { traffic: [{ revisionName: "api--v1", weight: 100 }] } } } },
    });
    expect(r.detail).toBe('Azure Container Apps now sends all traffic to "Version api--v1".');
  });

  it("single-revision mode brings back the old template without its suffix", async () => {
    const tpl = { revisionSuffix: "v1", containers: [{ image: "acr.io/api:v1" }], scale: { maxReplicas: 5 } };
    const { ctx, calls } = ctxWith([
      { body: { properties: { configuration: { activeRevisionsMode: "Single" } } } },
      { body: { name: "api--v1", properties: { template: tpl } } },
      { body: {} },
    ]);
    await azureContainerApps.undo(ctx, ACA, "api--v1");
    expect(calls[2]).toMatchObject({
      method: "PATCH",
      body: { properties: { template: { containers: [{ image: "acr.io/api:v1" }], scale: { maxReplicas: 5 } } } },
    });
    expect(JSON.stringify(calls[2]?.body)).not.toContain("revisionSuffix");
  });

  it("restart restarts revisions taking traffic", async () => {
    const { ctx, calls } = ctxWith([{ body: revisions }, { status: 200 }]);
    const r = await azureContainerApps.restart(ctx, ACA);
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: `${ARM}${ACA}/revisions/api--v2/restart?api-version=2024-03-01`,
    });
    expect(r.detail).toBe("Azure Container Apps restarted 1 running version.");
  });

  it("scale raises maxReplicas (default 10)", async () => {
    const { ctx, calls } = ctxWith([
      { body: { properties: { template: { scale: { minReplicas: 1 } } } } },
      { body: {} },
    ]);
    const r = await azureContainerApps.scale(ctx, ACA, 3);
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      body: { properties: { template: { scale: { minReplicas: 1, maxReplicas: 30 } } } },
    });
    expect(r.detail).toBe("Azure Container Apps can now run up to 30 replicas (was 10).");
  });
});
