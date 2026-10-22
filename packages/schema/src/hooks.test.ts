import { describe, expect, it } from "vitest";
import { Ingest } from "./contracts.js";
import { GenericAlert, GenericAlertBatch, HookPayloads, HookSource, HookSources, hookUrl } from "./hooks.js";
import { IngestKeyRecord } from "./keys.js";

describe("alert webhooks contract", () => {
  it("lists every source once, with a name and a place to paste the URL", () => {
    expect(HookSources.map((s) => s.source).sort()).toEqual([...HookSource.options].sort());
    for (const s of HookSources) expect(s.name && s.where).toBeTruthy();
  });

  it("builds the URL with the key in the path", () => {
    expect(hookUrl("grafana", "plk_abc")).toBe("https://events.pagerless.dev/v1/hooks/grafana/plk_abc");
    expect(hookUrl("generic", "k/1", "http://localhost:8787/ingest")).toBe(
      "http://localhost:8787/ingest/v1/hooks/generic/k%2F1",
    );
    expect(Ingest.otlpMetricsPath).toBe("/v1/otlp/v1/metrics");
  });

  it("payload templates are valid JSON once the tool fills them in", () => {
    for (const p of Object.values(HookPayloads)) expect(() => JSON.parse(p)).not.toThrow();
  });

  it("generic alert: firing by default; batch of up to 100", () => {
    expect(GenericAlert.parse({ id: "disk-db1", title: "Disk almost full" }).status).toBe("firing");
    expect(GenericAlert.safeParse({ title: "no id" }).success).toBe(false);
    expect(GenericAlertBatch.safeParse({ alerts: [] }).success).toBe(false);
  });

  it("key records with or without saved webhook secrets are valid", () => {
    const base = { accountId: "acc_1", projectId: "prj_1", revoked: false };
    expect(IngestKeyRecord.safeParse(base).success).toBe(true);
    expect(IngestKeyRecord.safeParse({ ...base, hookSecrets: { stripe: "whsec_x" } }).success).toBe(true);
  });
});
