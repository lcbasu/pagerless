import type { Block, Page } from "../model.ts";

/**
 * One page per alert source Pagerless accepts at events.pagerless.dev/v1/hooks/<source>/<key>
 * (cloud/ingest/src/hooks, packages/schema/src/hooks.ts, setup copy from apps/web Sources page).
 */
const U = "2026-10-22";
const url = (s: string) => `https://events.pagerless.dev/v1/hooks/${s}/<your ingest key>`;

type Hook = {
  slug: string;
  path: string;
  tool: string;
  title: string;
  description: string;
  where: string;
  steps: string[];
  code?: { label: string; code: string; lang?: string };
  fires: string;
  resolves: string;
  severity: string;
  signing: string;
  pager: [string, string];
  extra?: Block[];
};

const HOOKS: Hook[] = [
  {
    slug: "prometheus-alertmanager",
    path: "alertmanager",
    tool: "Prometheus Alertmanager",
    title: "Prometheus Alertmanager to phone calls with Pagerless",
    description:
      "Route Prometheus Alertmanager alerts to Pagerless: firing alerts open problems, resolved ones close them, and severity labels decide who gets woken.",
    where: "alertmanager.yml, a webhook receiver",
    steps: ["Add a receiver pointing at your Pagerless URL.", "Route your alerts to it, with `send_resolved: true`."],
    code: {
      label: "alertmanager.yml",
      lang: "yaml",
      code: `receivers:\n  - name: pagerless\n    webhook_configs:\n      - url: ${url("alertmanager")}\n        send_resolved: true`,
    },
    fires: "each alert with status firing (one problem per alert in a group)",
    resolves: "status resolved",
    severity: "the `severity`, `priority` or `level` label",
    signing:
      "The key in the URL is the proof. `npx pagerless connect` can write a receiver that reads the key from a credentials file instead.",
    pager: ["ALERTMANAGER: DISK", "NODE-3 91% FULL"],
  },
  {
    slug: "grafana",
    path: "grafana",
    tool: "Grafana",
    title: "Grafana alerts to phone calls and push with Pagerless",
    description:
      "Send Grafana alerts to Pagerless with a webhook contact point: firing alerts open problems, resolved ones close them, with optional HMAC signing.",
    where: "Alerting, Contact points, Webhook",
    steps: [
      "Create a Webhook contact point with your Pagerless URL.",
      "Optional: set the HMAC secret to your ingest key.",
      "Use the contact point in a notification policy.",
    ],
    fires: "firing alerts (unified alerting), or state alerting (legacy)",
    resolves: "resolved, or ok (legacy)",
    severity: "the `severity` label (legacy: the severity tag)",
    signing: "Optional HMAC signature (`X-Grafana-Alerting-Signature`), checked when sent.",
    pager: ["GRAFANA: P95 SLOW", "CHECKOUT-API"],
  },
  {
    slug: "datadog",
    path: "datadog",
    tool: "Datadog",
    title: "Datadog monitor alerts to phone calls with Pagerless",
    description:
      "Send Datadog monitor alerts to Pagerless with a webhook: Triggered opens a problem, Recovered closes it, and the monitor's priority sets how loud.",
    where: "Integrations, Webhooks",
    steps: [
      "Create a webhook named `pagerless` with your Pagerless URL and the payload Pagerless shows you.",
      "Add `@webhook-pagerless` to each monitor's message.",
    ],
    fires: "Triggered, Warn and No Data transitions",
    resolves: "Recovered",
    severity: "the monitor's priority (Warn and No Data count as warning)",
    signing:
      "The key in the URL. With Terraform, `npx pagerless connect` writes the `datadog_webhook` with the key in a header instead.",
    pager: ["DATADOG: ERR RATE", "PAYMENTS-SVC P1"],
  },
  {
    slug: "new-relic",
    path: "newrelic",
    tool: "New Relic",
    title: "New Relic alerts to phone calls with Pagerless",
    description:
      "Send New Relic workflow alerts to Pagerless with a webhook destination: activated issues open problems, closed ones close them, priority sets loudness.",
    where: "Alerts, Workflows, Webhook destination",
    steps: [
      "Add a Webhook destination with your Pagerless URL.",
      "Keep the default payload template.",
      "Notify it from a workflow.",
    ],
    fires: "issue state ACTIVATED or CREATED (legacy: open)",
    resolves: "CLOSED",
    severity: "the issue priority",
    signing: "The key in the URL.",
    pager: ["NEW RELIC: APDEX", "WEB-PORTAL LOW"],
  },
  {
    slug: "google-cloud-monitoring",
    path: "gcp",
    tool: "Google Cloud Monitoring",
    title: "Google Cloud Monitoring alerts to Pagerless calls",
    description:
      "Send Google Cloud Monitoring incidents to Pagerless by webhook or Pub/Sub push: open incidents open problems, closed ones close them.",
    where: "Monitoring, Notification channels",
    steps: [
      "Add a Webhook notification channel with your Pagerless URL, or a Pub/Sub push subscription to it.",
      "Attach the channel to your alerting policies.",
    ],
    fires: "incident state open",
    resolves: "closed",
    severity: "the incident severity",
    signing: "The key in the URL. A Pub/Sub push with an OIDC token is also verified against Google's certificates.",
    pager: ["GCP: UPTIME CHECK", "API FAILING 3/3"],
  },
  {
    slug: "azure-monitor",
    path: "azure",
    tool: "Azure Monitor",
    title: "Azure Monitor alerts to phone calls with Pagerless",
    description:
      "Send Azure Monitor alerts to Pagerless from an action group webhook with the common alert schema: Fired opens a problem, Resolved closes it.",
    where: "Action group, Webhook",
    steps: [
      "Add a Webhook action to an action group with your Pagerless URL.",
      "Turn on the common alert schema (other payloads are refused).",
    ],
    fires: "monitorCondition Fired",
    resolves: "Resolved",
    severity: "Sev0 critical, Sev1 error, Sev2 warning, Sev3 info, Sev4 verbose",
    signing: "The key in the URL.",
    pager: ["AZURE: SEV0 ALERT", "SQL DTU 100%"],
  },
  {
    slug: "sentry",
    path: "sentry",
    tool: "Sentry",
    title: "Sentry alerts to phone calls: Sentry + Pagerless",
    description:
      "Send Sentry issue and metric alerts to Pagerless with an internal integration: signed webhooks, fatal errors wake, resolved issues close the problem.",
    where: "Settings, Developer settings, Internal integration",
    steps: [
      "Create an internal integration with your Pagerless URL as the webhook.",
      "Turn on Alert Rule Action and Issue webhooks.",
      "Save the integration's client secret in Pagerless; unsigned deliveries are refused from then on.",
      "Add the integration as an action on your alert rules.",
    ],
    fires: "issue alerts, and metric alerts at critical or warning",
    resolves: "the issue resolved, or the metric alert resolved",
    severity: "fatal wakes; error and warning tell; info and debug log",
    signing: "`Sentry-Hook-Signature` HMAC with the client secret, required once saved.",
    pager: ["SENTRY: FATAL", "CHECKOUT CRASH X12"],
    extra: [
      {
        t: "p",
        text: "Keep Sentry for debugging; let Pagerless decide who to wake and how. See [Pagerless vs Sentry alerts](/vs/sentry).",
      },
    ],
  },
  {
    slug: "better-stack",
    path: "betterstack",
    tool: "Better Stack",
    title: "Better Stack uptime alerts into Pagerless",
    description:
      "Send Better Stack uptime incidents to Pagerless: started incidents open problems and resolved ones close them, next to your in-app errors.",
    where: "Integrations, Webhook",
    steps: ["Add a Webhook integration with your Pagerless URL. Nothing else to set."],
    fires: "incident status started",
    resolves: "resolved (acknowledged is ignored)",
    severity: "set with `?level=` on the URL",
    signing: "The key in the URL.",
    pager: ["UPTIME: SITE DOWN", "3 REGIONS FAIL"],
  },
  {
    slug: "uptimerobot",
    path: "uptimerobot",
    tool: "UptimeRobot",
    title: "UptimeRobot alerts to phone calls with Pagerless",
    description:
      "Send UptimeRobot down, up and SSL alerts to Pagerless with a webhook alert contact: down opens a problem, up closes it.",
    where: "Alert contacts, Webhook",
    steps: [
      "Add a Webhook alert contact with your Pagerless URL.",
      "POST, send as JSON, with the payload Pagerless shows you.",
      "Attach it to your monitors.",
    ],
    fires: "down alerts, and SSL alerts",
    resolves: "up alerts",
    severity: "set with `?level=` on the URL",
    signing: "The key in the URL. JSON, form or query parameters are all accepted.",
    pager: ["UPTIMEROBOT: DOWN", "SHOP.EXAMPLE.COM"],
  },
  {
    slug: "pingdom",
    path: "pingdom",
    tool: "Pingdom",
    title: "Pingdom check alerts to phone calls with Pagerless",
    description:
      "Send Pingdom uptime check alerts to Pagerless with a webhook integration: DOWN opens a problem, UP closes it, importance sets how loud.",
    where: "Integrations, Webhook",
    steps: ["Add a Webhook integration with your Pagerless URL. Nothing else to set.", "Attach it to your checks."],
    fires: "state DOWN or FAILING",
    resolves: "UP or SUCCESSFUL",
    severity: "the check's importance level",
    signing: "The key in the URL.",
    pager: ["PINGDOM: DOWN", "API.EXAMPLE.COM"],
  },
  {
    slug: "checkly",
    path: "checkly",
    tool: "Checkly",
    title: "Checkly check alerts to phone calls with Pagerless",
    description:
      "Send Checkly API and browser check alerts to Pagerless: failures open problems, recoveries close them, degraded and SSL alerts tell.",
    where: "Alert channels, Webhook",
    steps: [
      "Add a Webhook alert channel with your Pagerless URL.",
      "Keep the default template.",
      "Optional: set the secret to your ingest key.",
    ],
    fires: "failure; degraded and SSL alerts as warnings",
    resolves: "recovery and degraded recovery",
    severity: "failure is an alert; degraded and SSL are warnings",
    signing: "Optional `x-checkly-signature`, checked when sent.",
    pager: ["CHECKLY: LOGIN FLOW", "BROWSER CHECK FAIL"],
  },
  {
    slug: "stripe",
    path: "stripe",
    tool: "Stripe",
    title: "Stripe failed payment alerts with Pagerless webhooks",
    description:
      "Send Stripe payment events to Pagerless: a burst of failed payments wakes someone, a single decline doesn't, and successes count as the baseline.",
    where: "Developers, Webhooks, endpoint",
    steps: [
      "Add an endpoint with your Pagerless URL.",
      "Events: payment_intent.payment_failed, payment_intent.succeeded, charge.failed (invoice.payment_failed and checkout.session.async_payment_failed also count).",
      "Save the signing secret (`whsec_…`) in Pagerless; unsigned deliveries are refused from then on.",
    ],
    fires: "failed payments, counted as errors on the payments route",
    resolves: "not an alert: successes are the denominator",
    severity:
      "not mapped: several failures within 5 minutes trip the payments floor and wake someone; one decline does not",
    signing: "`Stripe-Signature`, 5-minute tolerance, required once saved.",
    pager: ["PAYMENTS DOWN", "STRIPE DECLINES X9"],
    extra: [
      {
        t: "p",
        text: "Test-mode events are ignored unless the URL ends with `?test=1`. This works with or without the SDK; see [payments down alerts](/solutions/payments-down-alerts).",
      },
    ],
  },
  {
    slug: "github-actions",
    path: "github",
    tool: "GitHub Actions",
    title: "GitHub Actions failure alerts on main with Pagerless",
    description:
      "Know when a GitHub Actions workflow fails on your default branch: one problem per workflow, closed by the next green run. PRs and branches are ignored.",
    where: "Repository settings, Webhooks",
    steps: [
      "Add a webhook with your Pagerless URL, content type JSON.",
      "Secret: your ingest key.",
      "Events: Workflow runs.",
    ],
    fires: "a workflow run on the default branch that ends in failure, timed out or startup failure",
    resolves: "the next successful run",
    severity: "set with `?level=` on the URL",
    signing: "`X-Hub-Signature-256`, checked when sent.",
    pager: ["DEPLOY WORKFLOW", "FAILED ON MAIN"],
    extra: [
      {
        t: "p",
        text: "Other branches, pull requests and cancelled runs are ignored, so only a broken main reaches you.",
      },
    ],
  },
  {
    slug: "generic-webhook",
    path: "generic",
    tool: "Any tool (JSON webhook)",
    title: "Generic alert webhook: any tool to Pagerless",
    description:
      "Send alerts from any tool that can POST JSON: an id, a status and a title open a problem, the same id resolved closes it. Optional signing.",
    where: "your tool's webhook or HTTP action",
    steps: [
      "POST JSON to your Pagerless URL when an alert fires.",
      "POST the same id with status resolved when it clears.",
    ],
    code: {
      label: "Firing, then resolved",
      lang: "json",
      code: '{"id": "disk-db1", "status": "firing", "title": "Disk almost full on db-1", "severity": "critical"}\n{"id": "disk-db1", "status": "resolved"}',
    },
    fires: 'status firing (title required); up to 100 alerts in `{"alerts": [...]}`',
    resolves: "the same id with status resolved",
    severity: "wake, tell or log, or the tool's own word (critical, warning, info…)",
    signing: "Optional `X-Pagerless-Signature: sha256=<hex>`.",
    pager: ["DISK ALMOST FULL", "ON DB-1"],
  },
];

const LEVEL_RULES: Block = {
  t: "table",
  caption: "How loud each alert is, first match wins",
  head: ["Rule", "Example"],
  rows: [
    ["Name rules on the URL", "`?wake=prod-*&log=*-staging` (globs, case-insensitive)"],
    ["The tool's own severity", "critical, p1, sev1, fatal wake; error, warning tell; info, low log"],
    ["A default on the URL", "`?level=wake` (or tell, log). Without one: tell."],
  ],
};

export const hookPages: Page[] = HOOKS.map((h) => ({
  path: `/integrations/${h.slug}`,
  family: "integrations",
  title: h.title,
  description: h.description,
  h1: `${h.tool} to Pagerless`,
  eyebrow: "Integrations · Alert source",
  lede: `Paste one URL into ${h.tool}. Pagerless decides who to wake, explains it in plain words and closes the problem when ${h.tool} says it's fixed.`,
  pager: { lines: h.pager, tone: "red" },
  updated: U,
  summary: `${h.tool}: ${h.fires} open a problem.`,
  related: ["/integrations/generic-webhook", "/docs/levels", "/integrations/aws-cloudwatch"],
  blocks: [
    { t: "h2", text: "Set up" },
    { t: "p", text: `Your URL is in the Pagerless app under Other tools, with the key filled in:` },
    { t: "code", lang: "text", code: url(h.path) },
    {
      t: "steps",
      name: `Connect ${h.tool} to Pagerless`,
      items: [
        { title: `Open ${h.where}`, text: `In ${h.tool}.` },
        ...h.steps.map((s) => ({
          title: s.split(". ")[0] ?? s,
          text: s.includes(". ") ? s.slice(s.indexOf(". ") + 2) : "",
        })),
      ],
    },
    ...(h.code ? [{ t: "code" as const, label: h.code.label, lang: h.code.lang, code: h.code.code }] : []),
    { t: "h2", text: "What happens" },
    {
      t: "table",
      caption: `${h.tool} events`,
      head: ["When", "Pagerless"],
      rows: [
        ["Fires", cap(h.fires)],
        ["Clears", cap(h.resolves)],
        ["How loud", cap(h.severity)],
        ["Proof it's you", h.signing],
      ],
    },
    ...(h.extra ?? []),
    { t: "h2", text: "Choosing who gets woken" },
    LEVEL_RULES,
    { t: "p", text: "`?service=` and `?env=` set the service and environment shown on the problem." },
  ],
}));

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const HOOK_CARDS = HOOKS.map((h) => ({
  href: `/integrations/${h.slug}`,
  title: h.tool,
  text: `${cap(h.fires)}.`,
}));
