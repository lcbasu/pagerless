import {
  ALWAYS_NEVER,
  Channel,
  ChannelKind,
  IdPrefix,
  Level,
  type Person,
  PolicyPreset,
  PolicyRule,
} from "@pagerless/schema";
import { Hono } from "hono";
import { z } from "zod";
import { normalizeEmail } from "../auth/session.js";
import { pushPasskeys } from "../auth/sync.js";
import { type AppEnv, type Ctx, personOf, readJson, requireAccount, upstream } from "../context.js";
import { newId, newSecret } from "../crypto.js";
import { ApiError, badRequest, forbidden, notFound } from "../errors.js";
import { sendAccountEmail } from "../mail.js";
import { sealChannelConfig } from "../secrets.js";
import { PLAN_LIMITS, planOf } from "./projects.js";

// ------------------------------------------------------------------ rules

export const rules = new Hono<AppEnv>();

rules.get("/", async (c) => {
  const a = await requireAccount(c);
  return c.json({ rules: await upstream(c, "load your rules", () => c.var.deps.account(a.accountId).getRules()) });
});

rules.put("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  // Accepts the rule itself or `{ rule }` (web client).
  const rule = await readJson(c, z.union([PolicyRule, z.object({ rule: PolicyRule }).transform((x) => x.rule)]));
  if (ALWAYS_NEVER.includes(rule.kind) && rule.mode !== "never") {
    throw badRequest("Changing or deleting saved data is always off. No rule can turn it on.");
  }
  const list = await upstream(c, "save this rule", () => c.var.deps.account(a.accountId).setRule(rule, personOf(a)));
  return c.json({ rules: list });
});

rules.post("/preset", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const { preset } = await readJson(c, z.object({ preset: PolicyPreset }));
  const list = await upstream(c, "apply this choice", () =>
    c.var.deps.account(a.accountId).applyPreset(preset, personOf(a)),
  );
  return c.json({ rules: list });
});

// ------------------------------------------------------------------ people

export const people = new Hono<AppEnv>();

const Phone = z
  .string()
  .regex(/^\+[1-9]\d{6,14}$/, "Use the international format, like +14155550142.")
  .nullable();

people.get("/", async (c) => {
  const a = await requireAccount(c);
  return c.json({ people: await upstream(c, "load people", () => c.var.deps.account(a.accountId).listPeople()) });
});

const InviteBody = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254),
  order: z.number().int().min(0).max(10).default(1),
  phoneE164: Phone.default(null),
});

/** Free covers you and one backup (D-12); paid plans have no cap. */
async function checkPeopleLimit(c: Ctx, accountId: string, peopleNow: number): Promise<void> {
  const limit = PLAN_LIMITS[await planOf(c, accountId)].people;
  if (limit !== null && peopleNow >= limit) {
    throw new ApiError("plan_limit", "Free covers you and one backup. Upgrade to add more people.", {
      people: peopleNow,
      limit,
    });
  }
}

/** Adds a person to the escalation list and emails them a sign-in invite. */
people.post("/invite", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const body = await readJson(c, InviteBody);
  const email = normalizeEmail(body.email);
  const acc = deps.account(a.accountId);
  const current = await upstream(c, "load people", () => acc.listPeople());
  const existing = current.find((p) => p.email === email);
  if (existing) throw badRequest(`${existing.name} is already on this account.`);
  await checkPeopleLimit(c, a.accountId, current.length);
  const at = deps.now();
  const person: Person = {
    id: newId(IdPrefix.person, at, deps.random),
    name: body.name,
    email,
    role: "member",
    order: body.order,
    phoneE164: body.phoneE164,
  };
  await upstream(c, "add this person", () => acc.upsertPerson(person));

  const user = await deps.directory.findUserByEmail(email);
  if (user) {
    await deps.directory.addMembership({
      userId: user.id,
      accountId: a.accountId,
      personId: person.id,
      role: "member",
      at,
    });
    await pushPasskeys(deps, await deps.directory.listPasskeys(user.id), [
      { accountId: a.accountId, personId: person.id },
    ]);
  } else {
    await deps.directory.createInvite({
      email,
      accountId: a.accountId,
      personId: person.id,
      role: "member",
      invitedBy: personOf(a),
      at,
    });
  }
  const mail = await sendAccountEmail(deps, {
    to: email,
    name: body.name,
    accountId: a.accountId,
    subject: "You've been added to Pagerless",
    body: `${body.name}, you're on the list of people Pagerless reaches when an app needs a person. Sign in with this email to get set up.`,
    link: `${deps.config.webOrigin}/login`,
  });
  return c.json({ person, invited: !user, emailSent: mail.ok }, 201);
});

const PersonPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  order: z.number().int().min(0).max(10).optional(),
  phoneE164: Phone.optional(),
});

/** Owners edit anyone; members edit only themselves. */
/** PATCH, and PUT with a whole Person (phones, seed): only name, order and phone change; never role or email. */
const updatePerson = async (c: Ctx) => {
  const a = await requireAccount(c, { humanOnly: true });
  const id = c.req.param("id") ?? "";
  if (a.role !== "owner" && a.personId !== id) throw forbidden("You can only change your own details.");
  const patch = await readJson(c, PersonPatch);
  const acc = c.var.deps.account(a.accountId);
  const cur = (await upstream(c, "load people", () => acc.listPeople())).find((p) => p.id === id);
  if (!cur) throw notFound("We couldn't find this person.");
  const person = await upstream(c, "save these details", () => acc.upsertPerson({ ...cur, ...patch }));
  return c.json({ ...person, person });
};
people.patch("/:id", updatePerson);
people.put("/:id", updatePerson);

/** Adds someone to the call list without an invite email (seed, and owners adding a phone-only backup). */
people.post("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const body = await readJson(c, InviteBody);
  const email = normalizeEmail(body.email);
  const acc = deps.account(a.accountId);
  const current = await upstream(c, "load people", () => acc.listPeople());
  if (current.some((p) => p.email === email)) {
    throw new ApiError("conflict", "This person is already on this account.");
  }
  await checkPeopleLimit(c, a.accountId, current.length);
  const person: Person = {
    id: newId(IdPrefix.person, deps.now(), deps.random),
    name: body.name,
    email,
    role: "member",
    order: body.order,
    phoneE164: body.phoneE164,
  };
  await upstream(c, "add this person", () => acc.upsertPerson(person));
  await deps.directory.createInvite({
    email,
    accountId: a.accountId,
    personId: person.id,
    role: "member",
    invitedBy: personOf(a),
    at: deps.now(),
  });
  return c.json({ ...person, person }, 201);
});

// ------------------------------------------------------------------ channels

export const channels = new Hono<AppEnv>();

channels.get("/", async (c) => {
  const a = await requireAccount(c);
  return c.json({ channels: await upstream(c, "load alerts", () => c.var.deps.account(a.accountId).listChannels()) });
});

const ChannelBody = z.object({
  kind: ChannelKind,
  personId: z.string().nullable(),
  config: z.record(z.string().max(40), z.string().max(2000)),
  levels: z.array(Level).min(1),
});

channels.post("/", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const deps = c.var.deps;
  const body = await readJson(c, ChannelBody);
  if (a.role !== "owner" && body.personId !== a.personId) throw forbidden("You can only add ways to reach yourself.");
  const id = newId(IdPrefix.channel, deps.now(), deps.random);
  const config = await upstream(c, "save these settings", () =>
    sealChannelConfig(deps, a.accountId, id, body.kind, body.config, a.actor),
  );
  const channel: Channel = {
    id,
    kind: body.kind,
    personId: body.personId,
    config,
    levels: body.levels,
    lastTestAt: null,
    lastTestOk: null,
  };
  const saved = await upstream(c, "save this alert", () => deps.account(a.accountId).upsertChannel(channel));
  return c.json({ ...saved, channel: saved }, 201);
});

/** Web client: upsert a whole channel (`{ channel }`). New secret values are moved into AccountDO. */
channels.put("/", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const deps = c.var.deps;
  const { channel: input } = await readJson(c, z.object({ channel: Channel }));
  if (a.role !== "owner" && input.personId !== a.personId)
    throw forbidden("You can only change ways to reach yourself.");
  const acc = deps.account(a.accountId);
  const existing = (await upstream(c, "load alerts", () => acc.listChannels())).find((x) => x.id === input.id);
  const id = existing?.id ?? newId(IdPrefix.channel, deps.now(), deps.random);
  const config = await upstream(c, "save these settings", () =>
    sealChannelConfig(deps, a.accountId, id, input.kind, input.config, a.actor),
  );
  const saved = await upstream(c, "save this alert", () =>
    acc.upsertChannel({
      ...input,
      id,
      config,
      lastTestAt: existing?.lastTestAt ?? null,
      lastTestOk: existing?.lastTestOk ?? null,
    }),
  );
  return c.json({ channel: saved }, existing ? 200 : 201);
});

const PushIosBody = z.object({
  token: z.string().regex(/^[0-9a-fA-F]{32,200}$/),
  apnsEnv: z.enum(["sandbox", "production"]),
  bundleId: z.string().max(200),
  critical: z.boolean().default(false),
  timeSensitive: z.boolean().default(true),
  levels: z.array(Level).min(1).default(["wake", "tell"]),
});

/** A phone registers (or refreshes) its own push channel. One channel per device token. */
channels.post("/push-ios", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const deps = c.var.deps;
  const body = await readJson(c, PushIosBody);
  const acc = deps.account(a.accountId);
  const existing = (await upstream(c, "load alerts", () => acc.listChannels())).find(
    (ch) => ch.kind === "push_ios" && ch.config.deviceToken === body.token,
  );
  const channel: Channel = {
    id: existing?.id ?? newId(IdPrefix.channel, deps.now(), deps.random),
    kind: "push_ios",
    personId: personOf(a),
    config: {
      deviceToken: body.token,
      apnsEnv: body.apnsEnv,
      bundleId: body.bundleId,
      criticalAlerts: String(body.critical),
      timeSensitive: String(body.timeSensitive),
    },
    levels: body.levels,
    lastTestAt: existing?.lastTestAt ?? null,
    lastTestOk: existing?.lastTestOk ?? null,
  };
  const saved = await upstream(c, "save this phone", () => acc.upsertChannel(channel));
  return c.json({ channel: saved }, existing ? 200 : 201);
});

/** Sends a test through DELIVER and records whether it worked. */
channels.post("/:id/test", async (c) => {
  const a = await requireAccount(c, { humanOnly: true });
  const deps = c.var.deps;
  const acc = deps.account(a.accountId);
  const channel = (await upstream(c, "load alerts", () => acc.listChannels())).find((x) => x.id === c.req.param("id"));
  if (!channel) throw notFound("We couldn't find this alert.");
  const people = await upstream(c, "load people", () => acc.listPeople());
  const person = people.find((p) => p.id === (channel.personId ?? a.personId));
  if (!person) throw notFound("This alert isn't linked to a person.");
  const result = await upstream(c, "send a test", () =>
    deps.deliver.testChannel({ channel, person, accountId: a.accountId }),
  );
  const updated = await upstream(c, "save the test result", () =>
    acc.upsertChannel({ ...channel, lastTestAt: result.at, lastTestOk: result.ok }),
  );
  // DeliveryResult at the top level (phones, web), plus the updated channel.
  return c.json({ ...result, result, channel: updated });
});

// ------------------------------------------------------------------ signed outbound webhooks

export const webhooks = new Hono<AppEnv>();

const WEBHOOK_SECRET_PREFIX = "whsec_";

function webhookUrlOk(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    // Plain http only for local development targets.
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

webhooks.get("/", async (c) => {
  const a = await requireAccount(c);
  const list = await upstream(c, "load webhooks", () => c.var.deps.account(a.accountId).listChannels());
  return c.json({ webhooks: list.filter((x) => x.kind === "webhook") });
});

/**
 * Registers a customer endpoint. Deliveries are signed with HMAC-SHA256 under the returned
 * secret, which is shown once here; AccountDO stores it and config.secret holds only the reference.
 */
webhooks.post("/", async (c) => {
  const a = await requireAccount(c, { ownerOnly: true });
  const deps = c.var.deps;
  const body = await readJson(
    c,
    z.object({ url: z.string().max(2000), levels: z.array(Level).min(1).default(["wake", "tell"]) }),
  );
  if (!webhookUrlOk(body.url)) throw badRequest("Use an https:// address for your webhook.");
  const secret = newSecret(WEBHOOK_SECRET_PREFIX, deps.random);
  const id = newId(IdPrefix.channel, deps.now(), deps.random);
  const config = await upstream(c, "save this webhook", () =>
    sealChannelConfig(deps, a.accountId, id, "webhook", { url: body.url, secret }, a.actor),
  );
  const channel: Channel = {
    id,
    kind: "webhook",
    personId: null,
    config,
    levels: body.levels,
    lastTestAt: null,
    lastTestOk: null,
  };
  const saved = await upstream(c, "save this webhook", () => deps.account(a.accountId).upsertChannel(channel));
  return c.json({ webhook: saved, secret }, 201);
});
