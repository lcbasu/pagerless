/**
 * Keeps the Swift test fixtures honest: every JSON fixture the iOS decoding tests use must pass
 * the zod schemas in packages/schema. If the contract changes, this fails before the app ships.
 *
 * Run: make -C apps/ios fixtures   (needs `pnpm install` at the repo root)
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Action, Channel, Level, Person, Problem } from "../../../packages/schema/src/index.ts";
import type { ApprovalChallenge, ApprovalProof, DeliveryResult } from "../../../packages/schema/src/index.ts";
import { ApnsCategory, buildApnsPayload } from "../../../cloud/deliver/src/adapters/apns.ts";
import { channel, request } from "../../../cloud/deliver/src/testkit.ts";

const dir = join(import.meta.dirname, "../PagerlessKit/Tests/PagerlessKitTests/Fixtures");
const load = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), "utf8"));

// contracts.ts declares these as TS types only; mirror them here and pin them to the types.
const ApprovalChallengeZ = z.object({ actionId: z.string(), challenge: z.string(), expiresAt: z.number().int() });
const ApprovalProofZ = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("passkey"),
    credentialId: z.string(),
    clientDataJSON: z.string(),
    authenticatorData: z.string(),
    signature: z.string(),
  }),
  z.object({ method: z.literal("tap"), sessionId: z.string() }),
]);
const DeliveryResultZ = z.object({
  ok: z.boolean(),
  providerId: z.string().optional(),
  error: z.string().optional(),
  at: z.number().int(),
});
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const pinned: [
  Same<z.infer<typeof ApprovalChallengeZ>, ApprovalChallenge>,
  Same<z.infer<typeof ApprovalProofZ>, ApprovalProof>,
  Same<z.infer<typeof DeliveryResultZ>, DeliveryResult>,
] = [true, true, true];

const base64url = /^[A-Za-z0-9_-]+$/;

const cases: Array<[string, z.ZodType]> = [
  ["problem.json", Problem],
  ["problem-resolved.json", Problem],
  ["action-awaiting.json", Action],
  ["action-done.json", Action],
  ["person.json", Person],
  ["person-backup.json", Person],
  ["channel.json", Channel],
  ["challenge.json", ApprovalChallengeZ],
  ["proof-passkey.json", ApprovalProofZ],
  ["proof-tap.json", ApprovalProofZ],
  ["delivery-result.json", DeliveryResultZ],
  ["problem-detail.json", z.object({ problem: Problem, actions: z.array(Action) })],
  ["problems-list.json", z.object({ problems: z.array(Problem) })],
  ["people-list.json", z.object({ people: z.array(Person) })],
  ["channels-list.json", z.object({ channels: z.array(Channel) })],
];

describe("iOS fixtures match the zod contract", () => {
  it("pins the mirrored contract types", () => expect(pinned).toEqual([true, true, true]));

  for (const [file, schema] of cases) {
    it(file, () => {
      const parsed = schema.safeParse(load(file));
      expect(parsed.error?.issues ?? []).toEqual([]);
    });
  }

  it("action-awaiting omits params so the Swift side must apply the zod default", () => {
    const raw = load("action-awaiting.json") as Record<string, unknown>;
    expect("params" in raw).toBe(false);
    expect(Action.parse(raw).params).toEqual({});
  });

  it("challenge and proof binaries are base64url", () => {
    expect((load("challenge.json") as { challenge: string }).challenge).toMatch(base64url);
    const proof = load("proof-passkey.json") as Record<string, string>;
    for (const k of ["credentialId", "clientDataJSON", "authenticatorData", "signature"]) {
      expect(proof[k]).toMatch(base64url);
    }
  });

  it("covers every Level the app maps", () => expect(Level.options).toEqual(["wake", "tell", "log"]));

  it("apns-payload.json is exactly what cloud/deliver sends", () => {
    const problemId = "prb_01JB2Y3Z4A5B6C7D8E9F0G1H2J";
    const req = request(channel("push_ios", { deviceToken: "ab".repeat(32) }), {
      problemId,
      actionId: "act_01JB2Y3Z4A5B6C7D8E9F0G1H2N",
      deepLink: `https://app.pagerless.dev/p/${problemId}`,
    });
    expect(buildApnsPayload(req, { critical: false })).toEqual(load("apns-payload.json"));
  });

  it("the app registers exactly the categories deliver uses", () => {
    expect(Object.values(ApnsCategory).sort()).toEqual(["PL_ALERT", "PL_APPROVE"]);
  });
});
