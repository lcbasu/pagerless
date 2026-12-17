import { z } from "zod";
import {
  type AlertFacts,
  alertEvents,
  first,
  type HookInput,
  type HookResult,
  hexHmacMatches,
  invalid,
  parseWhen,
  type Secrets,
  Text,
  type Verdict,
} from "./common.js";

/**
 * Sentry internal-integration webhooks (Sentry-Hook-Resource: event_alert, metric_alert, issue) and
 * the older Webhooks plugin. An issue alert is keyed by its issue, so the issue being resolved in
 * Sentry closes it; a metric alert is keyed by its alert rule, closed by its "resolved".
 */

const SentryEvent = z.object({
  event_id: Text.optional(),
  issue_id: Text.optional(),
  title: z.string().max(1000).optional(),
  message: z.string().max(10_000).optional(),
  culprit: z.string().max(1000).optional(),
  level: z.string().max(20).optional(),
  environment: z.string().max(100).optional(),
  web_url: z.string().max(4000).optional(),
  issue_url: z.string().max(4000).optional(),
  datetime: z.string().max(40).optional(),
});

const EventAlert = z.object({
  action: z.string().max(40).optional(),
  data: z.object({ event: SentryEvent, triggered_rule: z.string().max(500).optional() }),
});

const MetricAlert = z.object({
  action: z.string().max(40),
  data: z.object({
    metric_alert: z.object({
      id: Text.optional(),
      title: z.string().max(500).optional(),
      date_started: z.string().max(40).optional(),
      date_closed: z.string().max(40).nullable().optional(),
      alert_rule: z
        .object({ id: Text.optional(), name: z.string().max(500).optional() })
        .passthrough()
        .optional(),
      projects: z.array(z.string().max(200)).max(20).optional(),
    }),
    description_title: z.string().max(1000).optional(),
    description_text: z.string().max(10_000).optional(),
    web_url: z.string().max(4000).optional(),
  }),
});

const IssueHook = z.object({
  action: z.string().max(40),
  data: z.object({
    issue: z.object({
      id: Text,
      title: z.string().max(1000).optional(),
      project: z
        .object({ slug: z.string().max(200).optional() })
        .passthrough()
        .optional(),
    }),
  }),
});

const LegacyPlugin = z.object({
  id: Text,
  project: z.string().max(200).optional(),
  project_name: z.string().max(200).optional(),
  message: z.string().max(10_000).optional(),
  culprit: z.string().max(1000).optional(),
  level: z.string().max(20).optional(),
  url: z.string().max(4000).optional(),
  event: SentryEvent.passthrough().optional(),
});

/** fatal wakes; error and warning tell; info and debug log. */
const LEVELS: Record<string, string> = {
  fatal: "critical",
  error: "error",
  warning: "warning",
  info: "info",
  debug: "debug",
};

function issueAlert(
  issueId: string,
  e: z.infer<typeof SentryEvent> | undefined,
  extra: { rule?: string; project?: string; link?: string; message?: string; level?: string; delivery: string },
): AlertFacts {
  return {
    source: "sentry",
    label: "Sentry",
    alertId: `issue:${issueId}`,
    firing: true,
    name: first(e?.title, extra.message) ?? "new issue",
    message: [e?.title, first(e?.message, extra.message), e?.culprit ? `in ${e.culprit}` : undefined]
      .filter(Boolean)
      .join(" "),
    severity: LEVELS[(first(e?.level, extra.level) ?? "").toLowerCase()],
    service: extra.project,
    env: e?.environment,
    at: parseWhen(e?.datetime),
    link: first(e?.web_url, e?.issue_url, extra.link),
    tags: { rule: extra.rule },
    deliveryKey: extra.delivery,
  };
}

export async function mapSentry(input: HookInput): Promise<HookResult> {
  const resource = (input.headers.get("sentry-hook-resource") ?? "").toLowerCase();
  const delivery = input.headers.get("request-id") ?? input.headers.get("sentry-hook-timestamp") ?? String(input.now);

  if (resource === "installation" || resource === "comment" || resource === "error") {
    return { kind: "ignored", reason: `Sentry ${resource} messages need nothing.` };
  }
  if (resource === "event_alert") {
    const p = EventAlert.safeParse(input.body);
    if (!p.success) return invalid("Not a Sentry issue alert.", p.error);
    const e = p.data.data.event;
    const issueId = e.issue_id ?? e.event_id;
    if (!issueId) return invalid("This Sentry alert has no issue id.");
    return alertEvents(
      [issueAlert(issueId, e, { rule: p.data.data.triggered_rule, delivery: e.event_id ?? delivery })],
      input.rules,
      input.now,
    );
  }
  if (resource === "metric_alert") {
    const p = MetricAlert.safeParse(input.body);
    if (!p.success) return invalid("Not a Sentry metric alert.", p.error);
    const { metric_alert: m, description_title, description_text, web_url } = p.data.data;
    const action = p.data.action.toLowerCase();
    if (action !== "critical" && action !== "warning" && action !== "resolved") {
      return { kind: "ignored", reason: `Sentry metric alert "${action}" needs nothing.` };
    }
    const ruleId = m.alert_rule?.id ?? m.id;
    if (!ruleId) return invalid("This Sentry metric alert has no id.");
    const firing = action !== "resolved";
    return alertEvents(
      [
        {
          source: "sentry",
          label: "Sentry",
          alertId: `metric:${ruleId}`,
          firing,
          name: first(m.alert_rule?.name, m.title, description_title) ?? "metric alert",
          message: first(description_text, description_title),
          severity: action,
          service: m.projects?.[0],
          at: firing ? parseWhen(m.date_started) : parseWhen(m.date_closed ?? undefined),
          link: web_url,
          deliveryKey: `${action}\n${m.id ?? ""}\n${delivery}`,
        },
      ],
      input.rules,
      input.now,
    );
  }
  if (resource === "issue") {
    const p = IssueHook.safeParse(input.body);
    if (!p.success) return invalid("Not a Sentry issue message.", p.error);
    if (p.data.action.toLowerCase() !== "resolved") {
      return {
        kind: "ignored",
        reason: `Sentry issue "${p.data.action}" needs nothing; alert rules decide what is new.`,
      };
    }
    const i = p.data.data.issue;
    return alertEvents(
      [
        {
          source: "sentry",
          label: "Sentry",
          alertId: `issue:${i.id}`,
          firing: false,
          name: i.title ?? "issue",
          service: i.project?.slug,
          deliveryKey: delivery,
        },
      ],
      input.rules,
      input.now,
    );
  }
  // No resource header: the Webhooks plugin.
  const legacy = LegacyPlugin.safeParse(input.body);
  if (!legacy.success) return invalid("Not a Sentry webhook.", legacy.error);
  const l = legacy.data;
  return alertEvents(
    [
      issueAlert(l.id, l.event, {
        project: first(l.project, l.project_name),
        link: l.url,
        message: first(l.message, l.culprit),
        level: l.level,
        delivery: l.event?.event_id ?? delivery,
      }),
    ],
    input.rules,
    input.now,
  );
}

/**
 * Sentry-Hook-Signature = hex HMAC-SHA256 of the body with the integration's client secret. Sentry
 * makes that secret, so it is checked against the one saved for the key; with none saved there is
 * nothing to check it against and the delivery is refused.
 */
export async function verifySentry(headers: Headers, raw: string, secrets: Secrets): Promise<Verdict> {
  // Sentry signs every hook delivery. No saved client secret means nothing can
  // check this one, so it is refused rather than accepted on the key alone.
  if (!secrets.saved) return { ok: false, configFault: true, reason: "no Sentry client secret saved for this key" };
  const sig = headers.get("sentry-hook-signature");
  if (!sig) return { ok: false, reason: "missing Sentry-Hook-Signature" };
  return (await hexHmacMatches(secrets.saved, raw, sig))
    ? { ok: true }
    : { ok: false, reason: "signature does not match" };
}
