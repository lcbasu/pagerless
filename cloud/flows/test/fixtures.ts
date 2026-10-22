import { env } from "cloudflare:test";
import type { Action, Channel, Level, Person, Problem } from "@pagerless/schema";
import type { Seed, State } from "./worker.js";

let n = 0;
/** Unique per test so DO and Workflow instances never collide. */
export const uid = (p: string) => `${p}_${Date.now().toString(36)}${(n++).toString(36)}`;

export function problem(id: string, level: Level = "wake", state: Problem["state"] = "open"): Problem {
  return {
    id,
    projectId: "prj_shop",
    key: "payments",
    title: "Payments stopped on Maya's Shop",
    state,
    decision: { level, confidence: 1, decidedBy: "floor", reason: "payments failing", floor: "payments_failing" },
    diagnosis: null,
    eventCount: 1200,
    openedAt: 1,
    lastSeenAt: 1,
    ackedAt: null,
    ackedBy: null,
    resolvedAt: null,
    summary: null,
  };
}

export const maya: Person = {
  id: "per_maya",
  name: "Maya",
  email: "maya@example.com",
  role: "owner",
  order: 0,
  phoneE164: "+15550100001",
};
export const sam: Person = {
  id: "per_sam",
  name: "Sam",
  email: "sam@example.com",
  role: "member",
  order: 1,
  phoneE164: "+15550100002",
};

export function channel(
  id: string,
  personId: string | null,
  kind: Channel["kind"],
  levels: Level[] = ["wake", "tell"],
  config: Record<string, string> = {},
): Channel {
  return { id, kind, personId, config, levels, lastTestAt: null, lastTestOk: null };
}

/** Maya and Sam, each with an iPhone push and a phone call. */
export const team = () => ({
  people: [sam, maya],
  channels: [
    channel("chn_maya_call", maya.id, "call", ["wake"]),
    channel("chn_maya_push", maya.id, "push_ios"),
    channel("chn_sam_push", sam.id, "push_ios"),
    channel("chn_sam_call", sam.id, "call", ["wake"]),
  ],
});

export function action(id: string, problemId: string, over: Partial<Action> = {}): Action {
  return {
    id,
    problemId,
    kind: "undo_update",
    title: "Undo the 3:08 update",
    params: {},
    target: { hostId: "fake", connectionId: "con_test", resource: uid("shop") },
    proposedBy: "helper",
    policy: "ask",
    state: "approved",
    reversible: true,
    approval: { personId: maya.id, at: 2, method: "passkey" },
    result: null,
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

/** Test view of FakeAccount over RPC (typed plainly; RPC typing collapses deep zod types). */
export type FakeAccountApi = { seed(s: Seed): Promise<void>; state(): Promise<State> };

export function account(accountId: string): FakeAccountApi {
  return env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId)) as unknown as FakeAccountApi;
}

export async function seed(accountId: string, s: Seed) {
  await account(accountId).seed(s);
}

export function host(resource: string) {
  return env.HOST.get(env.HOST.idFromName(resource));
}

export async function hostState(resource: string): Promise<{ calls: string[]; replicas: number }> {
  const res = await host(resource).fetch("https://fake-host.test/state", {
    headers: { authorization: "Bearer tok-test" },
  });
  return (await res.json()) as { calls: string[]; replicas: number };
}
