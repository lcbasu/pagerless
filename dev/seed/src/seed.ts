import type { PagerlessApi, Session } from "./api.js";

/**
 * Seeds Maya's world (and the watchdog's canary account) through the public api, the same way a
 * person would set it up. Pure orchestration: every side effect is an injected dependency.
 */

export type SeedConfig = {
  apiUrl: string;
  ingestUrl: string;
  fakeHost: { url: string; projectId: string; token: string };
  twilio: { accountSid: string; authToken: string; from: string };
  pushBridgeDeviceToken: string;
  canary: { ackUrl: string; ackSecret: string };
  /** IANA zone for Maya's account, so update times read as her local time ("the 10:02 update"). */
  timeZone: string;
};

export const MAYA = { name: "Maya", email: "maya@mayasshop.com", phoneE164: "+15555550101" } as const;
export const SAM = { name: "Sam", email: "sam@mayasshop.com", phoneE164: "+15555550102" } as const;
export const CANARY = { name: "Pagerless canary", email: "canary@pagerless.test" } as const;
export const SHOP_PROJECT = "Maya's Shop";
/**
 * Push token for the Simulator's push_ios channel. `xcrun simctl push` ignores it, but cloud/deliver
 * checks the APNs format (64+ hex characters) before handing it to push-bridge, so it must look real.
 */
export const DEV_IOS_DEVICE_TOKEN = "0123456789abcdef".repeat(4);
export const CANARY_PROJECT = "Pagerless canary";

export type SeedDeps = {
  api: PagerlessApi;
  /** Email-link sign-in (start → read the link from Mailpit → verify). */
  signIn: (email: string) => Promise<Session>;
  /** Fake-host control API: reset to v1, set the deploy webhook. */
  fakeHost: { reset: () => Promise<void>; setWebhook: (hook: { url: string; secret: string }) => Promise<void> };
  log: (msg: string) => void;
};

export type SeedResult = {
  /** For dev/.env.local (sample shop + e2e). */
  shopEnv: Record<string, string>;
  /** For cloud/watchdog/.dev.vars. */
  watchdogVars: Record<string, string>;
};

type Level = "wake" | "tell" | "log";
export type ChannelPlan = {
  kind: string;
  person: "maya" | "sam" | null;
  config: Record<string, string>;
  levels: Level[];
};

/** What Maya sets up on the "who gets woken up" screen. Secret values are references. */
export function shopChannels(cfg: SeedConfig, twilioTokenRef: string): ChannelPlan[] {
  return [
    {
      kind: "push_ios",
      person: "maya",
      config: { deviceToken: cfg.pushBridgeDeviceToken, apnsEnv: "sandbox" },
      levels: ["wake", "tell"],
    },
    { kind: "email", person: "maya", config: { to: MAYA.email }, levels: ["wake", "tell"] },
    {
      kind: "call",
      person: "maya",
      config: { accountSid: cfg.twilio.accountSid, authToken: twilioTokenRef, from: cfg.twilio.from },
      levels: ["wake"],
    },
    { kind: "email", person: "sam", config: { to: SAM.email }, levels: ["wake", "tell"] },
    {
      kind: "call",
      person: "sam",
      config: { accountSid: cfg.twilio.accountSid, authToken: twilioTokenRef, from: cfg.twilio.from },
      levels: ["wake"],
    },
  ];
}

const sameChannel = (
  existing: { kind: string; personId: string | null; config: Record<string, unknown> },
  kind: string,
  personId: string | null,
  config: Record<string, string>,
) =>
  existing.kind === kind &&
  existing.personId === personId &&
  Object.entries(config).every(([k, v]) => k === "authToken" || k === "secret" || existing.config[k] === v);

async function ensureProject(api: PagerlessApi, name: string): Promise<string> {
  const found = (await api.listProjects()).find((p) => p.name === name);
  return found ? found.id : api.createProject(name);
}

async function ensureChannel(
  api: PagerlessApi,
  c: { kind: string; personId: string | null; config: Record<string, string>; levels: Level[] },
): Promise<string> {
  const found = (await api.listChannels()).find((e) => sameChannel(e, c.kind, c.personId, c.config));
  return found ? found.id : api.createChannel(c);
}

export async function seed(cfg: SeedConfig, d: SeedDeps): Promise<SeedResult> {
  // 1. Maya signs up (owner of a new account) and creates her project.
  d.log(`signing in ${MAYA.email} (email link via Mailpit)`);
  const mayaSession = await d.signIn(MAYA.email);
  const maya = d.api.as(mayaSession);
  const projectId = await ensureProject(maya, SHOP_PROJECT);
  const ingestKey = await maya.createIngestKey(projectId, "sample shop (dev)");
  d.log(`project "${SHOP_PROJECT}" ${projectId}; new ingest key issued`);

  // 2. People: Maya first, Sam as backup.
  const people = await maya.listPeople();
  const mayaId = await maya.upsertPerson({
    id: mayaSession.personId,
    name: MAYA.name,
    email: MAYA.email,
    role: "owner",
    order: 0,
    phoneE164: MAYA.phoneE164,
  });
  const samExisting = people.find((p) => p.email === SAM.email);
  const samId = await maya.upsertPerson({
    ...(samExisting ? { id: samExisting.id } : {}),
    name: SAM.name,
    email: SAM.email,
    role: "member",
    order: 1,
    phoneE164: SAM.phoneE164,
  });

  // 3. Rules: Balanced. Times in Maya's zone.
  await maya.applyPreset("balanced");
  await maya.setTimeZone(cfg.timeZone);

  // 4. Channels (Twilio token stored as a secret; config holds only the reference).
  const twilioRef = await maya.putSecret("twilio_auth_token", "dev", cfg.twilio.authToken);
  const ids = { maya: mayaId, sam: samId };
  for (const c of shopChannels(cfg, twilioRef)) {
    await ensureChannel(maya, { ...c, personId: c.person ? ids[c.person] : null });
  }
  d.log(`people, Balanced rules, time zone ${cfg.timeZone} and channels (push, email, call) set`);

  // 5. Host: connect the fake host and route its deploy webhooks to Pagerless; v1 is live.
  const conn = await maya.createConnection({
    projectId,
    hostId: "fake-host",
    resource: cfg.fakeHost.projectId,
    accessToken: cfg.fakeHost.token,
    baseUrl: cfg.fakeHost.url,
  });
  await d.fakeHost.reset();
  if (conn.webhook) await d.fakeHost.setWebhook(conn.webhook);
  else d.log("WARN api returned no webhook for the fake-host connection; deploy events will not reach Pagerless");
  d.log(`fake-host connected (${conn.id}); shop v1 is live`);

  // 6. The watchdog's canary account: its own ingest key and one signed webhook back to the watchdog.
  d.log(`signing in ${CANARY.email} (canary account)`);
  const canary = d.api.as(await d.signIn(CANARY.email));
  const canaryProject = await ensureProject(canary, CANARY_PROJECT);
  const canaryKey = await canary.createIngestKey(canaryProject, "watchdog canary (dev)");
  const ackRef = await canary.putSecret("webhook_secret", "canary", cfg.canary.ackSecret);
  await ensureChannel(canary, {
    kind: "webhook",
    personId: null,
    config: { url: cfg.canary.ackUrl, secret: ackRef },
    levels: ["wake", "tell", "log"],
  });
  d.log("canary account ready (webhook → watchdog /canary/ack)");

  return {
    shopEnv: {
      PAGERLESS_KEY: ingestKey,
      PAGERLESS_ENDPOINT: cfg.ingestUrl,
      PAGERLESS_PROJECT_ID: projectId,
      FAKE_HOST_URL: cfg.fakeHost.url,
      FAKE_HOST_PROJECT_ID: cfg.fakeHost.projectId,
      SEED_MAYA_PERSON_ID: mayaId,
      SEED_SAM_PERSON_ID: samId,
      SEED_CONNECTION_ID: conn.id,
    },
    watchdogVars: { CANARY_INGEST_KEY: canaryKey },
  };
}
