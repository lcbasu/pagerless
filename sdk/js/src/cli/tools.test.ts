import { HookPayloads } from "@pagerless/schema/hooks";
import { describe, expect, it } from "vitest";
import { detect } from "./detect.js";
import { buildPlan, renderPlan, style } from "./plan.js";
import { memoryRepo } from "./repo.js";
import { detectTools, hookups } from "./tools.js";

const ALERTMANAGER = `route:
  receiver: slack
receivers:
  - name: slack
    slack_configs:
      - channel: "#alerts"
`;

const GRAFANA = `apiVersion: 1
contactPoints:
  - orgId: 1
    name: email
    receivers:
      - uid: e1
        type: email
`;

const DATADOG_TF = `resource "datadog_monitor" "latency" {
  name  = "API latency"
  type  = "metric alert"
  query = "avg(last_5m):avg:trace.http.request.duration{service:api} > 1"
}
resource "datadog_monitor" "errors" {
  name = "API errors"
}
`;

const opts = { ingestBase: "https://events.pagerless.dev", toolsPage: "https://app.pagerless.dev/apps/prj_1/tools" };

describe("detectTools", () => {
  it("finds Alertmanager, Grafana provisioning, Datadog monitors in Terraform and the Sentry SDK", () => {
    const repo = memoryRepo({
      "ops/alertmanager.yml": ALERTMANAGER,
      "ops/grafana/provisioning/alerting/contact-points.yaml": GRAFANA,
      "infra/monitors.tf": DATADOG_TF,
      "api/package.json": JSON.stringify({ dependencies: { "@sentry/node": "^9.0.0", express: "^5" } }),
    });
    expect(detectTools(repo)).toEqual([
      { tool: "alertmanager", how: "alertmanager-yml", file: "ops/alertmanager.yml", detail: "config" },
      {
        tool: "grafana",
        how: "grafana-provisioning",
        file: "ops/grafana/provisioning/alerting/contact-points.yaml",
        detail: "alert provisioning",
      },
      { tool: "datadog", how: "terraform", file: "infra/monitors.tf", detail: "2 monitors in Terraform" },
      { tool: "sentry", how: "sdk", file: "api/package.json", detail: "@sentry/node" },
    ]);
  });

  it("also: AlertmanagerConfig CRDs, Grafana in Terraform, sentry-sdk in Python, sentry-go, dd-trace", () => {
    expect(
      detectTools(
        memoryRepo({ "k8s/am.yaml": "apiVersion: monitoring.coreos.com/v1alpha1\nkind: AlertmanagerConfig\n" }),
      )[0],
    ).toMatchObject({
      tool: "alertmanager",
      how: "alertmanager-crd",
    });
    expect(detectTools(memoryRepo({ "tf/g.tf": 'resource "grafana_rule_group" "api" {\n}\n' }))[0]).toMatchObject({
      tool: "grafana",
      detail: "1 alert rule group in Terraform",
    });
    expect(detectTools(memoryRepo({ "svc/requirements.txt": "flask==3\nsentry-sdk[flask]==2.1\n" }))[0]?.detail).toBe(
      "sentry-sdk",
    );
    expect(
      detectTools(memoryRepo({ "go.mod": "module x\nrequire github.com/getsentry/sentry-go v0.30.0\n" }))[0]?.detail,
    ).toBe("sentry-go");
    expect(detectTools(memoryRepo({ "package.json": '{"dependencies":{"dd-trace":"^5"}}' }))[0]).toMatchObject({
      tool: "datadog",
      how: "sdk",
    });
  });

  it("ignores look-alikes: a YAML that is not Alertmanager's, Sentry only in a lockfile", () => {
    expect(
      detectTools(
        memoryRepo({
          "alertmanager.yaml.md": "route:",
          "notes/alertmanager.yml": "title: how we use alertmanager\n",
          "package-lock.json": '{"packages":{"node_modules/@sentry/node":{}}}',
        }),
      ),
    ).toEqual([]);
  });
});

describe("hookups", () => {
  it("Alertmanager: a receiver with send_resolved and the key from a file, routed with continue", () => {
    const [h] = hookups(
      [{ tool: "alertmanager", how: "alertmanager-yml", file: "ops/alertmanager.yml", detail: "config" }],
      opts,
    );
    expect(h?.snippet).toContain(
      "      - url: https://events.pagerless.dev/v1/hooks/alertmanager\n        send_resolved: true",
    );
    expect(h?.snippet).toContain("credentials_file: /etc/alertmanager/pagerless-key");
    expect(h?.snippet).toContain("    - receiver: pagerless\n      continue: true");
  });

  it("Grafana provisioning reads $PAGERLESS_KEY; Terraform uses var.pagerless_key", () => {
    const [g] = hookups([{ tool: "grafana", how: "grafana-provisioning", file: "a.yaml", detail: "" }], opts);
    expect(g?.snippet).toContain("authorization_credentials: $PAGERLESS_KEY");
    const [dd] = hookups([{ tool: "datadog", how: "terraform", file: "m.tf", detail: "" }], opts);
    expect(dd?.snippet).toContain('url            = "https://events.pagerless.dev/v1/hooks/datadog"');
    expect(dd?.snippet).toContain('"X-Pagerless-Key" = var.pagerless_key');
    expect(dd?.snippet).toContain(HookPayloads.datadog);
    expect(dd?.steps.join(" ")).toContain("@webhook-pagerless");
  });

  it("tools set up in their own UI point to the page that shows the URL (the CLI never prints a key)", () => {
    const [s] = hookups([{ tool: "sentry", how: "sdk", file: "package.json", detail: "@sentry/node" }], opts);
    expect(s?.snippet).toBeNull();
    expect(s?.steps[0]).toBe("Copy the Sentry URL from https://app.pagerless.dev/apps/prj_1/tools");
    expect(s?.steps[1]).toContain("client secret");
  });

  it("a self-hosted server's ingest address is used", () => {
    const [h] = hookups([{ tool: "alertmanager", how: "alertmanager-yml", file: "a.yml", detail: "" }], {
      ...opts,
      ingestBase: "https://pagerless.example.com/ingest",
    });
    expect(h?.snippet).toContain("url: https://pagerless.example.com/ingest/v1/hooks/alertmanager");
  });
});

describe("plan", () => {
  const plain = style(false);

  it("shows the hookups under 'Other monitoring tools', with the app's tools page", () => {
    const repo = memoryRepo({
      "ops/alertmanager.yml": ALERTMANAGER,
      "api/package.json": JSON.stringify({
        name: "api",
        scripts: { start: "node ." },
        dependencies: { "@sentry/node": "^9" },
      }),
      "api/index.js": "require('express')().listen(3000)\n",
    });
    const plan = buildPlan(repo, detect(repo, "shop"), {
      caps: null,
      projectName: "shop",
      hasVercel: false,
      install: false,
      toolsPage: "https://app.pagerless.dev/apps/prj_9/tools",
    });
    const out = renderPlan(plan, plain);
    expect(out).toContain("Other monitoring tools");
    expect(out).toContain("Prometheus Alertmanager (config, ops/alertmanager.yml)");
    expect(out).toContain("        - url: https://events.pagerless.dev/v1/hooks/alertmanager");
    expect(out).toContain("    Copy the Sentry URL from https://app.pagerless.dev/apps/prj_9/tools");
  });

  it("says nothing about other tools when there are none", () => {
    const repo = memoryRepo({ "api/package.json": JSON.stringify({ name: "api", scripts: { start: "node ." } }) });
    const out = renderPlan(
      buildPlan(repo, detect(repo, "shop"), { caps: null, projectName: "shop", hasVercel: false, install: false }),
      plain,
    );
    expect(out).not.toContain("Other monitoring tools");
  });
});
