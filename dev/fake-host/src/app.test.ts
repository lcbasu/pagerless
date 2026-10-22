import { JsonStore, type Res } from "@pagerless/dev-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { DEFAULT_PROJECT_ID, HostState, initialState } from "./model.js";
import { type HostEvent, SIGNATURE_HEADER, sign, verify, WebhookSender } from "./webhooks.js";

const TOKEN = "t0ken";
const HOOK = { url: "http://hooks.test/fake-host", secret: "whsec_test" };

type Sent = { url: string; headers: Record<string, string>; body: string };

function setup(opts: { hookStatus?: number[] } = {}) {
  let n = 0;
  let clock = 1_000;
  const ids = { deployment: () => `dpl_${String(++n).padStart(4, "0")}`, event: () => `evt_${++n}` };
  const sent: Sent[] = [];
  const statuses = [...(opts.hookStatus ?? [])];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
    return new Response(null, { status: statuses.shift() ?? 200 });
  }) as unknown as typeof fetch;
  const store = new JsonStore(
    null,
    () => initialState(clock, ids, HOOK),
    (r) => HostState.parse(r),
  );
  const webhooks = new WebhookSender({ fetch: fakeFetch, now: () => clock, sleep: async () => {}, log: () => {} });
  const app = buildApp({ store, webhooks, tokens: [TOKEN], now: () => ++clock, ids, log: () => {} });
  const call = (method: string, path: string, body?: unknown, token: string | null = TOKEN): Promise<Res> => {
    const url = new URL(path, "http://localhost:3200");
    return app.handle({
      method,
      path: url.pathname,
      query: url.searchParams,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      rawBody: body === undefined ? "" : JSON.stringify(body),
      url: url.toString(),
    });
  };
  return { app, call, store, sent, webhooks };
}

type Dep = { id: string; label: string; live: boolean };
const deployments = async (t: ReturnType<typeof setup>) =>
  ((await t.call("GET", `/v1/projects/${DEFAULT_PROJECT_ID}/deployments`)).body as { deployments: Dep[] }).deployments;
const liveLabel = async (t: ReturnType<typeof setup>) => (await deployments(t)).find((d) => d.live)?.label;

describe("fake-host auth", () => {
  it("rejects missing and wrong bearer tokens like Vercel (403)", async () => {
    const t = setup();
    const missing = await t.call("GET", `/v1/projects/${DEFAULT_PROJECT_ID}/deployments`, undefined, null);
    expect(missing.status).toBe(403);
    expect(missing.body).toMatchObject({ error: { missingToken: true } });
    const wrong = await t.call("GET", `/v1/projects/${DEFAULT_PROJECT_ID}/deployments`, undefined, "nope");
    expect(wrong).toMatchObject({ status: 403, body: { error: { invalidToken: true } } });
  });

  it("leaves the control API open (local only) and never exposes `buggy` on the host API", async () => {
    const t = setup();
    expect((await t.call("POST", "/_control/deploy", { label: "v2", buggy: true }, null)).status).toBe(201);
    const deps = await deployments(t);
    expect(deps[0]).not.toHaveProperty("buggy");
    expect((await t.call("GET", "/_control/live", undefined, null)).body).toMatchObject({ label: "v2", buggy: true });
  });
});

describe("rollback semantics (Vercel Instant Rollback)", () => {
  let t: ReturnType<typeof setup>;
  let v1: string;
  beforeEach(async () => {
    t = setup();
    v1 = (await deployments(t))[0]?.id as string;
    await t.call("POST", "/_control/deploy", { label: "v2", buggy: true });
  });

  it("new deploys go live while auto-assign is on", async () => {
    expect(await liveLabel(t)).toBe("v2");
  });

  it("rollback points production at the older deployment and returns 201", async () => {
    const r = await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/rollback/${v1}?description=payments`);
    expect(r.status).toBe(201);
    expect(await liveLabel(t)).toBe("v1");
    expect((await t.call("GET", "/_control/live")).body).toMatchObject({ buggy: false });
  });

  it("after a rollback, new deploys stay off production until promoted", async () => {
    await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/rollback/${v1}`);
    const d = await t.call("POST", "/_control/deploy", { label: "v3" });
    expect(d.body).toMatchObject({ live: false });
    expect(await liveLabel(t)).toBe("v1");
    const v3 = (d.body as { deployment: { id: string } }).deployment.id;
    expect((await t.call("POST", `/v10/projects/${DEFAULT_PROJECT_ID}/promote/${v3}`)).status).toBe(201);
    expect(await liveLabel(t)).toBe("v3");
    await t.call("POST", "/_control/deploy", { label: "v4" });
    expect(await liveLabel(t)).toBe("v4");
  });

  it("refuses rollback to the live deployment and unknown ids", async () => {
    const live = (await deployments(t)).find((d) => d.live)?.id;
    expect((await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/rollback/${live}`)).status).toBe(400);
    expect((await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/rollback/dpl_missing`)).status).toBe(404);
    expect((await t.call("POST", "/v1/projects/prj_missing/rollback/x")).status).toBe(404);
  });

  it("accepts the project name as well as the id (idOrName)", async () => {
    expect((await t.call("POST", `/v1/projects/mayas-shop/rollback/${v1}`)).status).toBe(201);
  });

  it("lists in Vercel's /v6 shape and reports the production target in /v9", async () => {
    const r = await t.call("GET", `/v6/deployments?projectId=${DEFAULT_PROJECT_ID}&target=production&limit=1`);
    const body = r.body as { deployments: Array<{ uid: string; readyState: string; meta: { label: string } }> };
    expect(body.deployments).toHaveLength(1);
    expect(body.deployments[0]).toMatchObject({ readyState: "READY", meta: { label: "v2" } });
    await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/rollback/${v1}`);
    const p = await t.call("GET", `/v9/projects/${DEFAULT_PROJECT_ID}`);
    expect(p.body).toMatchObject({ targets: { production: { id: v1 } }, autoAssignCustomDomains: false });
  });
});

describe("redeploy and scale", () => {
  it("redeploying the live deployment makes a fresh copy that goes live (restart)", async () => {
    const t = setup();
    await t.call("POST", "/_control/deploy", { label: "v2", buggy: true });
    const r = await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/redeploy`, {});
    expect(r.status).toBe(201);
    const deps = await deployments(t);
    expect(deps).toHaveLength(3);
    expect(deps[0]).toMatchObject({ label: "v2", live: true });
    expect((await t.call("GET", "/_control/live")).body).toMatchObject({ buggy: true });
  });

  it("Vercel-style POST /v13/deployments {deploymentId} redeploys", async () => {
    const t = setup();
    const v1 = (await deployments(t))[0]?.id;
    const r = await t.call("POST", "/v13/deployments", { name: "mayas-shop", deploymentId: v1, target: "production" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ readyState: "READY", meta: { redeployOf: v1 } });
  });

  it("scales within (0, 10] and rejects the rest", async () => {
    const t = setup();
    const ok = await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/scale`, { factor: 2 });
    expect(ok).toMatchObject({ status: 200, body: { scaleFactor: 2 } });
    for (const factor of [0, -1, 11]) {
      expect((await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/scale`, { factor })).status).toBe(400);
    }
    expect((await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/scale`, { factor: "2" })).status).toBe(400);
  });
});

describe("deploy webhooks", () => {
  it("signs every event with x-vercel-signature = hex HMAC-SHA1 of the raw body", async () => {
    const t = setup();
    const v1 = (await deployments(t))[0]?.id;
    await t.call("POST", "/_control/deploy", { label: "v2", buggy: true });
    await t.call("POST", `/v1/projects/${DEFAULT_PROJECT_ID}/rollback/${v1}`);
    await t.webhooks.idle();
    const types = t.sent.map((s) => (JSON.parse(s.body) as HostEvent).type);
    expect(types).toEqual([
      "deployment.created",
      "deployment.succeeded",
      "deployment.promoted",
      "deployment.rollback",
      "deployment.promoted",
    ]);
    for (const s of t.sent) {
      expect(s.url).toBe(HOOK.url);
      const sig = s.headers[SIGNATURE_HEADER] as string;
      expect(sig).toMatch(/^[0-9a-f]{40}$/);
      expect(verify(HOOK.secret, s.body, sig)).toBe(true);
      expect(verify("wrong", s.body, sig)).toBe(false);
    }
    const rb = JSON.parse(t.sent[3]?.body ?? "{}") as HostEvent;
    expect(rb.payload).toMatchObject({ project: { id: DEFAULT_PROJECT_ID }, deployment: { id: v1 } });
  });

  it("matches a known HMAC-SHA1 vector", () => {
    // RFC 2202 test case 2.
    expect(sign("Jefe", "what do ya want for nothing?")).toBe("effcdf6ae5eb2fa2d27416d5f184df9c259a7c79");
  });

  it("retries 5xx then records a loud failure; does not retry 4xx", async () => {
    const t = setup({ hookStatus: [500, 502, 503, 504, 400] });
    await t.call("POST", "/_control/deploy", { label: "v2" });
    await t.webhooks.idle();
    const d = t.webhooks.deliveries;
    expect(d[0]).toMatchObject({ ok: false, attempts: 4, status: 504 });
    expect(d[1]).toMatchObject({ ok: false, attempts: 1, status: 400 });
    expect(d[2]).toMatchObject({ ok: true, attempts: 1 });
  });
});
