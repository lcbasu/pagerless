import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { event, putKey } from "./testing.js";

/**
 * Through the real worker entry with the real bindings from wrangler.jsonc: KV, the
 * pl-ingest-events queue producer (Miniflare) and the Workers Rate Limiting binding.
 */
describe("pl-ingest worker (real bindings)", () => {
  it("has the bindings wrangler.jsonc promises", () => {
    expect(env.KEYS).toBeDefined();
    expect(env.INGEST_QUEUE).toBeDefined();
    expect(env.RATE_LIMIT).toBeDefined();
  });

  it("health, then an authenticated batch lands on the real queue", async () => {
    const health = await exports.default.fetch("https://ingest.test/health");
    expect(health.status).toBe(200);

    await putKey(env.KEYS, "plk_worker_test_0001", { accountId: "acc_w", projectId: "prj_w", revoked: false });
    const res = await exports.default.fetch("https://ingest.test/v1/events", {
      method: "POST",
      headers: { authorization: "Bearer plk_worker_test_0001", "content-type": "application/json" },
      body: JSON.stringify({ events: [event(), event()] }),
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: 2, duplicates: 0 });
  });

  it("rejects an unknown key", async () => {
    const res = await exports.default.fetch("https://ingest.test/v1/heartbeat?service=web", {
      method: "POST",
      headers: { authorization: "Bearer not_a_key" },
    });
    expect(res.status).toBe(401);
  });
});
