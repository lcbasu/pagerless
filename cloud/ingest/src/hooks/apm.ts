import { z } from "zod";
import {
  type AlertFacts,
  alertEvents,
  first,
  type HookInput,
  type HookResult,
  invalid,
  Labels,
  parseWhen,
  Text,
} from "./common.js";

/** Datadog monitors, New Relic and Azure Monitor: one alert per message. */

// ───────────── Datadog ─────────────

/**
 * Datadog webhooks send whatever payload the user wrote. The setup page gives this one:
 * {"id":"$ID","alert_id":"$ALERT_ID","scope":"$ALERT_SCOPE","transition":"$ALERT_TRANSITION",
 *  "priority":"$ALERT_PRIORITY","title":"$EVENT_TITLE","body":"$EVENT_MSG","date":"$DATE",
 *  "link":"$LINK","tags":"$TAGS","host":"$HOSTNAME"}
 * Datadog's default payload (title, body, event_type, id, date) works too: the transition is read
 * from the "[Triggered]" / "[Recovered]" prefix of the title.
 */
const Datadog = z
  .object({
    id: Text.optional(),
    alert_id: Text.optional(),
    aggreg_key: Text.optional(),
    alert_cycle_key: Text.optional(),
    scope: Text.optional(),
    transition: Text.optional(),
    alert_transition: Text.optional(),
    priority: Text.optional(),
    title: Text.optional(),
    body: Text.optional(),
    date: Text.optional(),
    last_updated: Text.optional(),
    link: Text.optional(),
    tags: Text.optional(),
    host: Text.optional(),
  })
  .refine((d) => d.title !== undefined || d.alert_id !== undefined, { message: "needs title or alert_id" });

const DD_PREFIX =
  /^\s*(?:\[P[0-5]\]\s*)?\[(Triggered|Re-Triggered|Recovered|Warn|Re-Warn|No Data|Re-No Data|Renotify)(?: on [^\]]*)?\]\s*/i;

function ddTags(tags: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of (tags ?? "").split(",")) {
    const i = t.indexOf(":");
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

export async function mapDatadog(input: HookInput): Promise<HookResult> {
  const parsed = Datadog.safeParse(input.body);
  if (!parsed.success)
    return invalid("Not a Datadog monitor message. Use the payload from the setup page.", parsed.error);
  const d = parsed.data;
  const prefix = DD_PREFIX.exec(d.title ?? "");
  const transition = (first(d.transition, d.alert_transition) ?? prefix?.[1] ?? "Triggered").toLowerCase();
  if (transition.startsWith("$"))
    return invalid("The Datadog payload still has $VARIABLES in it. Send it from a monitor.");
  const firing = transition !== "recovered";
  const name = (d.title ?? "").replace(DD_PREFIX, "").trim() || `monitor ${d.alert_id ?? ""}`.trim();
  const tags = ddTags(d.tags);
  const alertId = d.alert_id ? `${d.alert_id}${d.scope ? `/${d.scope}` : ""}` : (d.aggreg_key ?? name);
  const warn = transition.includes("warn") || transition.includes("no data");
  return alertEvents(
    [
      {
        source: "datadog",
        label: "Datadog",
        alertId,
        firing,
        name,
        message: d.body,
        severity: first(d.priority?.startsWith("$") ? undefined : d.priority, warn ? "warning" : undefined),
        service: tags.service,
        env: tags.env,
        at: parseWhen(d.date) ?? parseWhen(d.last_updated),
        link: d.link,
        tags: { monitor: d.alert_id, host: d.host, scope: d.scope },
        deliveryKey: d.id ?? `${transition}\n${d.date ?? d.last_updated ?? input.now}`,
      },
    ],
    input.rules,
    input.now,
  );
}

// ───────────── New Relic ─────────────

const StrOrList = z
  .union([z.string(), z.array(z.unknown())])
  .transform((v) => (typeof v === "string" ? v : v.filter((x): x is string => typeof x === "string").join(", ")));

/** Workflows destination (default template) and the older alert-channel webhook. */
const NewRelicWorkflow = z.object({
  issueId: Text.optional(),
  id: Text.optional(),
  issueUrl: z.string().max(4000).optional(),
  issuePageUrl: z.string().max(4000).optional(),
  title: StrOrList.optional(),
  priority: Text.optional(),
  state: Text,
  impactedEntities: StrOrList.optional(),
  alertConditionNames: StrOrList.optional(),
  alertPolicyNames: StrOrList.optional(),
  createdAt: Text.optional(),
  updatedAt: Text.optional(),
  closedAt: Text.optional(),
});
const NewRelicLegacy = z.object({
  incident_id: Text,
  current_state: Text,
  severity: Text.optional(),
  condition_name: Text.optional(),
  policy_name: Text.optional(),
  details: Text.optional(),
  incident_url: z.string().max(4000).optional(),
  timestamp: Text.optional(),
  targets: z
    .array(z.object({ name: Text.optional() }).passthrough())
    .max(50)
    .optional(),
});

export async function mapNewRelic(input: HookInput): Promise<HookResult> {
  const wf = NewRelicWorkflow.safeParse(input.body);
  if (wf.success && (wf.data.issueId ?? wf.data.id) !== undefined) {
    const w = wf.data;
    const state = w.state.toUpperCase();
    if (state !== "ACTIVATED" && state !== "CREATED" && state !== "CLOSED") {
      return { kind: "ignored", reason: `New Relic issue state ${state} needs nothing.` };
    }
    const firing = state !== "CLOSED";
    return alertEvents(
      [
        {
          source: "newrelic",
          label: "New Relic",
          alertId: String(w.issueId ?? w.id),
          firing,
          name: first(w.title, w.alertConditionNames) ?? "issue",
          message: [w.title, w.impactedEntities ? `Affects ${w.impactedEntities}` : undefined]
            .filter(Boolean)
            .join(". "),
          severity: w.priority,
          service: first(w.impactedEntities?.split(",")[0]?.trim()),
          at: firing
            ? (parseWhen(w.createdAt) ?? parseWhen(w.updatedAt))
            : (parseWhen(w.closedAt) ?? parseWhen(w.updatedAt)),
          link: first(w.issuePageUrl, w.issueUrl),
          tags: { policy: w.alertPolicyNames, condition: w.alertConditionNames },
          deliveryKey: `${state}\n${w.updatedAt ?? ""}`,
        },
      ],
      input.rules,
      input.now,
    );
  }
  const legacy = NewRelicLegacy.safeParse(input.body);
  if (!legacy.success)
    return invalid("Not a New Relic message. Use the Workflows webhook default template.", wf.error ?? legacy.error);
  const l = legacy.data;
  const state = l.current_state.toLowerCase();
  if (state !== "open" && state !== "closed")
    return { kind: "ignored", reason: `New Relic state ${state} needs nothing.` };
  return alertEvents(
    [
      {
        source: "newrelic",
        label: "New Relic",
        alertId: l.incident_id,
        firing: state === "open",
        name: first(l.condition_name, l.policy_name) ?? "incident",
        message: l.details,
        severity: l.severity,
        service: first(l.targets?.[0]?.name),
        at: parseWhen(l.timestamp),
        link: l.incident_url,
        tags: { policy: l.policy_name },
        deliveryKey: `${state}\n${l.timestamp ?? ""}`,
      },
    ],
    input.rules,
    input.now,
  );
}

// ───────────── Azure Monitor (common alert schema) ─────────────

const AzureCommon = z.object({
  schemaId: z.literal("azureMonitorCommonAlertSchema"),
  data: z.object({
    essentials: z.object({
      alertId: z.string().min(1).max(1000),
      alertRule: z.string().max(500).optional(),
      severity: z.string().max(20).optional(),
      signalType: z.string().max(50).optional(),
      monitorCondition: z.string().max(20),
      monitoringService: z.string().max(100).optional(),
      alertTargetIDs: z.array(z.string().max(2000)).max(50).optional(),
      configurationItems: z.array(z.string().max(500)).max(50).optional(),
      firedDateTime: z.string().max(40).optional(),
      resolvedDateTime: z.string().max(40).optional(),
      description: z.string().max(10_000).nullable().optional(),
    }),
    customProperties: Labels.nullable().optional(),
  }),
});

const AZURE_SEV: Record<string, string> = {
  sev0: "critical",
  sev1: "error",
  sev2: "warning",
  sev3: "info",
  sev4: "verbose",
};

export async function mapAzure(input: HookInput): Promise<HookResult> {
  const parsed = AzureCommon.safeParse(input.body);
  if (!parsed.success) {
    return invalid("Not an Azure Monitor alert. Turn on the common alert schema in the action group.", parsed.error);
  }
  const e = parsed.data.data.essentials;
  const cond = e.monitorCondition.toLowerCase();
  if (cond !== "fired" && cond !== "resolved")
    return { kind: "ignored", reason: `Azure condition ${cond} needs nothing.` };
  const firing = cond === "fired";
  const target = e.alertTargetIDs?.[0]?.split("/").pop();
  const props = parsed.data.data.customProperties ?? {};
  return alertEvents(
    [
      {
        source: "azure",
        label: "Azure",
        alertId: e.alertId,
        firing,
        name: e.alertRule ?? "alert",
        message: e.description ?? undefined,
        severity: AZURE_SEV[(e.severity ?? "").toLowerCase()],
        service: first(props.service, e.configurationItems?.[0], target),
        env: first(props.env, props.environment),
        at: firing ? parseWhen(e.firedDateTime) : parseWhen(e.resolvedDateTime),
        tags: { monitor_service: e.monitoringService, signal: e.signalType, azure_severity: e.severity },
        deliveryKey: `${cond}\n${firing ? e.firedDateTime : e.resolvedDateTime}`,
      } satisfies AlertFacts,
    ],
    input.rules,
    input.now,
  );
}
