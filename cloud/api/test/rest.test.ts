import { createHmac } from "node:crypto";
import {
  type Action,
  AlertSettingsView,
  type Channel,
  HomeView,
  hashIngestKey,
  IngestKeyRecord,
  MeView,
  PlanView,
  ProblemView,
  WeeklyView,
} from "@pagerless/schema";
import { describe, expect, it, vi } from "vitest";
import { depsFromEnv } from "../src/env.js";
import { twilioSignature, verifyTwilioSignature } from "../src/routes/twilio.js";
import { email, harness, WEB } from "./harness.js";

type H = ReturnType<typeof harness>;
type Json = Record<string, unknown>;
const json = async <T = Json>(r: Response) => (await r.json()) as T;

async function project(h: H, name = "Maya's Shop"): Promise<string> {
  const r = await h.req("POST", "/v1/projects", { json: { name } });
  expect(r.status).toBe(201);
  return (await json<{ project: { id: string } }>(r)).project.id;
}

describe("ingest keys", () => {
  it("creates a key once, stores only sha256(key) in KV as an IngestKeyRecord, and revokes it", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    const r = await h.req("POST", `/v1/projects/${prj}/keys`, { json: { label: "shop" } });
    expect(r.status).toBe(201);
    const created = await json<{ key: string; id: string; last4: string }>(r);
    expect(created.key).toMatch(/^pl_live_[0-9a-f]{32}$/);

    const stored = await h.env.KEYS.get(await hashIngestKey(created.key));
    expect(IngestKeyRecord.parse(JSON.parse(stored ?? "null"))).toEqual({
      accountId: me.accountId,
      projectId: prj,
      revoked: false,
      keyId: created.id,
    });
    expect(await h.env.KEYS.get(created.key)).toBeNull();

    const list = await json<{ keys: Array<Json> }>(await h.req("GET", `/v1/projects/${prj}/keys`));
    expect(list.keys).toEqual([expect.objectContaining({ id: created.id, last4: created.last4, revokedAt: null })]);
    expect(JSON.stringify(list)).not.toContain(created.key);

    const del = await h.req("DELETE", `/v1/projects/${prj}/keys/${created.id}`);
    expect(await json(del)).toEqual({ revoked: true, stopsWithinS: 60 });
    const after = JSON.parse((await h.env.KEYS.get(await hashIngestKey(created.key))) ?? "null");
    expect(after.revoked).toBe(true);
  });

  it("mints a client key for apps on people's devices", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    const r = await h.req("POST", `/v1/projects/${prj}/keys`, { json: { kind: "client" } });
    expect(r.status).toBe(201);
    const created = await json<{ key: string; id: string; kind: string }>(r);
    expect(created.key).toMatch(/^pl_pub_[0-9a-f]{32}$/);
    expect(created.kind).toBe("client");
    const stored = IngestKeyRecord.parse(
      JSON.parse((await h.env.KEYS.get(await hashIngestKey(created.key))) ?? "null"),
    );
    expect(stored).toEqual({
      accountId: me.accountId,
      projectId: prj,
      revoked: false,
      keyId: created.id,
      kind: "client",
    });

    expect((await h.req("POST", `/v1/projects/${prj}/keys`, { json: { kind: "admin" } })).status).toBe(400);
  });

  it("saves and removes a tool's signing secret on the key's record, never echoing it", async () => {
    const h = harness();
    await h.signIn(email());
    const prj = await project(h);
    const created = await json<{ key: string; id: string }>(
      await h.req("POST", `/v1/projects/${prj}/keys`, { json: {} }),
    );
    const path = `/v1/projects/${prj}/keys/${created.id}/hook-secrets`;
    const record = async () =>
      IngestKeyRecord.parse(JSON.parse((await h.env.KEYS.get(await hashIngestKey(created.key))) ?? "null"));

    const put = await h.req("PUT", `${path}/stripe`, { json: { secret: "whsec_abcdefgh" } });
    expect(put.status).toBe(200);
    const body = await put.text();
    expect(body).not.toContain("whsec_abcdefgh");
    expect(JSON.parse(body)).toMatchObject({ source: "stripe", saved: true });
    await h.req("PUT", `${path}/sentry`, { json: { secret: "sentry-secret-1" } });
    expect((await record()).hookSecrets).toEqual({ stripe: "whsec_abcdefgh", sentry: "sentry-secret-1" });

    expect((await h.req("DELETE", `${path}/stripe`)).status).toBe(200);
    expect((await record()).hookSecrets).toEqual({ sentry: "sentry-secret-1" });
    await h.req("DELETE", `${path}/sentry`);
    expect((await record()).hookSecrets).toBeUndefined();

    expect((await h.req("PUT", `${path}/nagios`, { json: { secret: "12345678" } })).status).toBe(404);
    expect((await h.req("PUT", `${path}/stripe`, { json: { secret: "short" } })).status).toBe(400);
    expect(
      (
        await h.req("PUT", `/v1/projects/prj_other/keys/${created.id}/hook-secrets/stripe`, {
          json: { secret: "12345678" },
        })
      ).status,
    ).toBe(404);
    await h.req("DELETE", `/v1/projects/${prj}/keys/${created.id}`);
    expect((await h.req("PUT", `${path}/stripe`, { json: { secret: "whsec_abcdefgh" } })).status).toBe(409);
  });

  it("is owner-only and checks the project belongs to the account", async () => {
    const h = harness();
    await h.signIn(email());
    expect((await h.req("POST", "/v1/projects/prj_nope/keys", { json: {} })).status).toBe(404);
  });

  it("enforces the free plan's 3 apps", async () => {
    const h = harness();
    await h.signIn(email());
    for (const n of ["a", "b", "c"]) await project(h, n);
    const r = await h.req("POST", "/v1/projects", { json: { name: "d" } });
    expect(r.status).toBe(402);
    expect((await json<{ error: { code: string } }>(r)).error.code).toBe("plan_limit");
  });

  it("reports an app online once its SDK heartbeats", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    expect(await json(await h.req("GET", `/v1/projects/${prj}/status`))).toEqual({
      online: false,
      service: null,
      found: [],
      upDays: null,
    });
    const beat = {
      projectId: prj,
      service: "mayas-shop",
      env: "production",
      lastAt: h.clock.t - 1000,
      firstAt: h.clock.t - 3 * 86_400_000,
      armed: true,
      droppedTotal: 0,
      online: true,
      upSince: h.clock.t - 3 * 86_400_000,
      upDays: 3,
    };
    me.acc.beats = [beat];
    me.acc.stats = { fromMs: 0, toMs: 1, problems: 0, fixedByHelper: 0, told: 0, neededYou: 0, humanSeconds: 0 };
    expect(await json(await h.req("GET", `/v1/projects/${prj}/status`))).toEqual({
      online: true,
      service: "mayas-shop",
      found: ["mayas-shop"],
      upDays: 3,
    });
    const list = await json<{ projects: Array<{ state: string; since: number }> }>(await h.req("GET", "/v1/projects"));
    expect(list.projects[0]).toMatchObject({ state: "up", since: beat.upSince });
    expect(HomeView.parse(await json(await h.req("GET", "/v1/home"))).upDays).toBe(3);
    // AccountDO decides "online" with its own silence window; the api just reports it.
    me.acc.beats = [{ ...beat, online: false, upSince: null, upDays: null }];
    const later = await json<{ projects: Array<{ state: string }> }>(await h.req("GET", "/v1/projects"));
    expect(later.projects[0]?.state).toBe("down");
    expect(HomeView.parse(await json(await h.req("GET", "/v1/home"))).upDays).toBe(0);
  });

  it("lists, edits and removes an app's scheduled-job check-ins", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    expect(await json(await h.req("GET", `/v1/projects/${prj}/checkins`))).toEqual({ checkins: [] });
    const bad = await h.req("PUT", `/v1/projects/${prj}/checkins/backup`, { json: { cron: "nope" } });
    expect(bad.status).toBe(400);
    const both = await h.req("PUT", `/v1/projects/${prj}/checkins/backup`, {
      json: { cron: "@daily", expectEverySeconds: 3600 },
    });
    expect(both.status).toBe(400);
    const ok = await h.req("PUT", `/v1/projects/${prj}/checkins/Backup`, {
      json: { name: "Nightly backup", cron: "30 3 * * *", level: "wake" },
    });
    expect(ok.status).toBe(200);
    expect((await json<{ checkin: { slug: string } }>(ok)).checkin.slug).toBe("backup");
    const list = await json<{ checkins: Array<{ name: string }> }>(await h.req("GET", `/v1/projects/${prj}/checkins`));
    expect(list.checkins.map((x) => x.name)).toEqual(["Nightly backup"]);
    expect(me.acc.checkIns[0]).toMatchObject({ cron: "30 3 * * *", level: "wake" });
    expect((await h.req("DELETE", `/v1/projects/${prj}/checkins/backup`)).status).toBe(200);
    expect((await h.req("DELETE", `/v1/projects/${prj}/checkins/backup`)).status).toBe(404);
    expect((await h.req("GET", "/v1/projects/prj_nope/checkins")).status).toBe(404);
  });

  it("setup/connect makes the first app and a key in one step", async () => {
    const h = harness();
    await h.signIn(email());
    const r = await json<{ project: { id: string; state: string }; key: string }>(
      await h.req("POST", "/v1/setup/connect", { json: {} }),
    );
    expect(r.key).toMatch(/^pl_live_/);
    expect(r.project.state).toBe("waiting");
    const again = await json<{ project: { id: string } }>(await h.req("POST", "/v1/setup/connect", { json: {} }));
    expect(again.project.id).toBe(r.project.id);
  });
});

describe("Twilio callbacks", () => {
  const TOKEN = "fake-twilio-dev-token";
  const SID = "AC00000000000000000000000000000001";

  it("signs exactly like Twilio's reference algorithm (node:crypto)", async () => {
    const url = "https://api.example.com/v1/hooks/twilio/gather?a=acc_1&p=prb_1&c=chn_1";
    const params = new URLSearchParams({ Digits: "1", CallSid: "CA1", AccountSid: SID, From: "+1415", To: "+1416" });
    let data = url;
    for (const k of [...params.keys()].sort()) data += k + (params.get(k) ?? "");
    const want = createHmac("sha1", TOKEN).update(data).digest("base64");
    expect(await twilioSignature(TOKEN, url, params)).toBe(want);
    expect(await verifyTwilioSignature(TOKEN, want, url, params)).toBe(true);
    expect(await verifyTwilioSignature("other-token", want, url, params)).toBe(false);
  });

  async function callSetup(h: H) {
    const me = await h.signIn(email());
    const r = await h.req("POST", "/v1/channels", {
      json: {
        kind: "call",
        personId: me.personId,
        config: { accountSid: SID, authToken: TOKEN, from: "+14155550100" },
        levels: ["wake"],
      },
    });
    const channel = (await json<{ channel: Channel }>(r)).channel;
    me.acc.addProblem({ id: "prb_pay", title: "Payments stopped working" });
    h.jar.clear(); // Twilio sends no cookies.
    return { me, channel };
  }

  async function post(h: H, path: string, params: URLSearchParams, token: string) {
    const url = `http://localhost:8787${path}`;
    return h.req("POST", path, {
      origin: null,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": await twilioSignature(token, url, params),
      },
      form: Object.fromEntries(params),
    });
  }

  it("stores the auth token in AccountDO, keeping only its reference in the channel", async () => {
    const h = harness();
    const { me, channel } = await callSetup(h);
    expect(channel.config.authToken).toBe(`secret:call_auth_token:${channel.id}`);
    expect(me.acc.secrets.get(channel.config.authToken ?? "")).toBe(TOKEN);
    expect(JSON.stringify(await json(await h.req("GET", "/v1/channels")))).not.toContain(TOKEN);
  });

  it("acks on digit 1 when the signature verifies with the customer's token", async () => {
    const h = harness();
    const { me, channel } = await callSetup(h);
    const path = `/v1/hooks/twilio/gather?a=${me.accountId}&p=prb_pay&c=${channel.id}&x=act_1`;
    const res = await post(h, path, new URLSearchParams({ Digits: "1", AccountSid: SID, CallSid: "CA1" }), TOKEN);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/xml");
    expect(await res.text()).toContain("<Say>Got it.");
    expect(me.acc.acks).toEqual([{ problemId: "prb_pay", personId: me.personId }]);
  });

  it("refuses a wrong signature, another Twilio account, and does not ack other digits", async () => {
    const h = harness();
    const { me, channel } = await callSetup(h);
    const path = `/v1/hooks/twilio/gather?a=${me.accountId}&p=prb_pay&c=${channel.id}`;
    const p = new URLSearchParams({ Digits: "1", AccountSid: SID });
    expect((await post(h, path, p, "not-the-token")).status).toBe(403);
    const other = new URLSearchParams({ Digits: "1", AccountSid: "AC99999999999999999999999999999999" });
    expect((await post(h, path, other, TOKEN)).status).toBe(403);
    expect((await post(h, path, new URLSearchParams({ Digits: "2", AccountSid: SID }), TOKEN)).status).toBe(200);
    expect(me.acc.acks).toEqual([]);
  });

  it("records call status in the audit log", async () => {
    const h = harness();
    const { me, channel } = await callSetup(h);
    const path = `/v1/hooks/twilio/status?a=${me.accountId}&p=prb_pay&c=${channel.id}`;
    const p = new URLSearchParams({ CallStatus: "no-answer", AccountSid: SID, CallDuration: "0" });
    expect((await post(h, path, p, TOKEN)).status).toBe(204);
    expect(me.acc.auditLog.at(-1)).toMatchObject({
      actor: "twilio",
      kind: "call.status",
      data: { status: "no-answer" },
    });
  });
});

describe("rules, people, channels, webhooks", () => {
  it("never lets a rule turn on changing saved data", async () => {
    const h = harness();
    await h.signIn(email());
    const r = await h.req("PUT", "/v1/rules", { json: { rule: { kind: "data_change", mode: "alone" } } });
    expect(r.status).toBe(400);
    const ok = await h.req("PUT", "/v1/rules", { json: { kind: "restart", mode: "alone" } });
    expect(ok.status).toBe(200);
    const preset = await json<{ rules: unknown[] }>(
      await h.req("POST", "/v1/rules/preset", { json: { preset: "careful" } }),
    );
    expect(preset.rules.length).toBeGreaterThan(0);
  });

  it("invites Sam, who joins Maya's account when he signs in (and brings no account of his own)", async () => {
    const h = harness();
    const maya = await h.signIn(email("maya"));
    const samEmail = email("sam");
    const r = await h.req("POST", "/v1/people/invite", { json: { name: "Sam", email: samEmail, order: 1 } });
    expect(r.status).toBe(201);
    expect(await json(r)).toMatchObject({ invited: true, emailSent: true, person: { role: "member", order: 1 } });
    expect(h.deliver.sent.at(-1)?.person.email).toBe(samEmail);

    h.jar.clear();
    const sam = await h.signIn(samEmail);
    expect(sam.accountId).toBe(maya.accountId);
    const me = await json<{ accounts: unknown[] }>(await h.req("GET", "/v1/me"));
    expect(me.accounts).toHaveLength(1);
    // Members can't change rules.
    expect((await h.req("POST", "/v1/rules/preset", { json: { preset: "handsoff" } })).status).toBe(403);
  });

  it("Free covers you and one backup: a third person is refused in plain words (D-12)", async () => {
    const h = harness();
    await h.signIn(email("maya"));
    const sam = await h.req("POST", "/v1/people/invite", { json: { name: "Sam", email: email("sam"), order: 1 } });
    expect(sam.status).toBe(201);
    expect(PlanView.parse(await json(await h.req("GET", "/v1/plan"))).people).toEqual({ used: 2, limit: 2 });

    const sent = h.deliver.sent.length;
    const lee = await h.req("POST", "/v1/people/invite", { json: { name: "Lee", email: email("lee"), order: 2 } });
    expect(lee.status).toBe(402);
    expect((await json<{ error: { code: string; message: string } }>(lee)).error).toMatchObject({
      code: "plan_limit",
      message: "Free covers you and one backup. Upgrade to add more people.",
    });
    // Nothing was added or emailed.
    expect(h.deliver.sent.length).toBe(sent);
    const direct = await h.req("POST", "/v1/people", { json: { name: "Lee", email: email("lee"), order: 2 } });
    expect(direct.status).toBe(402);
    expect(PlanView.parse(await json(await h.req("GET", "/v1/plan"))).people.used).toBe(2);
  });

  it("returns a webhook signing secret once and stores only its reference", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const r = await json<{ webhook: Channel; secret: string }>(
      await h.req("POST", "/v1/webhooks", { json: { url: "https://hooks.example.com/pagerless" } }),
    );
    expect(r.secret).toMatch(/^whsec_/);
    expect(r.webhook.config.secret).toBe(`secret:webhook_secret:${r.webhook.id}`);
    expect(me.acc.secrets.get(r.webhook.config.secret ?? "")).toBe(r.secret);
    const list = await h.req("GET", "/v1/webhooks");
    expect(JSON.stringify(await json(list))).not.toContain(r.secret);
    expect((await h.req("POST", "/v1/webhooks", { json: { url: "http://example.com/x" } })).status).toBe(400);
  });

  it("tests a channel through DELIVER with the account id and records the result", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const ch = await json<{ channel: Channel }>(
      await h.req("POST", "/v1/channels", {
        json: { kind: "email", personId: me.personId, config: { to: "maya@example.com" }, levels: ["tell"] },
      }),
    );
    const r = await json<{ ok: boolean; at: number; channel: Channel }>(
      await h.req("POST", `/v1/channels/${ch.channel.id}/test`, { json: {} }),
    );
    expect(r).toMatchObject({ ok: true, at: 1_234, channel: { lastTestOk: true, lastTestAt: 1_234 } });
    expect(h.deliver.tests[0]?.accountId).toBe(me.accountId);
  });

  it("registers a phone's push channel once per device token", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const body = { token: "ab".repeat(32), apnsEnv: "sandbox", bundleId: "dev.pagerless.app", critical: true };
    expect((await h.req("POST", "/v1/channels/push-ios", { json: body })).status).toBe(201);
    expect((await h.req("POST", "/v1/channels/push-ios", { json: body })).status).toBe(200);
    expect(me.acc.channelList).toEqual([
      expect.objectContaining({
        kind: "push_ios",
        personId: me.personId,
        config: expect.objectContaining({ criticalAlerts: "true" }),
      }),
    ]);
  });

  it("stores secrets for the seed and returns only the reference", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const r = await h.req("PUT", "/v1/secrets/twilio_auth_token/dev", { json: { value: "tok" } });
    expect(await json(r)).toEqual({ ref: "secret:twilio_auth_token:dev" });
    expect(me.acc.secrets.get("secret:twilio_auth_token:dev")).toBe("tok");
  });
});

describe("dashboard views (apps/web shapes)", () => {
  it("serves Me, Plan, Weekly and Home in the shared view shapes", async () => {
    const h = harness();
    const me = await h.signIn(email());
    me.acc.stats = { fromMs: 0, toMs: 1, problems: 3, fixedByHelper: 2, told: 1, neededYou: 1, humanSeconds: 9 };
    me.acc.addProblem({ id: "prb_1", title: "Order emails stuck", state: "resolved", lastSeenAt: h.clock.t });

    expect(MeView.parse(await json(await h.req("GET", "/v1/me"))).hasPasskey).toBe(false);
    expect(PlanView.parse(await json(await h.req("GET", "/v1/plan")))).toMatchObject({
      plan: "free",
      people: { used: 1, limit: 2 },
    });
    expect(WeeklyView.parse(await json(await h.req("GET", "/v1/reports/weekly")))).toEqual({
      fixed: 2,
      needed: 1,
      resolved: 2,
      fixedByHelper: 2,
      neededYou: 1,
      secondsSpent: 9,
    });
    const home = HomeView.parse(await json(await h.req("GET", "/v1/home")));
    expect(home.stats).toEqual({ fixed: 2, told: 1, needed: 1, resolved: 2, fixedByHelper: 2, neededYou: 1 });
    expect(home.feed[0]).toMatchObject({ id: "prb_1", kind: "fixed" });
    expect((await h.req("POST", "/v1/plan/checkout", { json: {} })).status).toBe(501);
  });

  it("names every count explicitly: resolved, fixedByHelper, neededYou (bug #18)", async () => {
    // Regression (walkthrough, 22 Oct): web said "fixed by your helper 0" and iOS "FIXED 4 TODAY"
    // for the same week, because each read a different number as "fixed".
    const h = harness();
    const me = await h.signIn(email());
    me.acc.stats = { fromMs: 0, toMs: 1, problems: 6, fixedByHelper: 1, told: 0, neededYou: 4, humanSeconds: 30 };
    const t = h.clock.t;
    // Four resolved this week (one alone, three after a yes), one older resolved, one still open.
    for (const [id, openedAt] of [
      ["prb_a", t - 1_000],
      ["prb_b", t - 2_000],
      ["prb_c", t - 3_000],
      ["prb_d", t - 3 * 86_400_000],
      ["prb_old", t - 9 * 86_400_000],
    ] as const) {
      me.acc.addProblem({ id, state: "resolved", openedAt, lastSeenAt: openedAt });
    }
    me.acc.addProblem({ id: "prb_open", state: "acked", openedAt: t - 500, lastSeenAt: t - 500 });

    const weekly = WeeklyView.parse(await json(await h.req("GET", "/v1/reports/weekly")));
    expect(weekly).toMatchObject({ resolved: 4, fixedByHelper: 1, neededYou: 4, fixed: 1, needed: 4 });
    const home = HomeView.parse(await json(await h.req("GET", "/v1/home")));
    expect(home.stats).toEqual({ fixed: 1, told: 0, needed: 4, resolved: 4, fixedByHelper: 1, neededYou: 4 });
    // The fake's weekStats ignores the window, so today's helper/needed counts equal the week's;
    // today's resolved count comes from the problems opened since UTC midnight (the harness clock is 08:00 UTC).
    expect(t % 86_400_000).toBe(8 * 3_600_000);
    expect(home.today).toEqual({ resolved: 3, fixedByHelper: 1, neededYou: 4 });
  });

  it("a fix someone said yes to shows as 'needed you' in the feed, not 'fixed' (bug #18)", async () => {
    const h = harness();
    const me = await h.signIn(email());
    me.acc.stats = { fromMs: 0, toMs: 1, problems: 2, fixedByHelper: 1, told: 0, neededYou: 1, humanSeconds: 9 };
    const t = h.clock.t;
    me.acc.addProblem({ id: "prb_yes", state: "resolved", lastSeenAt: t - 1 });
    me.acc.addProblem({ id: "prb_alone", state: "resolved", lastSeenAt: t - 2 });
    const base = {
      kind: "undo_update",
      title: "Undo the 3:08 update",
      params: {},
      target: null,
      proposedBy: "helper",
      policy: "ask",
      state: "done",
      reversible: true,
      result: null,
      createdAt: 1,
      updatedAt: 1,
    } as const;
    me.acc.actions.set("act_yes", {
      ...base,
      id: "act_yes",
      problemId: "prb_yes",
      approval: { personId: me.personId, at: t - 5, method: "passkey" },
    });
    me.acc.actions.set("act_alone", { ...base, id: "act_alone", problemId: "prb_alone", approval: null });
    const home = HomeView.parse(await json(await h.req("GET", "/v1/home")));
    expect(home.feed.map((f) => [f.id, f.kind])).toEqual([
      ["prb_yes", "needed"],
      ["prb_alone", "fixed"],
    ]);
  });

  it("uses firstHumanAt from AccountDO for the feed and passes it through on problems (#18)", async () => {
    const h = harness();
    const me = await h.signIn(email());
    me.acc.stats = { fromMs: 0, toMs: 1, problems: 2, fixedByHelper: 1, told: 0, neededYou: 1, humanSeconds: 9 };
    const t = h.clock.t;
    me.acc.addProblem({ id: "prb_yes", state: "resolved", lastSeenAt: t - 1, firstHumanAt: t - 10 });
    me.acc.addProblem({ id: "prb_alone", state: "resolved", lastSeenAt: t - 2, firstHumanAt: null });
    let actionReads = 0;
    const listActions = me.acc.listActions.bind(me.acc);
    me.acc.listActions = async (id: string) => {
      actionReads++;
      return listActions(id);
    };
    const home = HomeView.parse(await json(await h.req("GET", "/v1/home")));
    expect(home.feed.map((f) => [f.id, f.kind])).toEqual([
      ["prb_yes", "needed"],
      ["prb_alone", "fixed"],
    ]);
    expect(actionReads).toBe(0);
    const list = (await json(await h.req("GET", "/v1/problems?state=resolved"))) as {
      problems: Array<{ id: string; firstHumanAt: number | null }>;
    };
    expect(list.problems.find((p) => p.id === "prb_yes")?.firstHumanAt).toBe(t - 10);
  });

  it("serves a ProblemView with actions, timeline and pagedAt, and 'I'll handle it' rejects + acks", async () => {
    const h = harness();
    const me = await h.signIn(email());
    me.acc.addProblem({ id: "prb_pay", title: "Payments stopped working" });
    const proposed = await json<{ action: Action }>(
      await h.req("POST", "/v1/problems/prb_pay/actions", {
        json: { kind: "undo_update", title: "Undo the 3:08 update", reversible: true },
      }),
    );
    me.acc.addProblem({ id: "prb_other" });
    await me.acc.proposeAction({ ...proposed.action, problemId: "prb_other", proposedBy: "human" });
    await me.acc.recordDelivery("prb_pay", { personId: me.personId, channelKind: "push_ios", ok: false, at: 5 });
    await me.acc.recordDelivery("prb_pay", { personId: me.personId, channelKind: "call", ok: true, at: 7 });
    // The audit log is never scanned for the view any more.
    const auditSpy = vi.spyOn(me.acc, "audit");

    const view = ProblemView.parse(await json(await h.req("GET", "/v1/problems/prb_pay")));
    expect(view.actions.map((a) => a.id)).toEqual([proposed.action.id]);
    expect(view.timeline.map((t) => t.text)).toEqual([
      "Fix proposed: Undo the 3:08 update",
      `Couldn't reach ${me.personId} by push_ios`,
      `Paged ${me.personId} by call`,
    ]);
    expect(view.pagedAt).toBe(7);
    expect(view.appName).toBe("Your app");
    const tl = await json<{ timeline: unknown[] }>(await h.req("GET", "/v1/problems/prb_pay/timeline?limit=2"));
    expect(tl.timeline).toHaveLength(2);

    const handle = vi.spyOn(me.acc, "handleProblem");
    const handled = await json<{ problem: { state: string; ackedBy: string }; actions: Action[] }>(
      await h.req("POST", "/v1/problems/prb_pay/handle", { json: {} }),
    );
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledWith("prb_pay", me.personId);
    expect(handled.actions.map((a) => [a.id, a.state])).toEqual([[proposed.action.id, "rejected"]]);
    expect(handled.problem).toMatchObject({ state: "acked", ackedBy: me.personId });
    expect(auditSpy).not.toHaveBeenCalled();
    expect((await h.req("GET", "/v1/problems/prb_nope")).status).toBe(404);
  });

  it("stores alert settings: quiet hours, wake-for and the morning summary", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const first = AlertSettingsView.parse(await json(await h.req("GET", "/v1/alerts")));
    expect(first).toEqual({
      wakeFor: ["Payments down", "App down", "App keeps crashing", "Server errors"],
      quietHours: null,
      summary: null,
    });
    const put = await h.req("PUT", "/v1/alerts", {
      json: {
        wakeFor: [...first.wakeFor, "Signups broken"],
        quietHours: { from: "22:00", to: "07:00", tz: "Europe/London" },
        summary: { at: "08:30", where: "email" },
      },
    });
    expect(put.status).toBe(200);
    expect(me.acc.alertSettings).toEqual({
      wakeFor: [...first.wakeFor, "Signups broken"],
      quietHours: { start: "22:00", end: "07:00", tz: "Europe/London" },
      morningSummary: { at: "08:30", channelKind: "email" },
    });
    const again = AlertSettingsView.parse(await json(await h.req("GET", "/v1/alerts")));
    expect(again.quietHours).toEqual({ from: "22:00", to: "07:00", tz: "Europe/London" });
    expect(again.summary).toEqual({ at: "08:30", where: "email" });
    const bad = await h.req("PUT", "/v1/alerts", {
      json: { wakeFor: [], quietHours: { from: "25:00", to: "07:00", tz: "UTC" }, summary: null },
    });
    expect(bad.status).toBe(400);
  });
});

describe("problem detail", () => {
  it("B3: after the helper's fix fails and people are paged, the problem says it needs you", async () => {
    // Walkthrough, 22 Oct: the screen still read "the helper is watching / nothing needs you".
    const h = harness();
    const me = await h.signIn(email());
    me.acc.addProblem({ id: "prb_pay", title: "Payments stopped working" });
    const view = async () => json<{ needsYou: boolean }>(await h.req("GET", "/v1/problems/prb_pay"));
    expect((await view()).needsYou).toBe(false); // the helper is still on it
    me.acc.actions.set("act_1", {
      id: "act_1",
      problemId: "prb_pay",
      kind: "undo_update",
      title: "Undo the 10:29 update",
      params: {},
      target: null,
      proposedBy: "helper",
      policy: "alone",
      state: "failed",
      reversible: true,
      approval: null,
      result: { ok: false, detail: "There is no earlier update to go back to." },
      createdAt: 1,
      updatedAt: 1,
    });
    expect((await view()).needsYou).toBe(true);
  });
});

describe("account settings", () => {
  it("the owner sets the account time zone; typos are refused; members can't change it", async () => {
    const h = harness();
    const maya = await h.signIn(email("maya"));
    expect(await json(await h.req("GET", "/v1/settings"))).toEqual({ timeZone: null });
    const put = await h.req("PUT", "/v1/settings", { json: { timeZone: "Asia/Kolkata" } });
    expect(put.status).toBe(200);
    expect(await json(put)).toEqual({ timeZone: "Asia/Kolkata" });
    expect(maya.acc.timeZone).toBe("Asia/Kolkata");
    expect(await json(await h.req("GET", "/v1/settings"))).toEqual({ timeZone: "Asia/Kolkata" });
    expect((await h.req("PUT", "/v1/settings", { json: { timeZone: "Asia/Kolkatta" } })).status).toBe(400);
    expect((await h.req("PUT", "/v1/settings", { json: {} })).status).toBe(400);
    expect(maya.acc.timeZone).toBe("Asia/Kolkata");

    const samEmail = email("sam");
    await h.req("POST", "/v1/people/invite", { json: { name: "Sam", email: samEmail, order: 1 } });
    h.jar.clear();
    await h.signIn(samEmail);
    expect((await h.req("PUT", "/v1/settings", { json: { timeZone: "UTC" } })).status).toBe(403);
    expect(maya.acc.timeZone).toBe("Asia/Kolkata");
  });
});

describe("agent tokens and MCP", () => {
  async function token(h: H): Promise<{ token: string; id: string }> {
    const r = await h.req("POST", "/v1/tokens", { json: { name: "Claude Code" } });
    expect(r.status).toBe(201);
    return json(r);
  }
  const rpc = (method: string, id = 1) => ({ jsonrpc: "2.0", id, method, params: {} });
  const mcpHeaders = (t?: string) => ({
    accept: "application/json, text/event-stream",
    // Workers always set Host; app.request does not.
    host: "localhost:8787",
    ...(t ? { authorization: `Bearer ${t}` } : {}),
  });

  it("lists the MCP tools for a valid token and refuses missing or revoked tokens", async () => {
    const h = harness();
    await h.signIn(email());
    const t = await token(h);
    h.jar.clear();
    const ok = await h.req("POST", "/mcp", { json: rpc("tools/list"), headers: mcpHeaders(t.token), origin: null });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(await ok.text()).toContain("problem_list");

    expect((await h.req("POST", "/mcp", { json: rpc("tools/list"), headers: mcpHeaders(), origin: null })).status).toBe(
      401,
    );
    await h.signIn(email());
    // A different account's owner can't revoke it.
    expect((await h.req("DELETE", `/v1/tokens/${t.id}`)).status).toBe(404);
  });

  it("revokes a token", async () => {
    const h = harness();
    await h.signIn(email());
    const t = await token(h);
    expect(JSON.stringify(await json(await h.req("GET", "/v1/tokens")))).not.toContain(t.token);
    expect((await h.req("DELETE", `/v1/tokens/${t.id}`)).status).toBe(200);
    h.jar.clear();
    const r = await h.req("POST", "/mcp", { json: rpc("tools/list"), headers: mcpHeaders(t.token), origin: null });
    expect(r.status).toBe(401);
  });

  it("rate-limits per token", async () => {
    const calls: string[] = [];
    const h = harness({
      mcpLimiter: {
        limit: async ({ key }) => {
          calls.push(key);
          return { success: calls.length <= 1 };
        },
      },
    });
    await h.signIn(email());
    const t = await token(h);
    h.jar.clear();
    const send = () => h.req("POST", "/mcp", { json: rpc("tools/list"), headers: mcpHeaders(t.token), origin: null });
    expect((await send()).status).toBe(200);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(calls).toEqual([t.id, t.id]);
  });

  it("GET /v1/audit/verify: checks the session account's chain; people only, not tokens or strangers", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const ok = await h.req("GET", "/v1/audit/verify");
    expect(ok.status).toBe(200);
    expect(await json(ok)).toEqual({ ok: true, brokenAt: null });

    me.acc.verifyAudit = async () => ({ ok: false, brokenAt: 42 });
    expect(await json(await h.req("GET", "/v1/audit/verify"))).toEqual({ ok: false, brokenAt: 42 });

    const t = await token(h);
    h.jar.clear();
    expect((await h.req("GET", "/v1/audit/verify")).status).toBe(401);
    const auth = { authorization: `Bearer ${t.token}` };
    expect((await h.req("GET", "/v1/audit/verify", { headers: auth, origin: null })).status).toBe(403);
  });

  it("lets an agent read problems and propose, but not change rules", async () => {
    const h = harness();
    const me = await h.signIn(email());
    me.acc.addProblem({ id: "prb_pay", title: "Payments stopped working" });
    const t = await token(h);
    h.jar.clear();
    const auth = { authorization: `Bearer ${t.token}` };
    expect((await h.req("GET", "/v1/problems", { headers: auth })).status).toBe(200);
    const p = await h.req("POST", "/v1/problems/prb_pay/actions", {
      headers: auth,
      origin: null,
      json: { kind: "restart", title: "Restart the email sender", reversible: true },
    });
    expect(p.status).toBe(201);
    expect((await json<{ action: Action }>(p)).action.proposedBy).toBe("agent");
    expect(
      (await h.req("POST", "/v1/rules/preset", { headers: auth, origin: null, json: { preset: "handsoff" } })).status,
    ).toBe(403);
  });
});

describe("questions from agents", () => {
  it("lets a person answer yes or no", async () => {
    const h = harness();
    const me = await h.signIn(email());
    me.acc.addProblem({ id: "prb_pay", title: "Payments stopped working" });
    const q = await me.acc.askHuman({
      problemId: "prb_pay",
      question: "Email the 37 customers?",
      actor: "agent:tok_1",
    });
    const r = await h.req("POST", `/v1/questions/${q.id}/answer`, { json: { answer: "yes" } });
    expect(r.status).toBe(200);
    expect((await json<{ question: { answer: string; answeredBy: string } }>(r)).question).toMatchObject({
      answer: "yes",
      answeredBy: me.personId,
    });
  });
});

describe("host connections and deploy webhooks", () => {
  it("connects a host, returns its webhook once, and turns signed deploy events into deploy events", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    const r = await h.req("POST", "/v1/connections", {
      json: {
        projectId: prj,
        hostId: "fake-host",
        resource: "prj_shop",
        accessToken: "fh_token",
        baseUrl: "http://localhost:3200",
      },
    });
    expect(r.status).toBe(201);
    const conn = await json<{ id: string; webhook: { url: string; secret: string } }>(r);
    expect(conn.webhook.url).toBe(`http://localhost:8787/v1/hooks/hosts/${conn.id}`);
    expect(me.acc.secrets.get(`secret:host_access_token:${conn.id}`)).toBe("fh_token");
    expect(me.acc.connections).toEqual([
      expect.objectContaining({
        id: conn.id,
        projectId: prj,
        hostId: "fake-host",
        secretRef: `secret:host_access_token:${conn.id}`,
      }),
    ]);
    expect(await me.acc.connectionAccessToken(conn.id)).toBe("fh_token");

    const body = JSON.stringify({
      id: "evt_123456",
      type: "deployment.succeeded",
      createdAt: 1_700_000_000_000,
      region: "dev1",
      payload: { project: { id: "prj_shop" }, id: "dpl_v2", name: "mayas-shop", meta: { label: "v2" } },
    });
    const sig = createHmac("sha1", conn.webhook.secret).update(body).digest("hex");
    h.jar.clear();
    const bad = await h.req("POST", `/v1/hooks/hosts/${conn.id}`, {
      origin: null,
      headers: { "content-type": "application/json", "x-vercel-signature": "00" },
      json: JSON.parse(body),
    });
    expect(bad.status).toBe(403);
    const ok = await h.app.request(
      `http://localhost:8787/v1/hooks/hosts/${conn.id}`,
      { method: "POST", headers: { "content-type": "application/json", "x-vercel-signature": sig }, body },
      h.env,
    );
    expect(ok.status).toBe(202);
    expect(me.acc.ingested).toEqual([
      expect.objectContaining({
        accountId: me.accountId,
        projectId: prj,
        event: expect.objectContaining({ type: "deploy", release: "dpl_v2", service: "mayas-shop" }),
      }),
    ]);
  });

  it("is idempotent per (app, host, resource): reconnecting rotates the token and webhook secret, keeps one", async () => {
    const h = harness();
    const me = await h.signIn(email());
    const prj = await project(h);
    const connect = (accessToken: string, resource = "prj_shop") =>
      h.req("POST", "/v1/connections", {
        json: { projectId: prj, hostId: "fake-host", resource, accessToken, baseUrl: "http://localhost:3200" },
      });
    const first = await connect("fh_token_1");
    expect(first.status).toBe(201);
    const a = await json<{ id: string; webhook: { secret: string } }>(first);
    const again = await connect("fh_token_2");
    expect(again.status).toBe(200);
    const b = await json<{ id: string; webhook: { url: string; secret: string } }>(again);

    expect(b.id).toBe(a.id);
    expect(b.webhook.url).toBe(`http://localhost:8787/v1/hooks/hosts/${a.id}`);
    expect(b.webhook.secret).not.toBe(a.webhook.secret);
    expect(me.acc.connections.map((c) => c.id)).toEqual([a.id]);
    expect(await me.acc.connectionAccessToken(a.id)).toBe("fh_token_2");
    expect((await depsFromEnv(h.env).directory.listConnections(me.accountId)).map((c) => c.id)).toEqual([a.id]);

    const body = JSON.stringify({
      id: "evt_654321",
      type: "deployment.succeeded",
      createdAt: 1_700_000_000_000,
      payload: { project: { id: "prj_shop" }, id: "dpl_v3", name: "mayas-shop" },
    });
    const post = (secret: string) =>
      h.app.request(
        `http://localhost:8787/v1/hooks/hosts/${a.id}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-signature": createHmac("sha1", secret).update(body).digest("hex"),
          },
          body,
        },
        h.env,
      );
    expect((await post(a.webhook.secret)).status).toBe(403);
    expect((await post(b.webhook.secret)).status).toBe(202);

    // A different resource on the same host is a second connection.
    expect((await connect("fh_token_3", "prj_other")).status).toBe(201);
    expect(me.acc.connections).toHaveLength(2);
  });
});

describe("web origin", () => {
  it("lands sign-in on the web app", () => {
    expect(WEB).toBe("http://localhost:5180");
  });
});
