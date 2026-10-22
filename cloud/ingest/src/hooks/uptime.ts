import { z } from "zod";
import {
  alertEvents,
  first,
  type HookInput,
  type HookResult,
  invalid,
  parseWhen,
  type Secrets,
  Text,
  type Verdict,
  verifyChosen,
} from "./common.js";

/**
 * Uptime monitors: Better Stack, UptimeRobot, Pingdom, Checkly. Each is keyed by the tool's own
 * incident or monitor id; "down" fires, "up" closes. Status words are matched loosely because
 * these tools let users edit the payload.
 */

// ───────────── Better Stack (Uptime incident webhook) ─────────────

const BetterStack = z.object({
  data: z.object({
    id: Text,
    type: z.string().max(40).optional(),
    attributes: z
      .object({
        name: z.string().max(500).optional(),
        url: z.string().max(4000).nullable().optional(),
        cause: z.string().max(4000).nullable().optional(),
        status: z.string().max(40).optional(),
        started_at: z.string().max(40).nullable().optional(),
        resolved_at: z.string().max(40).nullable().optional(),
        team_name: z.string().max(200).nullable().optional(),
      })
      .passthrough(),
  }),
});

export async function mapBetterStack(input: HookInput): Promise<HookResult> {
  const p = BetterStack.safeParse(input.body);
  if (!p.success) return invalid("Not a Better Stack incident.", p.error);
  const { id, attributes: a } = p.data.data;
  const status = (a.status ?? (a.resolved_at ? "resolved" : "started")).toLowerCase();
  if (status === "acknowledged") return { kind: "ignored", reason: "Acknowledged in Better Stack; nothing changes." };
  if (status !== "started" && status !== "resolved")
    return { kind: "ignored", reason: `Better Stack status ${status} needs nothing.` };
  const firing = status === "started";
  return alertEvents(
    [
      {
        source: "betterstack",
        label: "Better Stack",
        alertId: id,
        firing,
        name: first(a.name, a.url ?? undefined) ?? "monitor",
        message: [a.cause, a.url].filter(Boolean).join(" — "),
        service: a.name,
        at: firing ? parseWhen(a.started_at) : parseWhen(a.resolved_at),
        link: a.url ?? undefined,
        deliveryKey: status,
      },
    ],
    input.rules,
    input.now,
  );
}

// ───────────── UptimeRobot ─────────────

/** UptimeRobot's webhook variables (*monitorID* …) as JSON, a form post, or query parameters. */
const UptimeRobot = z.object({
  monitorID: Text,
  monitorURL: Text.optional(),
  monitorFriendlyName: Text.optional(),
  alertType: Text.optional(),
  alertTypeFriendlyName: Text.optional(),
  alertDetails: Text.optional(),
  alertDateTime: Text.optional(),
  alertDuration: Text.optional(),
});

export async function mapUptimeRobot(input: HookInput): Promise<HookResult> {
  const fromQuery: Record<string, string> = {};
  for (const [k, v] of input.url.searchParams) if (k !== "key") fromQuery[k] = v;
  const body = input.body && typeof input.body === "object" ? input.body : fromQuery;
  const p = UptimeRobot.safeParse(body);
  if (!p.success) return invalid("Not an UptimeRobot alert. Send *monitorID* and *alertType*.", p.error);
  const u = p.data;
  const type = (u.alertType ?? "").trim();
  const word = (u.alertTypeFriendlyName ?? "").toLowerCase();
  const ssl = type === "3" || word.includes("ssl");
  const down = type === "1" || word === "down";
  const up = type === "2" || word === "up";
  if (!ssl && !down && !up) return { kind: "ignored", reason: `UptimeRobot alert type ${type || word} needs nothing.` };
  const name = first(u.monitorFriendlyName, u.monitorURL) ?? `monitor ${u.monitorID}`;
  return alertEvents(
    [
      {
        source: "uptimerobot",
        label: "UptimeRobot",
        alertId: ssl ? `ssl:${u.monitorID}` : u.monitorID,
        firing: !up,
        name: ssl ? `${name} certificate expires soon` : `${name} is down`,
        message: [u.alertDetails, u.monitorURL].filter(Boolean).join(" — "),
        service: u.monitorFriendlyName,
        at: parseWhen(u.alertDateTime),
        link: u.monitorURL,
        deliveryKey: `${type}\n${u.alertDateTime ?? input.now}`,
      },
    ],
    input.rules,
    input.now,
  );
}

// ───────────── Pingdom ─────────────

const Pingdom = z.object({
  check_id: Text,
  check_name: Text.optional(),
  check_type: Text.optional(),
  current_state: z.string().max(40),
  previous_state: z.string().max(40).optional(),
  importance_level: z.string().max(20).optional(),
  description: z.string().max(4000).optional(),
  long_description: z.string().max(10_000).optional(),
  state_changed_timestamp: Text.optional(),
  check_params: z
    .object({ full_url: z.string().max(4000).optional(), hostname: z.string().max(500).optional() })
    .passthrough()
    .optional(),
});

export async function mapPingdom(input: HookInput): Promise<HookResult> {
  const p = Pingdom.safeParse(input.body);
  if (!p.success) return invalid("Not a Pingdom alert.", p.error);
  const c = p.data;
  const state = c.current_state.toUpperCase();
  const firing = state === "DOWN" || state === "FAILING";
  if (!firing && state !== "UP" && state !== "SUCCESSFUL")
    return { kind: "ignored", reason: `Pingdom state ${state} needs nothing.` };
  return alertEvents(
    [
      {
        source: "pingdom",
        label: "Pingdom",
        alertId: c.check_id,
        firing,
        name: first(c.check_name, c.check_params?.hostname) ?? `check ${c.check_id}`,
        message: first(c.long_description, c.description),
        severity: c.importance_level,
        service: first(c.check_name, c.check_params?.hostname),
        at: parseWhen(c.state_changed_timestamp),
        link: c.check_params?.full_url,
        tags: { check_type: c.check_type },
        deliveryKey: `${state}\n${c.state_changed_timestamp ?? input.now}`,
      },
    ],
    input.rules,
    input.now,
  );
}

// ───────────── Checkly ─────────────

/** Checkly's default webhook template (snake_case), or the {{VARIABLES}} under their own names. */
const Checkly = z
  .object({
    alert_type: Text.optional(),
    ALERT_TYPE: Text.optional(),
    check_id: Text.optional(),
    CHECK_ID: Text.optional(),
    check_name: Text.optional(),
    CHECK_NAME: Text.optional(),
    event: Text.optional(),
    ALERT_TITLE: Text.optional(),
    check_error_message: Text.optional(),
    CHECK_ERROR_MESSAGE: Text.optional(),
    result_link: Text.optional(),
    RESULT_LINK: Text.optional(),
    started_at: Text.optional(),
    STARTED_AT: Text.optional(),
    check_result_id: Text.optional(),
    CHECK_RESULT_ID: Text.optional(),
    run_location: Text.optional(),
  })
  .transform((c) => ({
    type: (c.alert_type ?? c.ALERT_TYPE ?? "").toUpperCase(),
    id: c.check_id ?? c.CHECK_ID,
    name: first(c.check_name, c.CHECK_NAME, c.event, c.ALERT_TITLE),
    error: first(c.check_error_message, c.CHECK_ERROR_MESSAGE),
    link: first(c.result_link, c.RESULT_LINK),
    at: first(c.started_at, c.STARTED_AT),
    result: first(c.check_result_id, c.CHECK_RESULT_ID),
    location: c.run_location,
  }))
  .refine((c) => c.id !== undefined && c.type !== "", { message: "needs check_id and alert_type" });

export async function mapCheckly(input: HookInput): Promise<HookResult> {
  const p = Checkly.safeParse(input.body);
  if (!p.success) return invalid("Not a Checkly alert. Use Checkly's default webhook template.", p.error);
  const c = p.data;
  const id = c.id ?? "";
  const kinds: Record<string, { firing: boolean; ssl?: boolean; severity?: string }> = {
    ALERT_FAILURE: { firing: true },
    ALERT_DEGRADED: { firing: true, severity: "warning" },
    ALERT_RECOVERY: { firing: false },
    ALERT_DEGRADED_RECOVERY: { firing: false },
    ALERT_SSL: { firing: true, ssl: true, severity: "warning" },
  };
  const k = kinds[c.type];
  if (!k) return { kind: "ignored", reason: `Checkly ${c.type} needs nothing.` };
  const name = c.name ?? `check ${id}`;
  return alertEvents(
    [
      {
        source: "checkly",
        label: "Checkly",
        alertId: k.ssl ? `ssl:${id}` : id,
        firing: k.firing,
        name: k.ssl ? `${name} certificate expires soon` : name,
        message: c.error,
        severity: k.severity,
        service: c.name,
        at: parseWhen(c.at),
        link: c.link,
        tags: { location: c.location },
        deliveryKey: `${c.type}\n${c.result ?? c.at ?? input.now}`,
      },
    ],
    input.rules,
    input.now,
  );
}

/** Checkly's webhook secret: x-checkly-signature = hex HMAC-SHA256 of the body. */
export function verifyCheckly(headers: Headers, raw: string, secrets: Secrets): Promise<Verdict> {
  return verifyChosen(headers.get("x-checkly-signature"), raw, secrets);
}
