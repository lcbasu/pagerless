import type { Connector, ConnectorContext, Version } from "@pagerless/schema";
import { BadResource, type HostInfo, toEpochMs } from "../../http.js";
import { describeVersion, ok, pickUndoTarget, scaledCount } from "../a-common.js";
import { client, notFound, plural, seg } from "./common.js";

/**
 * Azure Resource Manager (learn.microsoft.com/rest/api). Entra ID access token for https://management.azure.com.
 * Writes return 200/202; we start the change and report it, the Fix workflow verifies the outcome.
 */
const ARM = "https://management.azure.com";
const WEB_API = "2024-04-01";
const APP_API = "2024-03-01";

/* ------------------------------------------------------------ App Service -------------------------------------------------------------- */

/**
 * App Service (Microsoft.Web, api-version 2024-04-01).
 * Resource: `/subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.Web/sites/<app>`.
 * Undo is a slot swap: after a swap-deploy the slot holds the previous build, so swapping back is the undo.
 *   versions  GET  {site}/slots → production (live) + each slot
 *   undo      POST {site}/slotsswap { targetSlot, preserveVnet: true }
 *   restart   POST {site}/restart
 *   scale     GET {site} → properties.serverFarmId; GET/PUT {plan} sku.capacity (the whole plan scales)
 */
const appHost: HostInfo = { hostId: "azure-app-service", hostName: "Azure App Service" };
const armCall = (host: HostInfo) => client(host, () => ARM);
const webCall = armCall(appHost);
const SITE_RE = /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.Web\/sites\/[^/]+$/i;
const SITE_EXPECTED = "/subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.Web/sites/<app>";

export function parseSite(resource: string): string {
  if (!SITE_RE.test(resource)) throw new BadResource(appHost.hostName, resource, SITE_EXPECTED);
  return resource;
}

type Slot = { name?: string; properties?: { lastModifiedTimeUtc?: string; state?: string } };
type Plan = { location?: string; sku?: { capacity?: number; [k: string]: unknown }; [k: string]: unknown };

export function parseSlots(list: Slot[]): Version[] {
  const slots = list
    .map((s) => ({ slot: (s.name ?? "").split("/").pop() ?? "", at: toEpochMs(s.properties?.lastModifiedTimeUtc) }))
    .filter((s) => s.slot)
    // "staging" is the conventional swap partner, so it is the default undo target.
    .sort((a, b) => (a.slot === "staging" ? -1 : b.slot === "staging" ? 1 : b.at - a.at));
  return [
    { id: "production", createdAt: 0, label: "What's live now", live: true },
    ...slots.map((s) => ({ id: s.slot, createdAt: s.at, label: `The version in the "${s.slot}" slot`, live: false })),
  ];
}

async function appVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const site = parseSite(resource);
  const res = await webCall<{ value?: Slot[] }>(ctx, `${site}/slots`, { query: { "api-version": WEB_API } });
  return parseSlots(res?.value ?? []);
}

export const azureAppService: Connector = {
  hostId: appHost.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions: appVersions,
  async undo(ctx, resource, toVersionId) {
    const site = parseSite(resource);
    const target = pickUndoTarget(appHost.hostName, toVersionId ? [] : await appVersions(ctx, resource), toVersionId);
    if (target.id === "production") throw new BadResource(appHost.hostName, target.id, "a deployment slot name");
    await webCall(ctx, `${site}/slotsswap`, {
      method: "POST",
      query: { "api-version": WEB_API },
      body: { targetSlot: target.id, preserveVnet: true },
      timeoutMs: 60_000,
    });
    return ok(`Azure is swapping the "${target.id}" slot back into production.`);
  },
  async restart(ctx, resource) {
    const site = parseSite(resource);
    await webCall(ctx, `${site}/restart`, { method: "POST", query: { "api-version": WEB_API, softRestart: false } });
    return ok("Azure App Service is restarting the app.");
  },
  async scale(ctx, resource, factor) {
    const site = parseSite(resource);
    const app = await webCall<{ properties?: { serverFarmId?: string } }>(ctx, site, {
      query: { "api-version": WEB_API },
    });
    const planId = app?.properties?.serverFarmId;
    if (!planId) throw notFound(appHost, "the App Service plan for this app");
    const plan = await webCall<Plan>(ctx, planId, { query: { "api-version": WEB_API } });
    if (!plan?.sku) throw notFound(appHost, "the size of the App Service plan");
    const capacity = scaledCount(plan.sku.capacity ?? 1, factor);
    await webCall(ctx, planId, {
      method: "PUT",
      query: { "api-version": WEB_API },
      body: { ...plan, sku: { ...plan.sku, capacity } },
    });
    return ok(
      `Azure now runs ${plural(capacity, "instance")} of the App Service plan (every app on the plan gets them).`,
    );
  },
};

/* ----------------------------------------------------------- Container Apps ------------------------------------------------------------ */

/**
 * Container Apps (Microsoft.App, api-version 2024-03-01).
 * Resource: `/subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.App/containerApps/<app>`.
 *   versions  GET   {app}/revisions → value[].properties.{createdTime, trafficWeight, provisioningState}
 *   undo      multiple-revision mode: POST {app}/revisions/{rev}/activate, then
 *             PATCH {app} { properties.configuration.ingress.traffic: [{ revisionName, weight: 100 }] }
 *             single-revision mode:   PATCH {app} { properties.template: <old revision's template> } (new revision)
 *   restart   POST  {app}/revisions/{rev}/restart for each revision taking traffic
 *   scale     PATCH {app} { properties.template.scale: { minReplicas, maxReplicas × factor } }
 */
const acaHost: HostInfo = { hostId: "azure-container-apps", hostName: "Azure Container Apps" };
const acaCall = armCall(acaHost);
const ACA_RE = /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.App\/containerApps\/[^/]+$/i;
const ACA_EXPECTED = "/subscriptions/<sub>/resourceGroups/<rg>/providers/Microsoft.App/containerApps/<app>";
const q = { "api-version": APP_API };

export function parseContainerApp(resource: string): string {
  if (!ACA_RE.test(resource)) throw new BadResource(acaHost.hostName, resource, ACA_EXPECTED);
  return resource;
}

type Template = {
  revisionSuffix?: string;
  scale?: { minReplicas?: number; maxReplicas?: number };
  [k: string]: unknown;
};
type RevisionRes = {
  name?: string;
  properties?: {
    createdTime?: string;
    active?: boolean;
    trafficWeight?: number;
    provisioningState?: string;
    template?: Template;
  };
};
type ContainerApp = {
  properties?: {
    latestReadyRevisionName?: string;
    configuration?: { activeRevisionsMode?: string };
    template?: Template;
  };
};

export function parseRevisions(list: RevisionRes[]): Version[] {
  return list
    .filter((r) => r.name && r.properties?.provisioningState !== "Failed")
    .map((r) => ({
      id: r.name ?? "",
      createdAt: toEpochMs(r.properties?.createdTime),
      label: `Version ${r.name}`,
      live: (r.properties?.trafficWeight ?? 0) > 0,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function acaVersions(ctx: ConnectorContext, resource: string): Promise<Version[]> {
  const app = parseContainerApp(resource);
  const res = await acaCall<{ value?: RevisionRes[] }>(ctx, `${app}/revisions`, { query: q });
  return parseRevisions(res?.value ?? []);
}

async function getApp(ctx: ConnectorContext, app: string): Promise<ContainerApp> {
  const res = await acaCall<ContainerApp>(ctx, app, { query: q });
  if (!res?.properties) throw notFound(acaHost, "that container app");
  return res;
}

export const azureContainerApps: Connector = {
  hostId: acaHost.hostId,
  capabilities: { undo: true, restart: true, scale: true, events: true },
  listVersions: acaVersions,
  async undo(ctx, resource, toVersionId) {
    const app = parseContainerApp(resource);
    const target = pickUndoTarget(acaHost.hostName, toVersionId ? [] : await acaVersions(ctx, resource), toVersionId);
    const current = await getApp(ctx, app);
    const mode = (current.properties?.configuration?.activeRevisionsMode ?? "Single").toLowerCase();
    if (mode === "multiple") {
      await acaCall(ctx, `${app}/revisions/${seg(target.id)}/activate`, { method: "POST", query: q });
      await acaCall(ctx, app, {
        method: "PATCH",
        query: q,
        body: { properties: { configuration: { ingress: { traffic: [{ revisionName: target.id, weight: 100 }] } } } },
      });
      return ok(`Azure Container Apps now sends all traffic to ${describeVersion(target)}.`);
    }
    // Single-revision mode can't route to an old revision, so bring its settings back as a new revision.
    const rev = await acaCall<RevisionRes>(ctx, `${app}/revisions/${seg(target.id)}`, { query: q });
    const template = rev?.properties?.template;
    if (!template) throw notFound(acaHost, `the settings of ${describeVersion(target)}`);
    const { revisionSuffix: _old, ...fresh } = template;
    await acaCall(ctx, app, { method: "PATCH", query: q, body: { properties: { template: fresh } } });
    return ok(`Azure Container Apps is bringing back the settings of ${describeVersion(target)} as a new version.`);
  },
  async restart(ctx, resource) {
    const app = parseContainerApp(resource);
    const live = (await acaVersions(ctx, resource)).filter((v) => v.live).map((v) => v.id);
    const targets = live.length ? live : [(await getApp(ctx, app)).properties?.latestReadyRevisionName ?? ""];
    const names = targets.filter(Boolean);
    if (!names.length) throw notFound(acaHost, "a running version to restart");
    for (const name of names) {
      await acaCall(ctx, `${app}/revisions/${seg(name)}/restart`, { method: "POST", query: q });
    }
    return ok(`Azure Container Apps restarted ${plural(names.length, "running version")}.`);
  },
  async scale(ctx, resource, factor) {
    const app = parseContainerApp(resource);
    const scale = (await getApp(ctx, app)).properties?.template?.scale ?? {};
    // Container Apps defaults to a ceiling of 10 replicas when none is set.
    const curMax = scale.maxReplicas ?? 10;
    const maxReplicas = scaledCount(curMax, factor);
    const minReplicas = Math.min(scale.minReplicas ?? 0, maxReplicas);
    await acaCall(ctx, app, {
      method: "PATCH",
      query: q,
      body: { properties: { template: { scale: { ...scale, minReplicas, maxReplicas } } } },
    });
    return ok(`Azure Container Apps can now run up to ${maxReplicas} replicas (was ${curMax}).`);
  },
};
