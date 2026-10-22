import { CliAuthorizeStart, CliCapabilities, CliTiming, CliTokenPoll, hashIngestKey } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { cliMayCall, drawUserCode, eventsUrlFor, snsEndpointFor } from "../src/routes/cli.js";
import { SoftAuthenticator } from "./authenticator.js";
import { API, email, harness, WEB } from "./harness.js";

type H = ReturnType<typeof harness>;

async function registerPasskey(h: H): Promise<SoftAuthenticator> {
  const auth = await SoftAuthenticator.create("localhost", WEB);
  const opts = (await (await h.req("POST", "/v1/auth/passkey/register/options", { json: {} })).json()) as {
    challenge: string;
    user: { id: string };
  };
  const res = await h.req("POST", "/v1/auth/passkey/register/verify", {
    json: { response: await auth.register(opts) },
  });
  expect(res.status).toBe(201);
  return auth;
}

/** The terminal: no cookies, no Origin. */
async function terminal(h: H, path: string, body?: unknown, token?: string): Promise<Response> {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  return h.app.request(
    `${API}${path}`,
    {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    h.env,
  );
}

async function start(h: H) {
  const r = await terminal(h, "/v1/cli/authorize", {
    client: { name: "pagerless-cli", version: "0.2.0" },
    host: "lokesh-mbp",
    repo: "proofsource",
  });
  expect(r.status).toBe(201);
  return CliAuthorizeStart.parse(await r.json());
}

async function poll(h: H, pollToken: string): Promise<CliTokenPoll> {
  const r = await terminal(h, "/v1/cli/token", { pollToken });
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  return CliTokenPoll.parse(await r.json());
}

/** Owner opens the page, gets passkey options for this code and signs them. */
async function allow(h: H, auth: SoftAuthenticator, code: string, o: { uv?: boolean } = {}) {
  const opts = (await (await h.req("POST", `/v1/cli/authorize/${code}/options`, { json: {} })).json()) as {
    challenge: string;
    allowCredentials: unknown[];
  };
  expect(opts.allowCredentials).toHaveLength(1);
  return h.req("POST", `/v1/cli/authorize/${code}/approve`, {
    json: { response: await auth.assert(opts.challenge, o) },
  });
}

describe("cli device sign-in", () => {
  it("start → owner sees the code → passkey Allow → CLI gets a one-hour token once", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const auth = await registerPasskey(h);
    const s = await start(h);
    expect(s.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    expect(s.verifyUrl).toBe(`${WEB}/connect?code=${s.userCode}`);
    expect(s.interval).toBe(CliTiming.pollIntervalS);

    expect(await poll(h, s.pollToken)).toEqual({ status: "pending" });

    const view = await (await h.req("GET", `/v1/cli/authorize/${s.userCode.toLowerCase()}`)).json();
    expect(view).toMatchObject({ userCode: s.userCode, host: "lokesh-mbp", repo: "proofsource", state: "pending" });

    expect((await allow(h, auth, s.userCode)).status).toBe(200);
    h.clock.t += CliTiming.pollIntervalS * 1000;
    const got = await poll(h, s.pollToken);
    if (got.status !== "approved") throw new Error(`expected approved, got ${got.status}`);
    expect(got.token).toMatch(/^plc_/);
    expect(got.expiresAt).toBe(h.clock.t + CliTiming.tokenTtlS * 1000);
    expect(got.account.id).toBe(me.accountId);

    // Exactly once.
    h.clock.t += CliTiming.pollIntervalS * 1000;
    expect(await poll(h, s.pollToken)).toEqual({ status: "used" });

    // The token works on the connect routes: make an app, mint its key.
    const created = await terminal(h, "/v1/projects", { name: "proofsource", host: null }, got.token);
    expect(created.status).toBe(201);
    const prj = ((await created.json()) as { project: { id: string } }).project.id;
    const key = await terminal(h, `/v1/projects/${prj}/keys`, {}, got.token);
    expect(key.status).toBe(201);
    const { key: raw } = (await key.json()) as { key: string };
    expect(await h.env.KEYS.get(await hashIngestKey(raw))).toContain(me.accountId);

    // …and nothing else.
    expect((await terminal(h, "/v1/people", undefined, got.token)).status).toBe(403);
    expect((await terminal(h, "/v1/tokens", { name: "x" }, got.token)).status).toBe(403);
    expect((await terminal(h, "/v1/me", undefined, got.token)).status).toBe(403);

    // It expires.
    h.clock.t += CliTiming.tokenTtlS * 1000;
    expect((await terminal(h, "/v1/projects", undefined, got.token)).status).toBe(401);
  });

  it("needs the passkey to verify the person (UV), and a second Allow is refused", async () => {
    const h = harness();
    await h.signIn(email());
    const auth = await registerPasskey(h);
    const s = await start(h);
    expect((await allow(h, auth, s.userCode, { uv: false })).status).toBe(403);
    expect(await poll(h, s.pollToken)).toEqual({ status: "pending" });
    expect((await allow(h, auth, s.userCode)).status).toBe(200);
    expect((await h.req("POST", `/v1/cli/authorize/${s.userCode}/options`, { json: {} })).status).toBe(409);
  });

  it("refuses Allow without a passkey on the account and says what to do", async () => {
    const h = harness();
    await h.signIn(email());
    const s = await start(h);
    const r = await h.req("POST", `/v1/cli/authorize/${s.userCode}/options`, { json: {} });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("passkey_required");
  });

  it("deny ends it; codes expire; polling too fast is told to slow down", async () => {
    const h = harness();
    await h.signIn(email());
    const a = await start(h);
    expect(await poll(h, a.pollToken)).toEqual({ status: "pending" });
    expect(await poll(h, a.pollToken)).toMatchObject({ status: "slow_down" });
    expect((await h.req("POST", `/v1/cli/authorize/${a.userCode}/deny`, { json: {} })).status).toBe(200);
    expect(await poll(h, a.pollToken)).toEqual({ status: "denied" });

    const b = await start(h);
    h.clock.t += CliTiming.codeTtlS * 1000 + 1;
    expect(await poll(h, b.pollToken)).toEqual({ status: "expired" });
    expect((await h.req("GET", `/v1/cli/authorize/${b.userCode}`)).status).toBe(404);
    expect(await poll(h, "plp_not-a-real-one")).toEqual({ status: "expired" });
  });

  it("approval pages need a signed-in person from our own site", async () => {
    const h = harness();
    const s = await start(h);
    expect((await h.req("GET", `/v1/cli/authorize/${s.userCode}`)).status).toBe(401);
    await h.signIn(email());
    const r = await h.req("POST", `/v1/cli/authorize/${s.userCode}/deny`, { json: {}, origin: "https://evil.example" });
    expect(r.status).toBe(403);
    expect((await h.req("GET", "/v1/cli/authorize/AEIO-0000")).status).toBe(400);
  });

  it("capabilities say what's not ready yet; the report reaches the setup screen", async () => {
    const h = harness();
    await h.signIn(email());
    const auth = await registerPasskey(h);
    const s = await start(h);
    await allow(h, auth, s.userCode);
    h.clock.t += 5_000;
    const got = await poll(h, s.pollToken);
    if (got.status !== "approved") throw new Error("not approved");
    const caps = CliCapabilities.parse(await (await terminal(h, "/v1/cli/capabilities", undefined, got.token)).json());
    expect(caps).toEqual({
      eventsUrl: `${API}/ingest/v1/events`,
      snsEndpoint: `${API}/ingest/v1/aws/sns`,
      awsRole: null,
    });

    const prj = (await (await terminal(h, "/v1/projects", { name: "proofsource" }, got.token)).json()) as {
      project: { id: string };
    };
    const report = {
      projectId: prj.project.id,
      units: [{ name: "api", runtime: "go", framework: "gin" }],
      services: 4,
      alarms: 117,
      jobs: 30,
    };
    expect((await terminal(h, "/v1/cli/report", report, got.token)).status).toBe(201);
    const seen = (await (await h.req("GET", "/v1/cli/report")).json()) as { report: Record<string, unknown> };
    expect(seen.report).toMatchObject({ ...report, repo: "proofsource" });
  });
});

describe("cli helpers", () => {
  it("draws codes only from the alphabet", () => {
    let i = 0;
    const code = drawUserCode((n) => new Uint8Array(n).map(() => (i++ * 37) % 256));
    expect(code).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/);
  });
  it("keeps the CLI token to the connect routes", () => {
    for (const p of [
      "/v1/projects",
      "/v1/projects/prj_1",
      "/v1/projects/prj_1/keys",
      "/v1/connections",
      "/v1/cli/report",
    ])
      expect(cliMayCall(p), p).toBe(true);
    for (const p of [
      "/v1/people",
      "/v1/tokens",
      "/v1/me",
      "/v1/projects/prj_1/other",
      "/v1/secrets/a/b",
      "/v1/cli/token",
    ])
      expect(cliMayCall(p), p).toBe(false);
  });
  it("names the events URL only when it isn't the package default", () => {
    expect(eventsUrlFor("https://app.pagerless.dev")).toBeNull();
    expect(eventsUrlFor("https://pl-prod-web.x.workers.dev")).toBe(
      "https://pl-prod-web.x.workers.dev/ingest/v1/events",
    );
  });
});
