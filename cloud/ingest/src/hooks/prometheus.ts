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
  type Secrets,
  sha256Hex,
  Text,
  type Verdict,
  verifyChosen,
} from "./common.js";

/**
 * Prometheus Alertmanager webhook (version 4) and Grafana alerting, which sends the same shape plus
 * a few fields. One event per alert in the group; the alert's own fingerprint is the problem key.
 * Grafana's legacy (pre-unified) alert shape is read too.
 */

const AmAlert = z.object({
  status: z.string().max(20),
  labels: Labels.default({}),
  annotations: Labels.default({}),
  startsAt: z.string().max(40).optional(),
  endsAt: z.string().max(40).optional(),
  generatorURL: z.string().max(4000).optional(),
  fingerprint: z.string().max(200).optional(),
  // Grafana only.
  valueString: z.string().max(4000).optional(),
  dashboardURL: z.string().max(4000).optional(),
  panelURL: z.string().max(4000).optional(),
});
type AmAlert = z.infer<typeof AmAlert>;

export const AmPayload = z.object({
  receiver: z.string().max(500).optional(),
  status: z.string().max(20).optional(),
  alerts: z.array(AmAlert).max(500),
  externalURL: z.string().max(4000).optional(),
});

const GrafanaLegacy = z.object({
  ruleId: Text.optional(),
  ruleName: z.string().max(500),
  ruleUrl: z.string().max(4000).optional(),
  state: z.string().max(20),
  title: z.string().max(500).optional(),
  message: z.string().max(10_000).optional(),
  tags: Labels.optional(),
});

/** The alert's fingerprint; without one, a stable hash of its labels. */
async function idOf(a: AmAlert): Promise<string> {
  if (a.fingerprint) return a.fingerprint;
  const sorted = Object.keys(a.labels)
    .sort()
    .map((k) => `${k}=${a.labels[k]}`)
    .join("\n");
  return (await sha256Hex(sorted)).slice(0, 32);
}

async function factsOf(a: AmAlert, source: "alertmanager" | "grafana", label: string): Promise<AlertFacts | null> {
  const firing = a.status.toLowerCase() === "firing";
  if (!firing && a.status.toLowerCase() !== "resolved") return null;
  const l = a.labels;
  const n = a.annotations;
  const id = await idOf(a);
  return {
    source,
    label,
    alertId: id,
    firing,
    name: first(l.alertname, n.summary, n.title) ?? "alert",
    message: [first(n.summary, n.title), first(n.description, n.message), a.valueString].filter(Boolean).join(" — "),
    severity: first(l.severity, l.priority, l.level),
    service: first(l.service, l.service_name, l.app, l.job, l.namespace),
    env: first(l.env, l.environment, l.deployment_environment),
    at: firing ? parseWhen(a.startsAt) : (parseWhen(a.endsAt) ?? null),
    link: first(a.panelURL, a.dashboardURL, a.generatorURL),
    tags: {
      alertname: l.alertname,
      instance: l.instance,
      job: l.job,
      cluster: l.cluster,
      namespace: l.namespace,
      grafana_folder: l.grafana_folder,
    },
    deliveryKey: a.startsAt ?? "",
  };
}

export async function mapAlertmanager(input: HookInput): Promise<HookResult> {
  return mapGroup(input, "alertmanager", "Prometheus");
}

async function mapGroup(input: HookInput, source: "alertmanager" | "grafana", label: string): Promise<HookResult> {
  const parsed = AmPayload.safeParse(input.body);
  if (!parsed.success)
    return invalid(`Not an ${label === "Prometheus" ? "Alertmanager" : label} alert message.`, parsed.error);
  const facts: AlertFacts[] = [];
  for (const a of parsed.data.alerts) {
    const f = await factsOf(a, source, label);
    if (f) facts.push(f);
  }
  return alertEvents(facts, input.rules, input.now);
}

export async function mapGrafana(input: HookInput): Promise<HookResult> {
  const unified = AmPayload.safeParse(input.body);
  if (unified.success) return mapGroup(input, "grafana", "Grafana");
  const legacy = GrafanaLegacy.safeParse(input.body);
  if (!legacy.success) return invalid("Not a Grafana alert message.", unified.error);
  const g = legacy.data;
  const state = g.state.toLowerCase();
  if (state !== "alerting" && state !== "ok")
    return { kind: "ignored", reason: `Grafana state "${state}" needs nothing.` };
  return alertEvents(
    [
      {
        source: "grafana",
        label: "Grafana",
        alertId: g.ruleId ?? g.ruleUrl ?? g.ruleName,
        firing: state === "alerting",
        name: g.ruleName,
        message: g.message,
        severity: g.tags?.severity,
        service: g.tags?.service,
        env: g.tags?.env,
        link: g.ruleUrl,
        deliveryKey: `${state}\n${g.title ?? ""}\n${input.now}`,
      },
    ],
    input.rules,
    input.now,
  );
}

/**
 * Grafana's optional HMAC: X-Grafana-Alerting-Signature = hex HMAC-SHA256 of the body, or of
 * "<timestamp>:<body>" when a timestamp header is set.
 */
export function verifyGrafana(headers: Headers, raw: string, secrets: Secrets): Promise<Verdict> {
  const ts = headers.get("x-grafana-alerting-signature-timestamp") ?? headers.get("x-grafana-alerting-timestamp");
  return verifyChosen(headers.get("x-grafana-alerting-signature"), ts ? `${ts}:${raw}` : raw, secrets);
}
