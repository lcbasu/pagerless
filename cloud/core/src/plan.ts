import { agentHandoff, type GuideFix, getConnector, getGuide } from "@pagerless/connectors";
import { guidedFix } from "@pagerless/flows";
import type {
  ActionKind,
  ConnectorCapabilities,
  Diagnosis,
  HostConnection,
  ProposeActionInput,
} from "@pagerless/schema";

/**
 * Turns a helper plan into proposals (pure). Host fixes get the project's connection as target when
 * its connector can do them; everything else stays advice, with guided steps and agent hand-off
 * text in the diagnosis `guide`. Policy (alone / ask / never) is applied later by proposeAction.
 */

/** Kinds Pagerless performs through the host's API. */
const HOST_CAPABILITY: Partial<Record<ActionKind, keyof Omit<ConnectorCapabilities, "events">>> = {
  undo_update: "undo",
  restart: "restart",
  add_capacity: "scale",
};

const GUIDE_FIX: Partial<Record<ActionKind, GuideFix>> = { undo_update: "undo", restart: "restart" };

/** Whether a kind can be undone afterwards. Irreversible kinds are never "alone" (evaluatePolicy). */
export const REVERSIBLE: Record<ActionKind, boolean> = {
  undo_update: true,
  restart: true,
  add_capacity: true,
  pause: true,
  open_pr: true,
  email_customers: false,
  data_change: false,
  custom: false,
};

export type PlanContext = {
  problemTitle: string;
  /** Epoch ms the problem started (for hand-off text). */
  openedAt: number;
  /** Null when no zone is known: times then name UTC ("8:30 AM UTC"). */
  timeZone: string | null;
};

export type PlanResult = {
  proposals: Array<Omit<ProposeActionInput, "problemId">>;
  guide: string | null;
};

/** "8:30 AM" in `timeZone`; "8:30 AM UTC" when the zone is unknown, so it never reads as local. */
export function clockTime(atMs: number, timeZone: string | null): string {
  const utc = () =>
    `${new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(atMs)} UTC`;
  if (!timeZone) return utc();
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(atMs);
  } catch {
    return utc();
  }
}

/** Plain-words title; a database undo says what it restores to ("…, back to 3:00 AM"). */
function titleFor(item: Diagnosis["plan"][number], conn: HostConnection, ctx: PlanContext): string {
  const to = item.params.toVersionId;
  if (conn.hostId === "neon" && item.kind === "undo_update" && typeof to === "string") {
    if (to.startsWith("at:")) {
      const at = Date.parse(to.slice(3));
      if (Number.isFinite(at))
        return `${item.title} (restore the database to ${clockTime(at, ctx.timeZone)})`.slice(0, 200);
    }
    if (to.startsWith("snap:")) return `${item.title} (restore the database from its last snapshot)`.slice(0, 200);
  }
  return item.title.slice(0, 200);
}

export function planActions(d: Diagnosis, conn: HostConnection | null, ctx: PlanContext): PlanResult {
  const proposals: PlanResult["proposals"] = [];
  const guide: string[] = [];
  const seen = new Set<ActionKind>();
  for (const item of d.plan) {
    const cap = HOST_CAPABILITY[item.kind];
    if (!cap || seen.has(item.kind)) continue;
    seen.add(item.kind);
    const connector = conn ? getConnector(conn.hostId) : undefined;
    if (conn && connector?.capabilities[cap]) {
      proposals.push({
        kind: item.kind,
        title: titleFor(item, conn, ctx),
        params: item.params,
        target: { hostId: conn.hostId, connectionId: conn.id, resource: conn.resource },
        proposedBy: "helper",
        reversible: REVERSIBLE[item.kind],
        actor: "helper",
      });
      continue;
    }
    const fix = GUIDE_FIX[item.kind];
    const handoff =
      conn && fix
        ? agentHandoff(conn.hostId, fix, {
            title: ctx.problemTitle,
            startedAt: clockTime(ctx.openedAt, ctx.timeZone),
          })
        : null;
    if (handoff) {
      guide.push(`${item.title}:`, handoff);
    } else {
      guide.push(`${item.title}: ${guidedFix(item.kind, conn?.hostId ?? null)}`);
      if (!conn) guide.push("Connect your host in Pagerless so it can do this for you next time.");
    }
    const steps = conn ? getGuide(conn.hostId) : undefined;
    if (steps && fix && !handoff) guide.push(...steps.steps[fix].map((s, i) => `${i + 1}. ${s}`));
  }
  return { proposals, guide: guide.length > 0 ? guide.join("\n").slice(0, 4000) : null };
}
