import { GenericAlert, GenericAlertBatch } from "@pagerless/schema";
import { z } from "zod";
import {
  type AlertFacts,
  alertEvents,
  type HookInput,
  type HookResult,
  invalid,
  parseWhen,
  type Secrets,
  Text,
  type Verdict,
  verifyChosen,
} from "./common.js";

// ───────────── GitHub Actions ─────────────

/**
 * GitHub repository or organization webhook with "Workflow runs" selected. A run that fails on the
 * default branch fires (one problem per workflow); the next successful run there closes it.
 * Other branches, pull requests and cancelled runs are ignored.
 */
const WorkflowRun = z.object({
  action: z.string().max(40),
  workflow_run: z.object({
    id: Text,
    name: z.string().max(500).nullable().optional(),
    display_title: z.string().max(1000).optional(),
    head_branch: z.string().max(500).nullable(),
    conclusion: z.string().max(40).nullable(),
    html_url: z.string().max(4000).optional(),
    workflow_id: Text,
    run_number: Text.optional(),
    updated_at: z.string().max(40).optional(),
    event: z.string().max(100).optional(),
  }),
  repository: z.object({
    full_name: z.string().max(500),
    name: z.string().max(200),
    default_branch: z.string().max(500),
  }),
});

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

export async function mapGitHub(input: HookInput): Promise<HookResult> {
  const event = input.headers.get("x-github-event") ?? "";
  if (event === "ping")
    return { kind: "ignored", reason: "Connected. Pagerless will hear about failed workflow runs." };
  if (event !== "workflow_run") return { kind: "ignored", reason: `GitHub ${event || "event"} is not a workflow run.` };
  const p = WorkflowRun.safeParse(input.body);
  if (!p.success) return invalid("Not a GitHub workflow_run event.", p.error);
  const { workflow_run: r, repository: repo } = p.data;
  if (p.data.action !== "completed") return { kind: "ignored", reason: "The run has not finished yet." };
  if (r.head_branch !== repo.default_branch) {
    return { kind: "ignored", reason: `Run on ${r.head_branch ?? "a branch"}, not ${repo.default_branch}.` };
  }
  const conclusion = r.conclusion ?? "";
  const failed = FAILED.has(conclusion);
  if (!failed && conclusion !== "success")
    return { kind: "ignored", reason: `Run ${conclusion || "ended"}; nothing to do.` };
  const workflow = r.name ?? "workflow";
  const facts: AlertFacts = {
    source: "github",
    label: "GitHub Actions",
    alertId: `${repo.full_name}#${r.workflow_id}`,
    firing: failed,
    name: `${workflow} ${conclusion === "timed_out" ? "timed out" : "failed"} on ${repo.default_branch}`,
    message: `${repo.full_name}: ${workflow} run ${r.run_number ?? r.id} ${conclusion.replace(/_/g, " ")}${r.display_title ? ` (${r.display_title})` : ""}.`,
    service: repo.name,
    at: parseWhen(r.updated_at),
    link: r.html_url,
    tags: { repo: repo.full_name, workflow },
    deliveryKey: input.headers.get("x-github-delivery") ?? r.id,
  };
  if (!failed) facts.name = workflow;
  return alertEvents([facts], input.rules, input.now);
}

/** X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the body> with the webhook secret. */
export function verifyGitHub(headers: Headers, raw: string, secrets: Secrets): Promise<Verdict> {
  return verifyChosen(headers.get("x-hub-signature-256"), raw, secrets, (s) => s.replace(/^sha256=/i, ""));
}

// ───────────── generic JSON ─────────────

export async function mapGeneric(input: HookInput): Promise<HookResult> {
  const batch = GenericAlertBatch.safeParse(input.body);
  const one = batch.success ? undefined : GenericAlert.safeParse(input.body);
  if (!batch.success && !one?.success) {
    return invalid('Send {"id": "...", "status": "firing", "title": "..."} or {"alerts": [...]}.', one?.error);
  }
  const alerts = batch.success ? batch.data.alerts : one?.success ? [one.data] : [];
  const facts: AlertFacts[] = [];
  for (const [i, a] of alerts.entries()) {
    const firing = a.status === "firing";
    if (firing && !a.title) return invalid(`Alert ${i + 1} is firing but has no title.`);
    const at = parseWhen(a.at);
    facts.push({
      source: "generic",
      label: "Alert",
      alertId: a.id,
      firing,
      name: a.title ?? a.id,
      message: a.message,
      severity: a.severity,
      service: a.service,
      env: a.env,
      at,
      link: a.url,
      tags: a.tags,
      deliveryKey: `${a.status}\n${at ?? input.now}`,
    });
  }
  return alertEvents(facts, input.rules, input.now);
}

/** Optional X-Pagerless-Signature: sha256=<hex HMAC-SHA256 of the body>. */
export function verifyGeneric(headers: Headers, raw: string, secrets: Secrets): Promise<Verdict> {
  return verifyChosen(headers.get("x-pagerless-signature"), raw, secrets, (s) => s.replace(/^sha256=/i, ""));
}
