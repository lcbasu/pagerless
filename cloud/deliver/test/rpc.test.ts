import { env } from "cloudflare:workers";
import type { Channel, Person } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { FAKE_REF } from "./worker.js";

/**
 * Runs in workerd: calls go through the real DELIVER service binding to pl-deliver's
 * WorkerEntrypoint, so arguments cross RPC exactly as they do from flows and api.
 */

const maya: Person = {
  id: "per_maya",
  name: "Maya",
  email: "maya@example.com",
  role: "owner",
  order: 0,
  phoneE164: null,
};

function channel(kind: Channel["kind"], config: Record<string, string>): Channel {
  return { id: `chn_${kind}`, kind, personId: maya.id, config, levels: ["wake"], lastTestAt: null, lastTestOk: null };
}

describe("pl-deliver over a real service binding", () => {
  it("testChannel receives channel, person and accountId", async () => {
    // Channel + person: a call channel for a person without a phone fails naming that person.
    const call = channel("call", {
      accountSid: `AC${"0".repeat(32)}`,
      authToken: "secret:twilio_auth_token:con_rpc",
      from: "+14155550199",
    });
    const r1 = await env.DELIVER.testChannel({ channel: call, person: maya, accountId: "acc_rpc" });
    expect(r1).toMatchObject({ ok: false, error: "Maya has no phone number to call. Add one in settings." });

    // accountId: the Slack webhook ref is resolved from that account's AccountDO, then refused as
    // http:// (no network); the fake records the lookup under the account it was addressed by.
    const slack = channel("slack", { webhookUrl: FAKE_REF });
    const r2 = await env.DELIVER.testChannel({ channel: slack, person: maya, accountId: "acc_rpc" });
    expect(r2).toMatchObject({ ok: false, error: 'Channel setting "webhookUrl" must start with https://.' });
    expect(await env.ACCOUNT.get(env.ACCOUNT.idFromName("acc_rpc")).calls()).toEqual([FAKE_REF]);
  });

  it("testChannel without accountId resolves no customer secret", async () => {
    const slack = channel("slack", { webhookUrl: FAKE_REF });
    const r = await env.DELIVER.testChannel({ channel: slack, person: maya });
    expect(r).toMatchObject({ ok: false, error: "This channel's saved secrets can only be read for its account." });
  });

  it("send receives the whole request", async () => {
    const r = await env.DELIVER.send({
      accountId: "acc_rpc2",
      problemId: "prb_1",
      level: "wake",
      person: maya,
      channel: channel("slack", { webhookUrl: FAKE_REF }),
      title: "Payments are failing",
      body: "4 in 10 people who try to pay see an error.",
      buttons: ["approve"],
      actionId: "act_1",
      deepLink: "https://app.pagerless.test/p/prb_1",
    });
    expect(r.ok).toBe(false);
    expect(await env.ACCOUNT.get(env.ACCOUNT.idFromName("acc_rpc2")).calls()).toEqual([FAKE_REF]);
  });
  // No test for calling `test` over RPC: workerd routes that name to its test handler (under the
  // vitest plugin it raises an unhandled "default export must define test()"), which is why it is gone.
});
