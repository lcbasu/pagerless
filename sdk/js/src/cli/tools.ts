import { HookPayloads, type HookSource } from "@pagerless/schema/hooks";
import { baseName, type Repo } from "./repo.js";
import { tfBlocks } from "./terraform.js";

/**
 * Other monitoring tools configured in the repo (Alertmanager, Grafana, Datadog, Sentry), and the
 * exact hookup for each. Pure over a Repo. The key never appears in what is printed: configs read it
 * from a file, an env var or a Terraform variable, and tools that only take a URL point to the web
 * page that shows the URL once.
 */

export type ToolFinding = {
  tool: Extract<HookSource, "alertmanager" | "grafana" | "datadog" | "sentry">;
  /** How it is set up here, which decides the hookup. */
  how: "alertmanager-yml" | "alertmanager-crd" | "grafana-provisioning" | "terraform" | "sdk";
  file: string;
  /** "3 monitors", "@sentry/node": what was seen, for the plan line. */
  detail: string;
};

const YAML = /\.ya?ml$/;

function alertmanager(repo: Repo): ToolFinding[] {
  const out: ToolFinding[] = [];
  for (const f of repo.files) {
    const name = baseName(f);
    if (/^alertmanager(\.[\w-]+)?\.ya?ml$/.test(name)) {
      const t = repo.read(f) ?? "";
      if (/^\s*(route|receivers)\s*:/m.test(t))
        out.push({ tool: "alertmanager", how: "alertmanager-yml", file: f, detail: "config" });
    } else if (YAML.test(f)) {
      const t = repo.read(f) ?? "";
      if (/^kind:\s*AlertmanagerConfig\s*$/m.test(t)) {
        out.push({ tool: "alertmanager", how: "alertmanager-crd", file: f, detail: "AlertmanagerConfig" });
      }
    }
  }
  return out;
}

function grafana(repo: Repo): ToolFinding[] {
  const out: ToolFinding[] = [];
  for (const f of repo.files) {
    if (!YAML.test(f) || !/(^|\/)provisioning\/alerting\//.test(f)) continue;
    const t = repo.read(f) ?? "";
    if (/^\s*(contactPoints|groups|policies)\s*:/m.test(t)) {
      out.push({ tool: "grafana", how: "grafana-provisioning", file: f, detail: "alert provisioning" });
    }
  }
  return out;
}

/** Terraform resources per tool: grafana_*, datadog_monitor, sentry_*. */
function terraform(repo: Repo): ToolFinding[] {
  const counts = new Map<ToolFinding["tool"], { file: string; n: number; what: string }>();
  for (const f of repo.files.filter((x) => x.endsWith(".tf"))) {
    for (const b of tfBlocks(f, repo.read(f) ?? "")) {
      const tool: ToolFinding["tool"] | null =
        b.type === "datadog_monitor"
          ? "datadog"
          : b.type === "grafana_rule_group" || b.type === "grafana_contact_point"
            ? "grafana"
            : b.type.startsWith("sentry_")
              ? "sentry"
              : null;
      if (!tool) continue;
      const cur = counts.get(tool) ?? { file: f, n: 0, what: "" };
      cur.n += tool === "grafana" && b.type === "grafana_contact_point" ? 0 : 1;
      cur.what = tool === "datadog" ? "monitor" : tool === "grafana" ? "alert rule group" : "Sentry resource";
      counts.set(tool, cur);
    }
  }
  return [...counts].map(([tool, c]) => ({
    tool,
    how: "terraform" as const,
    file: c.file,
    detail: c.n > 0 ? `${c.n} ${c.what}${c.n === 1 ? "" : "s"} in Terraform` : "Terraform",
  }));
}

const SENTRY_JS = /"@sentry\/[\w-]+"\s*:/;
const SENTRY_PY = /^sentry[-_]sdk\b/m;
const SENTRY_GO = /github\.com\/getsentry\/sentry-go/;

/** Sentry in the app's own dependencies, or a sentry.properties / .sentryclirc. */
function sentrySdk(repo: Repo): ToolFinding[] {
  for (const f of repo.files) {
    const name = baseName(f);
    const text = () => repo.read(f) ?? "";
    if (name === "package.json" && SENTRY_JS.test(text())) {
      const dep = /"(@sentry\/[\w-]+)"/.exec(text())?.[1] ?? "@sentry";
      return [{ tool: "sentry", how: "sdk", file: f, detail: dep }];
    }
    if ((name === "requirements.txt" || name === "pyproject.toml") && SENTRY_PY.test(text().replace(/^\s*"/gm, ""))) {
      return [{ tool: "sentry", how: "sdk", file: f, detail: "sentry-sdk" }];
    }
    if (name === "go.mod" && SENTRY_GO.test(text()))
      return [{ tool: "sentry", how: "sdk", file: f, detail: "sentry-go" }];
    if (name === "sentry.properties" || name === ".sentryclirc")
      return [{ tool: "sentry", how: "sdk", file: f, detail: name }];
  }
  return [];
}

const DD_JS = /"(dd-trace|datadog-lambda-js)"\s*:/;

function datadogSdk(repo: Repo): ToolFinding[] {
  for (const f of repo.files) {
    const name = baseName(f);
    if ((name === "package.json" && DD_JS.test(repo.read(f) ?? "")) || name === "datadog.yaml") {
      return [{ tool: "datadog", how: "sdk", file: f, detail: name === "datadog.yaml" ? "agent config" : "dd-trace" }];
    }
  }
  return [];
}

/** One finding per tool, the most actionable setup first (config file > Terraform > SDK). */
export function detectTools(repo: Repo): ToolFinding[] {
  const all = [...alertmanager(repo), ...grafana(repo), ...terraform(repo), ...sentrySdk(repo), ...datadogSdk(repo)];
  const order: ToolFinding["how"][] = [
    "alertmanager-yml",
    "alertmanager-crd",
    "grafana-provisioning",
    "terraform",
    "sdk",
  ];
  const best = new Map<ToolFinding["tool"], ToolFinding>();
  for (const f of all.sort((a, b) => order.indexOf(a.how) - order.indexOf(b.how)))
    if (!best.has(f.tool)) best.set(f.tool, f);
  const tools: ToolFinding["tool"][] = ["alertmanager", "grafana", "datadog", "sentry"];
  return tools.flatMap((t) => best.get(t) ?? []);
}

// ------------------------------------------------------------------ hookups

export type Hookup = { tool: ToolFinding["tool"]; title: string; steps: string[]; snippet: string | null };

const NAME: Record<ToolFinding["tool"], string> = {
  alertmanager: "Prometheus Alertmanager",
  grafana: "Grafana",
  datadog: "Datadog",
  sentry: "Sentry",
};

/**
 * The exact hookup per finding. `ingestBase` is where hooks go ("https://events.pagerless.dev");
 * `toolsPage` is the web page with each URL (key included, shown once), for tools set up in a UI.
 */
export function hookups(findings: ToolFinding[], o: { ingestBase: string; toolsPage: string }): Hookup[] {
  const url = (t: HookSource) => `${o.ingestBase}/v1/hooks/${t}`;
  return findings.map((f): Hookup => {
    const title = `${NAME[f.tool]} (${f.detail}, ${f.file})`;
    switch (f.how) {
      case "alertmanager-yml":
        return {
          tool: f.tool,
          title,
          steps: [`Add to ${f.file}, put the ingest key in /etc/alertmanager/pagerless-key, then reload Alertmanager:`],
          snippet: [
            "receivers:",
            "  - name: pagerless",
            "    webhook_configs:",
            `      - url: ${url("alertmanager")}`,
            "        send_resolved: true",
            "        http_config:",
            "          authorization:",
            "            credentials_file: /etc/alertmanager/pagerless-key",
            "route:",
            "  routes:",
            "    - receiver: pagerless",
            "      continue: true",
          ].join("\n"),
        };
      case "alertmanager-crd":
        return {
          tool: f.tool,
          title,
          steps: [`Add a receiver to ${f.file}; store the key in a Secret named pagerless (key: key):`],
          snippet: [
            "  receivers:",
            "    - name: pagerless",
            "      webhookConfigs:",
            `        - url: ${url("alertmanager")}`,
            "          sendResolved: true",
            "          httpConfig:",
            "            authorization:",
            "              credentials: { name: pagerless, key: key }",
          ].join("\n"),
        };
      case "grafana-provisioning":
        return {
          tool: f.tool,
          title,
          steps: [
            `Add next to ${f.file} (Grafana reads $PAGERLESS_KEY from its environment), then send your notification policy to it:`,
          ],
          snippet: [
            "apiVersion: 1",
            "contactPoints:",
            "  - orgId: 1",
            "    name: pagerless",
            "    receivers:",
            "      - uid: pagerless",
            "        type: webhook",
            "        settings:",
            `          url: ${url("grafana")}`,
            "          authorization_scheme: Bearer",
            "          authorization_credentials: $PAGERLESS_KEY",
          ].join("\n"),
        };
      case "terraform":
        if (f.tool === "grafana")
          return {
            tool: f.tool,
            title,
            steps: ["Add to your Terraform (var.pagerless_key holds the ingest key) and route alerts to it:"],
            snippet: [
              'resource "grafana_contact_point" "pagerless" {',
              '  name = "pagerless"',
              "  webhook {",
              `    url                       = "${url("grafana")}"`,
              '    authorization_scheme      = "Bearer"',
              "    authorization_credentials = var.pagerless_key",
              "  }",
              "}",
            ].join("\n"),
          };
        if (f.tool === "datadog")
          return {
            tool: f.tool,
            title,
            steps: [
              "Add to your Terraform (var.pagerless_key holds the ingest key):",
              "Then add @webhook-pagerless to each monitor's message.",
            ],
            snippet: [
              'resource "datadog_webhook" "pagerless" {',
              '  name           = "pagerless"',
              `  url            = "${url("datadog")}"`,
              '  encode_as      = "json"',
              '  custom_headers = jsonencode({ "X-Pagerless-Key" = var.pagerless_key })',
              "  payload        = <<-EOT",
              `    ${HookPayloads.datadog}`,
              "  EOT",
              "}",
            ].join("\n"),
          };
        break;
      default:
        break;
    }
    // Set up in the tool's own UI: the URL carries the key, so it comes from the web page.
    const ui: Record<ToolFinding["tool"], string> = {
      alertmanager: "Add a webhook receiver with it, send_resolved: true.",
      grafana: "Alerting → Contact points → Webhook: paste it.",
      datadog:
        "Integrations → Webhooks: paste it with the payload shown there; add @webhook-pagerless to each monitor.",
      sentry:
        "Settings → Developer Settings → Internal integration: paste it, turn on Alert Rule Action and Issue; save its client secret on the same page.",
    };
    return {
      tool: f.tool,
      title,
      steps: [`Copy the ${NAME[f.tool]} URL from ${o.toolsPage}`, ui[f.tool]],
      snippet: null,
    };
  });
}
