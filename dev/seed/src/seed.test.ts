import { describe, expect, it } from "vitest";
import { ApiError, PagerlessApi, type Session } from "./api.js";
import { mergeEnv, readEnv } from "./envfile.js";
import { extractToken, waitForSignInToken } from "./mailpit.js";
import { CANARY, DEV_IOS_DEVICE_TOKEN, MAYA, SAM, type SeedConfig, seed } from "./seed.js";
import { cachedSignIn } from "./session-cache.js";

const cfg: SeedConfig = {
  apiUrl: "http://api.test",
  ingestUrl: "http://localhost:8787/ingest/v1/events",
  fakeHost: { url: "http://localhost:3200", projectId: "prj_mayasshop", token: "fake-host-dev-token" },
  twilio: { accountSid: "AC1", authToken: "twilio-token-value", from: "+15005550006" },
  pushBridgeDeviceToken: "sim",
  canary: { ackUrl: "http://localhost:8790/canary/ack", ackSecret: "ack-secret-value" },
  timeZone: "Asia/Kolkata",
};

type Rec = Record<string, unknown>;

/** In-memory stand-in for cloud/api with the routes the seed calls, scoped per signed-in account. */
function fakeApi() {
  let n = 0;
  const id = (p: string) => `${p}_${++n}`;
  const accounts = new Map<
    string,
    {
      projects: Rec[];
      people: Rec[];
      channels: Rec[];
      secrets: Map<string, string>;
      preset: string | null;
      timeZone?: string;
      connections: Rec[];
      keys: string[];
    }
  >();
  const sessions = new Map<string, { email: string; personId: string }>();
  const log: string[] = [];
  const f = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Rec) : {};
    const route = `${method} ${url.pathname}`;
    log.push(route);
    if (route === "POST /v1/auth/email/verify") {
      const email = String(body.token).replace("tok-", "");
      if (!accounts.has(email))
        accounts.set(email, {
          projects: [],
          people: [],
          channels: [],
          secrets: new Map(),
          preset: null,
          connections: [],
          keys: [],
        });
      const personId = `per_${email}`;
      sessions.set(`sess-${email}`, { email, personId });
      return Response.json({ token: `sess-${email}`, personId, expiresAt: 0 });
    }
    const auth = (init.headers as Record<string, string>).authorization?.replace("Bearer ", "") ?? "";
    const s = sessions.get(auth);
    if (!s) return new Response("unauthorized", { status: 401 });
    const a = accounts.get(s.email) as NonNullable<ReturnType<typeof accounts.get>>;
    const m = (re: RegExp) => re.exec(`${method} ${url.pathname}`);
    if (route === "GET /v1/projects") return Response.json({ projects: a.projects });
    if (route === "POST /v1/projects") {
      const p = { id: id("prj"), name: body.name };
      a.projects.push(p);
      return Response.json({ project: p });
    }
    if (m(/^POST \/v1\/projects\/[^/]+\/keys$/)) {
      const key = `plk_${++n}`;
      a.keys.push(key);
      return Response.json({ key });
    }
    if (route === "GET /v1/people") return Response.json({ people: a.people });
    if (route === "POST /v1/people") {
      const p = { ...body, id: id("per") };
      a.people.push(p);
      return Response.json(p);
    }
    const put = m(/^PUT \/v1\/people\/([^/]+)$/);
    if (put) {
      a.people = a.people.filter((p) => p.id !== put[1]).concat({ ...body, id: put[1] });
      return Response.json(body);
    }
    if (route === "PUT /v1/settings") {
      a.timeZone = String(body.timeZone);
      return Response.json({ timeZone: a.timeZone });
    }
    if (route === "POST /v1/rules/preset") {
      a.preset = String(body.preset);
      return Response.json({ rules: [] });
    }
    const sec = m(/^PUT \/v1\/secrets\/([^/]+)\/([^/]+)$/);
    if (sec) {
      a.secrets.set(`${sec[1]}:${sec[2]}`, String(body.value));
      return Response.json({ ref: `secret:${sec[1]}:${sec[2]}` });
    }
    if (route === "GET /v1/channels") return Response.json({ channels: a.channels });
    if (route === "POST /v1/channels") {
      const c = { ...body, id: id("chn") };
      a.channels.push(c);
      return Response.json(c);
    }
    if (route === "POST /v1/connections") {
      const c = { ...body, id: id("con") };
      a.connections.push(c);
      return Response.json({
        id: c.id,
        webhook: { url: "http://localhost:8787/v1/hooks/fake-host/con", secret: "whsec" },
      });
    }
    return new Response("no route", { status: 404 });
  }) as unknown as typeof fetch;
  return { f, accounts, log };
}

function run(api: ReturnType<typeof fakeApi>) {
  const client = new PagerlessApi("http://api.test", api.f);
  const hostCalls: string[] = [];
  return seed(cfg, {
    api: client,
    signIn: (email) => client.verifyEmailLink(`tok-${email}`),
    fakeHost: {
      reset: async () => void hostCalls.push("reset"),
      setWebhook: async (h) => void hostCalls.push(`webhook ${h.url}`),
    },
    log: () => {},
  }).then((r) => ({ r, hostCalls }));
}

describe("seed", () => {
  it("creates Maya's account, Sam, Balanced rules, channels, the fake-host connection and the canary account", async () => {
    const api = fakeApi();
    const { r, hostCalls } = await run(api);
    const maya = api.accounts.get(MAYA.email);
    expect(maya?.projects).toEqual([{ id: expect.any(String), name: "Maya's Shop" }]);
    expect(maya?.preset).toBe("balanced");
    expect(maya?.timeZone).toBe("Asia/Kolkata");
    expect(maya?.people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: MAYA.email, role: "owner", order: 0 }),
        expect.objectContaining({ email: SAM.email, role: "member", order: 1 }),
      ]),
    );
    const kinds = maya?.channels.map((c) => `${c.kind}`).sort();
    // #7: no `web` channel; deliver has no web adapter, so it only ever showed as a failed alert.
    expect(kinds).toEqual(["call", "call", "email", "email", "push_ios"]);
    // Channel config holds the reference, never the raw Twilio token.
    expect(JSON.stringify(maya?.channels)).not.toContain(cfg.twilio.authToken);
    expect(maya?.secrets.get("twilio_auth_token:dev")).toBe(cfg.twilio.authToken);
    expect(maya?.connections[0]).toMatchObject({
      hostId: "fake-host",
      resource: "prj_mayasshop",
      baseUrl: cfg.fakeHost.url,
    });
    expect(hostCalls).toEqual(["reset", "webhook http://localhost:8787/v1/hooks/fake-host/con"]);

    const canary = api.accounts.get(CANARY.email);
    expect(canary?.channels).toEqual([
      expect.objectContaining({
        kind: "webhook",
        personId: null,
        config: { url: cfg.canary.ackUrl, secret: "secret:webhook_secret:canary" },
      }),
    ]);
    expect(canary?.secrets.get("webhook_secret:canary")).toBe(cfg.canary.ackSecret);

    expect(r.shopEnv).toMatchObject({
      PAGERLESS_KEY: maya?.keys[0],
      PAGERLESS_ENDPOINT: cfg.ingestUrl,
      FAKE_HOST_PROJECT_ID: "prj_mayasshop",
    });
    expect(r.watchdogVars).toEqual({ CANARY_INGEST_KEY: canary?.keys[0] });
  });

  it("is re-runnable: no duplicate projects, people or channels", async () => {
    const api = fakeApi();
    await run(api);
    await run(api);
    const maya = api.accounts.get(MAYA.email);
    expect(maya?.projects).toHaveLength(1);
    expect(maya?.people.filter((p) => p.email === SAM.email)).toHaveLength(1);
    expect(maya?.channels).toHaveLength(5);
    expect(api.accounts.get(CANARY.email)?.channels).toHaveLength(1);
  });

  it("names the route in errors so a missing api route is obvious", async () => {
    const client = new PagerlessApi(
      "http://api.test",
      (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch,
    );
    await expect(client.applyPreset("balanced")).rejects.toThrow(/POST \/v1\/rules\/preset → 404.*align dev\/seed/);
    await expect(client.applyPreset("balanced")).rejects.toBeInstanceOf(ApiError);
  });
});

describe("DEV_IOS_DEVICE_TOKEN", () => {
  it("has the APNs token format cloud/deliver checks (64+ hex), so dev pushes reach push-bridge", () => {
    expect(DEV_IOS_DEVICE_TOKEN).toMatch(/^[0-9a-fA-F]{64,200}$/);
  });
});

describe("mergeEnv", () => {
  it("replaces keys in place, keeps comments, appends new keys", () => {
    const text = "# watchdog\nINGEST_URL=x\nCANARY_INGEST_KEY=old\n";
    const out = mergeEnv(text, { CANARY_INGEST_KEY: "new", EXTRA: "1" });
    expect(out).toBe("# watchdog\nINGEST_URL=x\nCANARY_INGEST_KEY=new\nEXTRA=1\n");
    expect(readEnv(out)).toMatchObject({ CANARY_INGEST_KEY: "new", EXTRA: "1" });
    expect(() => mergeEnv("", { K: "a\nB=1" })).toThrow(/newline/);
  });
});

describe("mailpit sign-in", () => {
  it("extracts the token from the sign-in link", () => {
    expect(extractToken("Sign in: http://localhost:5180/auth/verify?token=abcDEF123_-xyz7890&x=1")).toBe(
      "abcDEF123_-xyz7890",
    );
    expect(extractToken("no link here")).toBeNull();
  });

  it("waits for a fresh email to that address and returns its token", async () => {
    let t = 10_000;
    let polls = 0;
    const f = (async (u: URL) => {
      if (u.pathname === "/api/v1/search") {
        polls++;
        const messages =
          polls < 3
            ? [{ ID: "old", Created: new Date(1000).toISOString() }]
            : [
                { ID: "new", Created: new Date(10_500).toISOString() },
                { ID: "old", Created: new Date(1000).toISOString() },
              ];
        expect(u.searchParams.get("query")).toBe('to:"maya@mayasshop.com"');
        return Response.json({ messages });
      }
      if (u.pathname === "/api/v1/message/new")
        return Response.json({ Text: "Open http://x/verify?token=freshtoken0123456789" });
      return Response.json({ Text: "Open http://x/verify?token=stale00000000000000" });
    }) as unknown as typeof fetch;
    const token = await waitForSignInToken(
      {
        baseUrl: "http://mailpit",
        fetch: f,
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
      },
      "maya@mayasshop.com",
      10_000,
    );
    expect(token).toBe("freshtoken0123456789");
  });
});

describe("cachedSignIn", () => {
  const mem = (init: Record<string, Session> = {}) => {
    let all = init;
    return {
      read: () => all,
      write: (a: Record<string, Session>) => {
        all = a;
      },
      get: () => all,
    };
  };

  it("reuses a stored session the api still accepts, so re-seeding sends no new sign-in email", async () => {
    const store = mem({ "maya@mayasshop.com": { token: "pls_old", personId: "per_1" } });
    let emails = 0;
    const s = await cachedSignIn("maya@mayasshop.com", {
      store,
      valid: async () => true,
      signIn: async () => {
        emails++;
        return { token: "pls_new", personId: "per_1" };
      },
    });
    expect(s.token).toBe("pls_old");
    expect(emails).toBe(0);
  });

  it("signs in again when the stored session is no longer valid, and stores the new one", async () => {
    const store = mem({ "maya@mayasshop.com": { token: "pls_old", personId: "per_1" } });
    const s = await cachedSignIn("maya@mayasshop.com", {
      store,
      valid: async () => false,
      signIn: async () => ({ token: "pls_new", personId: "per_1" }),
    });
    expect(s.token).toBe("pls_new");
    expect(store.get()["maya@mayasshop.com"]?.token).toBe("pls_new");
  });
});
