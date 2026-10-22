/**
 * Payloads as each tool sends them (trimmed to the fields that matter, values made up). Used by
 * hooks.test.ts: one firing and one resolved per tool. Not imported by the worker entry.
 */

export const alertmanager = (status: "firing" | "resolved") => ({
  version: "4",
  groupKey: '{}:{alertname="HighErrorRate"}',
  truncatedAlerts: 0,
  status,
  receiver: "pagerless",
  groupLabels: { alertname: "HighErrorRate" },
  commonLabels: { alertname: "HighErrorRate", severity: "critical", service: "checkout" },
  commonAnnotations: {},
  externalURL: "http://alertmanager.internal:9093",
  alerts: [
    {
      status,
      labels: {
        alertname: "HighErrorRate",
        severity: "critical",
        service: "checkout",
        env: "prod",
        instance: "10.0.0.7:9100",
      },
      annotations: {
        summary: "Checkout error rate above 5%",
        description: "5.2% of requests failed in the last 5 minutes.",
      },
      startsAt: "2026-10-22T08:00:00.000Z",
      endsAt: status === "firing" ? "0001-01-01T00:00:00Z" : "2026-10-22T08:20:00.000Z",
      generatorURL: "http://prometheus.internal:9090/graph?g0.expr=rate",
      fingerprint: "c4e1b2a3d5f60718",
    },
  ],
});

export const grafana = (status: "firing" | "resolved") => ({
  receiver: "pagerless",
  status,
  orgId: 1,
  alerts: [
    {
      status,
      labels: { alertname: "DiskAlmostFull", grafana_folder: "infra", severity: "warning", instance: "db-1" },
      annotations: { summary: "Disk on db-1 is 92% full" },
      startsAt: "2026-10-22T09:00:00Z",
      endsAt: status === "firing" ? "0001-01-01T00:00:00Z" : "2026-10-22T09:30:00Z",
      generatorURL: "https://grafana.example.com/alerting/grafana/abc/view",
      fingerprint: "57c6d9296de2ad39",
      silenceURL: "https://grafana.example.com/alerting/silence/new",
      dashboardURL: "",
      panelURL: "",
      valueString: "[ var='B' labels={instance=db-1} value=92.1 ]",
    },
  ],
  groupLabels: { alertname: "DiskAlmostFull" },
  commonLabels: { alertname: "DiskAlmostFull" },
  externalURL: "https://grafana.example.com/",
  version: "1",
  groupKey: '{}:{alertname="DiskAlmostFull"}',
  title: `[${status.toUpperCase()}:1] DiskAlmostFull`,
  state: status === "firing" ? "alerting" : "ok",
  message: "Disk on db-1 is 92% full",
});

export const grafanaLegacy = (state: "alerting" | "ok") => ({
  dashboardId: 1,
  evalMatches: [{ value: 100, metric: "High value", tags: null }],
  message: "Someone is testing the alert notification within Grafana.",
  orgId: 0,
  panelId: 1,
  ruleId: 7,
  ruleName: "Queue backlog",
  ruleUrl: "https://grafana.example.com/d/abc",
  state,
  tags: { severity: "critical" },
  title: `[${state === "alerting" ? "Alerting" : "OK"}] Queue backlog`,
});

/** The payload the setup page gives for Datadog. */
export const datadog = (transition: "Triggered" | "Recovered") => ({
  id: transition === "Triggered" ? "7465738111114448112" : "7465738111114448999",
  alert_id: "123456789",
  scope: "host:web-1",
  transition,
  priority: "P1",
  title: `[${transition}] API latency high on host:web-1`,
  body: "p99 latency is 2.3s (threshold 1s).",
  date: transition === "Triggered" ? "1761120000000" : "1761121800000",
  link: "https://app.datadoghq.com/monitors/123456789",
  tags: "env:prod,service:api,team:core",
  host: "web-1",
});

/** Datadog's own default payload (no transition field). */
export const datadogDefault = (prefix: "Triggered" | "Recovered") => ({
  body: "%%%\nCPU above 90%\n%%%",
  last_updated: "1761120000000",
  event_type: "query_alert_monitor",
  title: `[${prefix}] CPU high`,
  date: "1761120000000",
  org: { id: "1", name: "Example" },
  id: `evt-${prefix}`,
});

/** New Relic Workflows webhook, default template. */
export const newrelic = (state: "ACTIVATED" | "CLOSED" | "ACKNOWLEDGED") => ({
  id: "0e2a8c2f-7f7c-4c2e-9b0f-6a1f5f0c1d2e",
  issueUrl: "https://radar-api.service.newrelic.com/accounts/1/issues/0e2a8c2f",
  title: ["Response time > 2s on checkout-api"],
  priority: "CRITICAL",
  impactedEntities: ["checkout-api"],
  totalIncidents: 1,
  state,
  trigger: state === "CLOSED" ? "INCIDENT_CLOSED" : "STATE_CHANGE",
  isCorrelated: false,
  createdAt: 1761120000000,
  updatedAt: state === "CLOSED" ? 1761121800000 : 1761120000000,
  sources: ["newrelic"],
  alertPolicyNames: ["Golden signals"],
  alertConditionNames: ["Response time"],
  workflowName: "pagerless",
});

export const newrelicLegacy = (current_state: "open" | "closed") => ({
  account_id: 1,
  account_name: "Example",
  condition_name: "Error percentage",
  current_state,
  details: "Error percentage > 5% for at least 5 minutes on 'checkout'",
  event_type: "INCIDENT",
  incident_id: 9876,
  incident_url: "https://alerts.newrelic.com/accounts/1/incidents/9876",
  policy_name: "Checkout",
  severity: "WARNING",
  targets: [{ id: "1", name: "checkout", type: "Application" }],
  timestamp: 1761120000000,
});

/** Cloud Monitoring webhook (schema 1.2). */
export const gcp = (state: "open" | "closed") => ({
  version: "1.2",
  incident: {
    incident_id: "0.opqiw61fsv7p",
    scoping_project_id: "shop-prod",
    scoping_project_number: 12345,
    url: "https://console.cloud.google.com/monitoring/alerting/incidents/0.opqiw61fsv7p?project=shop-prod",
    started_at: 1761120000,
    ended_at: state === "closed" ? 1761121800 : null,
    state,
    resource_id: "",
    resource_name: "shop-prod Cloud Run checkout",
    resource_display_name: "checkout",
    resource_type_display_name: "Cloud Run Revision",
    resource: { type: "cloud_run_revision", labels: { project_id: "shop-prod", service_name: "checkout" } },
    metric: { type: "run.googleapis.com/request_count", displayName: "Request Count", labels: {} },
    metadata: { system_labels: {}, user_labels: {} },
    policy_name: "Checkout 5xx",
    policy_user_labels: { env: "prod" },
    documentation: { content: "Check the latest deploy.", mime_type: "text/markdown" },
    condition: { name: "projects/shop-prod/alertPolicies/1/conditions/2", displayName: "5xx > 1%" },
    condition_name: "5xx > 1%",
    threshold_value: "1",
    observed_value: "3.4",
    severity: "Critical",
    summary: "5xx rate for checkout is 3.4%, above the threshold of 1%.",
  },
});

export const pubsubPush = (inner: unknown, messageId = "136969346945") => ({
  message: {
    attributes: {},
    data: btoa(JSON.stringify(inner)),
    messageId,
    message_id: messageId,
    publishTime: "2026-10-22T08:00:00.000Z",
  },
  subscription: "projects/shop-prod/subscriptions/pagerless",
});

/** Azure Monitor common alert schema (metric alert). */
export const azure = (monitorCondition: "Fired" | "Resolved") => ({
  schemaId: "azureMonitorCommonAlertSchema",
  data: {
    essentials: {
      alertId: "/subscriptions/1111/providers/Microsoft.AlertsManagement/alerts/b9569717-bc32-442f-add5-83a997729330",
      alertRule: "WCUS-R2-Gen2",
      severity: "Sev0",
      signalType: "Metric",
      monitorCondition,
      monitoringService: "Platform",
      alertTargetIDs: [
        "/subscriptions/1111/resourcegroups/pipelinealertrg/providers/microsoft.compute/virtualmachines/wcus-r2-gen2",
      ],
      configurationItems: ["wcus-r2-gen2"],
      originAlertId:
        "3f2d4487-b0fc-4125-8bd5-7ad17384221e_PipeLineAlertRG_microsoft.insights_metricAlerts_WCUS-R2-Gen2_-117781227",
      firedDateTime: "2026-10-22T08:00:00.000Z",
      resolvedDateTime: monitorCondition === "Resolved" ? "2026-10-22T08:30:00.000Z" : undefined,
      description: "CPU above 90% on wcus-r2-gen2",
      essentialsVersion: "1.0",
      alertContextVersion: "1.0",
    },
    alertContext: {},
  },
});

export const sentryEventAlert = () => ({
  action: "triggered",
  installation: { uuid: "a8e5d37a-696c-4c54-adb5-b3f28d64c7de" },
  data: {
    event: {
      event_id: "ec8b3e6c1d2f4a3b9c8d7e6f5a4b3c2d",
      issue_id: "1170820242",
      title: "TypeError: card is undefined",
      message: "",
      culprit: "checkout/pay",
      level: "fatal",
      environment: "production",
      web_url: "https://sentry.io/organizations/example/issues/1170820242/events/ec8b3e/",
      issue_url: "https://sentry.io/api/0/issues/1170820242/",
      datetime: "2026-10-22T08:00:00.000000Z",
    },
    triggered_rule: "Checkout errors",
  },
  actor: { type: "application", id: "sentry", name: "Sentry" },
});

export const sentryIssueResolved = () => ({
  action: "resolved",
  installation: { uuid: "a8e5d37a-696c-4c54-adb5-b3f28d64c7de" },
  data: {
    issue: { id: "1170820242", title: "TypeError: card is undefined", status: "resolved", project: { slug: "shop" } },
  },
  actor: { type: "user", id: "1", name: "Maya" },
});

export const sentryMetricAlert = (action: "critical" | "warning" | "resolved") => ({
  action,
  installation: { uuid: "a8e5d37a-696c-4c54-adb5-b3f28d64c7de" },
  data: {
    metric_alert: {
      id: "7",
      identifier: "7",
      title: "Checkout failure rate",
      date_started: "2026-10-22T08:00:00Z",
      date_closed: action === "resolved" ? "2026-10-22T08:30:00Z" : null,
      projects: ["shop"],
      alert_rule: { id: "42", name: "Checkout failure rate" },
    },
    description_title: `${action === "resolved" ? "Resolved" : "Critical"}: Checkout failure rate`,
    description_text: "12 failures in the last 5 minutes",
    web_url: "https://sentry.io/organizations/example/alerts/rules/details/42/",
  },
  actor: { type: "application", id: "sentry", name: "Sentry" },
});

export const sentryLegacy = () => ({
  id: "1170820242",
  project: "shop",
  project_name: "Shop",
  culprit: "checkout/pay",
  level: "error",
  url: "https://sentry.io/example/shop/issues/1170820242/",
  message: "TypeError: card is undefined",
  triggering_rules: ["Checkout errors"],
  event: { event_id: "ec8b3e6c", title: "TypeError: card is undefined", environment: "production" },
});

export const betterstack = (status: "Started" | "Acknowledged" | "Resolved") => ({
  data: {
    id: "421587",
    type: "incident",
    attributes: {
      name: "Shop homepage",
      url: "https://shop.example.com",
      http_method: "get",
      cause: "Status 503",
      started_at: "2026-10-22T08:00:00.000Z",
      acknowledged_at: status === "Started" ? null : "2026-10-22T08:05:00.000Z",
      resolved_at: status === "Resolved" ? "2026-10-22T08:20:00.000Z" : null,
      status,
      team_name: "Shop",
    },
  },
});

/** The JSON the setup page gives for UptimeRobot's custom POST value. */
export const uptimerobot = (alertType: "1" | "2") => ({
  monitorID: "778899",
  monitorURL: "https://shop.example.com/health",
  monitorFriendlyName: "Shop health",
  alertType,
  alertTypeFriendlyName: alertType === "1" ? "Down" : "Up",
  alertDetails: alertType === "1" ? "Connection Timeout" : "",
  alertDateTime: "1761120000",
});

export const pingdom = (current_state: "DOWN" | "UP") => ({
  check_id: 12345,
  check_name: "Checkout API",
  check_type: "HTTP",
  check_params: {
    basic_auth: false,
    encryption: true,
    full_url: "https://api.example.com/health",
    hostname: "api.example.com",
  },
  tags: ["prod"],
  previous_state: current_state === "DOWN" ? "UP" : "DOWN",
  current_state,
  importance_level: "HIGH",
  state_changed_timestamp: 1761120000,
  state_changed_utc_time: "2026-10-22T08:00:00",
  long_description: current_state === "DOWN" ? "Timeout (> 30000 ms)" : "",
  description: current_state === "DOWN" ? "Timeout" : "OK",
});

/** Checkly's default webhook template. */
export const checkly = (alert_type: "ALERT_FAILURE" | "ALERT_RECOVERY" | "ALERT_DEGRADED") => ({
  event: `Checkout flow ${alert_type === "ALERT_RECOVERY" ? "recovered" : "failed"}`,
  alert_type,
  check_name: "Checkout flow",
  check_id: "1f0e6b1c-6c4d-4f9a-9b8e-1a2b3c4d5e6f",
  check_type: "BROWSER",
  check_result_id: `res-${alert_type}`,
  check_error_message: alert_type === "ALERT_RECOVERY" ? "" : "Timeout 30000ms exceeded waiting for #pay",
  response_time: 30000,
  api_check_response_status_code: null,
  run_location: "Frankfurt",
  result_link: "https://app.checklyhq.com/checks/1f0e/results/res",
  started_at: "2026-10-22T08:00:00.000Z",
  tags: ["prod"],
  $UUID: "c1d2e3f4",
});

export const stripePaymentFailed = (over: { livemode?: boolean; type?: string; id?: string } = {}) => ({
  id: over.id ?? "evt_1P2bFailed",
  object: "event",
  api_version: "2024-06-20",
  created: 1761120000,
  livemode: over.livemode ?? true,
  type: over.type ?? "payment_intent.payment_failed",
  data: {
    object: {
      id: over.type === "charge.failed" ? "ch_3P2bAttempt1" : "pi_3P2bIntent",
      object: over.type === "charge.failed" ? "charge" : "payment_intent",
      amount: 4999,
      currency: "usd",
      payment_intent: over.type === "charge.failed" ? "pi_3P2bIntent" : undefined,
      latest_charge: over.type === "charge.failed" ? undefined : "ch_3P2bAttempt1",
      last_payment_error:
        over.type === "charge.failed"
          ? undefined
          : {
              code: "card_declined",
              decline_code: "insufficient_funds",
              message: "Your card has insufficient funds.",
              type: "card_error",
            },
      failure_code: over.type === "charge.failed" ? "card_declined" : undefined,
      failure_message: over.type === "charge.failed" ? "Your card has insufficient funds." : undefined,
      outcome: over.type === "charge.failed" ? { reason: "insufficient_funds", type: "issuer_declined" } : undefined,
    },
  },
});

export const stripePaymentSucceeded = () => ({
  id: "evt_1P2bOk",
  object: "event",
  created: 1761120000,
  livemode: true,
  type: "payment_intent.succeeded",
  data: {
    object: { id: "pi_3P2bOther", object: "payment_intent", amount: 1000, currency: "usd", latest_charge: "ch_ok" },
  },
});

export const githubWorkflowRun = (conclusion: "failure" | "success" | "cancelled", branch = "main") => ({
  action: "completed",
  workflow_run: {
    id: 30433642,
    name: "CI",
    display_title: "Bump deps",
    head_branch: branch,
    head_sha: "acb5820ced9479c074f688cc328bf03f341a511d",
    run_number: 562,
    event: "push",
    status: "completed",
    conclusion,
    workflow_id: 159038,
    html_url: "https://github.com/example/shop/actions/runs/30433642",
    updated_at: "2026-10-22T08:10:00Z",
  },
  workflow: { id: 159038, name: "CI", path: ".github/workflows/ci.yml" },
  repository: { id: 1, name: "shop", full_name: "example/shop", default_branch: "main" },
  sender: { login: "maya" },
});

export const generic = (status: "firing" | "resolved") => ({
  id: "disk-db1",
  status,
  title: "Disk almost full on db-1",
  message: "92% used",
  severity: "critical",
  service: "db",
  url: "https://status.internal/db-1",
});
