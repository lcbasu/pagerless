import {
  Activity,
  CliReport,
  mergeServices,
  ServiceActivityView,
  ServicesView,
  type ServiceView,
} from "@pagerless/schema";
import { Hono } from "hono";
import { type AppEnv, type Ctx, requireAccount, upstream } from "../context.js";
import type { DirectoryApi } from "../env.js";
import { ApiError, notFound } from "../errors.js";

/**
 * The Services page: every service of one app, from what core has seen, what `npx pagerless connect`
 * found, and the app's scheduled jobs; and each service's recent signals.
 */
export const services = new Hono<AppEnv>();

/** The app's last connect report, only when it is about this app and still reads as a report. */
export async function connectReportFor(
  directory: Pick<DirectoryApi, "cliReportFor">,
  accountId: string,
  projectId: string,
): Promise<{ report: CliReport; at: number } | null> {
  const row = await directory.cliReportFor(accountId, projectId);
  if (!row) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(row.report);
  } catch {
    return null;
  }
  const parsed = CliReport.safeParse(raw);
  if (!parsed.success || parsed.data.projectId !== projectId) return null;
  return { report: parsed.data, at: row.at };
}

/** `?limit=`: the default when missing or not a number, else clamped to 1..Activity.readMax. */
export function activityLimit(raw: string | undefined): number {
  const n = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(n)) return Activity.readDefault;
  return Math.min(Activity.readMax, Math.max(1, Math.floor(n)));
}

/** Case-insensitive: by its plain name first, else by any name its signals arrive under. */
export function findService(list: ServiceView[], name: string): ServiceView | null {
  const n = name.toLowerCase();
  return (
    list.find((v) => v.name.toLowerCase() === n) ?? list.find((v) => v.keys.some((k) => k.toLowerCase() === n)) ?? null
  );
}

async function catalog(c: Ctx): Promise<{ accountId: string; projectId: string; view: ServicesView }> {
  const a = await requireAccount(c);
  const { directory } = c.var.deps;
  const p = await directory.getProject(a.accountId, c.req.param("id") ?? "");
  if (!p) throw notFound("We couldn't find this app.");
  const acc = c.var.deps.account(a.accountId);
  const [facts, jobs, connect] = await Promise.all([
    upstream(c, "load this app's services", () => acc.serviceFacts(p.id)),
    upstream(c, "load scheduled jobs", () => acc.listCheckIns(p.id)),
    connectReportFor(directory, a.accountId, p.id),
  ]);
  const parsed = ServicesView.safeParse({
    services: mergeServices({ facts, units: connect?.report.units ?? [], jobs }),
    connectedAt: connect?.at ?? null,
  });
  if (!parsed.success) throw new ApiError("internal", "We couldn't list this app's services right now.");
  return { accountId: a.accountId, projectId: p.id, view: parsed.data };
}

services.get("/:id/services", async (c) => {
  const { view } = await catalog(c);
  return c.json(view);
});

services.get("/:id/services/:name/activity", async (c) => {
  const { accountId, projectId, view } = await catalog(c);
  const service = findService(view.services, c.req.param("name"));
  if (!service) throw notFound("We couldn't find this service in this app.");
  const names = [...new Set([...service.keys, service.name])];
  const limit = activityLimit(c.req.query("limit"));
  const signals = await upstream(c, "load this service's activity", () =>
    c.var.deps.account(accountId).serviceActivity(projectId, names, limit),
  );
  const parsed = ServiceActivityView.safeParse({ service, signals: signals.slice(0, limit) });
  if (!parsed.success) throw new ApiError("internal", "We couldn't show this service's activity right now.");
  return c.json(parsed.data);
});
