import type { DecideInput } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { MAYA_DECIDE_INPUT, SLOW_IMAGES_DECIDE_INPUT } from "../fixtures/maya.js";
import type { ModelCaller } from "./ai.js";
import { CascadeDecider, type DecisionLog } from "./decider.js";
import { ModelUnavailableError, OutputInvalidError } from "./errors.js";
import { bundledReplayStore } from "./factory.js";
import type { JevClient } from "./jev.js";
import { MemoryMeter, type Meter } from "./meter.js";
import { ReplayCaller, ReplayJev } from "./replay.js";
import { FakeCaller, FakeJev, reply } from "./testing.js";

const NOW = Date.UTC(2026, 9, 22, 12, 0);

/** Non-floor, no baseline, no deploy, harmless route: the AI stages decide. */
const input: DecideInput = {
  problemKey: "prj_1:error:TypeError:/about",
  title: "About page error",
  floor: null,
  rate: { now: 2, baseline: null },
  recentDeploy: null,
  samples: [{ type: "TypeError", message: "x is undefined", route: "/about" }],
};

function setup(opts: { caller?: ModelCaller; jev?: JevClient | null; meter?: Meter }) {
  const logs: DecisionLog[] = [];
  const caller = opts.caller ?? new FakeCaller(() => new Error("no caller"));
  const decider = new CascadeDecider({
    caller,
    jev: opts.jev === undefined ? null : opts.jev,
    meter: opts.meter ?? new MemoryMeter(100),
    now: () => NOW,
    log: (e) => logs.push(e),
  });
  return { decider, logs };
}

const claudeSays = (level: string, confidence: number) => reply({ level, confidence, reason: "because" });

describe("CascadeDecider", () => {
  it("floor first: wakes without touching the meter or any model", async () => {
    const caller = new FakeCaller(() => claudeSays("log", 0.99));
    const jev = new FakeJev(() => ({ level: "log", confidence: 0.99, model: "jev", inputTokens: 1 }));
    const meter = new MemoryMeter(0);
    const { decider, logs } = setup({ caller, jev, meter });
    const d = await decider.decide(MAYA_DECIDE_INPUT);
    expect(d).toMatchObject({ level: "wake", decidedBy: "floor", floor: "payments_failing", confidence: 1 });
    expect(caller.requests).toHaveLength(0);
    expect(jev.requests).toHaveLength(0);
    expect(logs[0]).toMatchObject({ decidedBy: "floor", level: "wake", confidence: 1 });
  });

  it("floor is never demoted, even with a malformed rest of the input", async () => {
    const { decider } = setup({});
    const bad = { ...MAYA_DECIDE_INPUT, samples: "not an array" } as unknown as DecideInput;
    expect(await decider.decide(bad)).toMatchObject({ level: "wake", decidedBy: "floor" });
  });

  it("baseline decides clear spikes and clear normal before any AI", async () => {
    const caller = new FakeCaller(() => claudeSays("tell", 0.9));
    const { decider } = setup({ caller });
    expect(await decider.decide({ ...input, rate: { now: 40, baseline: 2 } })).toMatchObject({
      level: "wake",
      decidedBy: "baseline",
    });
    expect(await decider.decide({ ...input, rate: { now: 2, baseline: 2 } })).toMatchObject({
      level: "log",
      decidedBy: "baseline",
    });
    expect(caller.requests).toHaveLength(0);
  });

  it("confident Jev on a low-impact problem decides alone", async () => {
    const caller = new FakeCaller(() => claudeSays("wake", 0.9));
    const jev = new FakeJev(() => ({ level: "log", confidence: 0.95, model: "jev-1", inputTokens: 5 }));
    const meter = new MemoryMeter(100);
    const { decider, logs } = setup({ caller, jev, meter });
    const d = await decider.decide(input);
    expect(d).toMatchObject({ level: "log", decidedBy: "jev", confidence: 0.95 });
    expect(caller.requests).toHaveLength(0);
    expect(meter.charges).toHaveLength(1);
    expect(logs[0]?.trail.map((t) => `${t.stage}:${t.outcome}`)).toEqual(["baseline:passed", "jev:decided"]);
  });

  it("Jev below 0.85 goes to Claude", async () => {
    const caller = new FakeCaller(() => claudeSays("tell", 0.9));
    const jev = new FakeJev(() => ({ level: "log", confidence: 0.84, model: "jev-1", inputTokens: 5 }));
    const { decider } = setup({ caller, jev });
    expect(await decider.decide(input)).toMatchObject({ level: "tell", decidedBy: "claude" });
    expect(caller.models()).toEqual(["claude-opus-5-5"]);
    expect(caller.requests[0]).toMatchObject({ purpose: "decide", effort: "low" });
  });

  it("high impact goes to Claude even when Jev is confident", async () => {
    const caller = new FakeCaller(() => claudeSays("wake", 0.9));
    const jev = new FakeJev(() => ({ level: "log", confidence: 0.99, model: "jev-1", inputTokens: 5 }));
    const { decider } = setup({ caller, jev });
    const d = await decider.decide({ ...input, recentDeploy: { release: "v9", at: NOW - 5 * 60_000 } });
    expect(d).toMatchObject({ level: "wake", decidedBy: "claude" });
  });

  it("Claude error falls back to Haiku 4.5", async () => {
    const caller = new FakeCaller((req) =>
      req.model === "claude-opus-5-5" ? new ModelUnavailableError("529") : claudeSays("tell", 0.9),
    );
    const { decider } = setup({ caller });
    expect(await decider.decide(input)).toMatchObject({ level: "tell", decidedBy: "haiku" });
    expect(caller.models()).toEqual(["claude-opus-5-5", "claude-haiku-4-5"]);
    expect(caller.requests[1]?.effort).toBe("low");
  });

  it("Claude refusal (after server-side fallback) is handled and falls back to Haiku", async () => {
    const caller = new FakeCaller((req) =>
      req.model === "claude-opus-5-5"
        ? reply("", { stopReason: "refusal", refusalCategory: "cyber" })
        : claudeSays("wake", 0.9),
    );
    const { decider, logs } = setup({ caller });
    expect(await decider.decide(input)).toMatchObject({ level: "wake", decidedBy: "haiku" });
    expect(logs[0]?.trail.find((t) => t.stage === "claude")?.detail).toMatch(/RefusalError.*cyber/);
  });

  it("Claude and Haiku down: Jev decides alone, and an unsure 'log' becomes 'tell'", async () => {
    const caller = new FakeCaller(() => new ModelUnavailableError("down"));
    const jev = new FakeJev(() => ({ level: "log", confidence: 0.7, model: "jev-1", inputTokens: 5 }));
    const { decider } = setup({ caller, jev });
    expect(await decider.decide(input)).toMatchObject({ level: "tell", decidedBy: "jev" });
  });

  it("every failure path ends in tell, never log", async () => {
    const failures: Array<() => Error | ReturnType<typeof reply>> = [
      () => new ModelUnavailableError("timeout"),
      () => reply("", { stopReason: "refusal" }),
      () => reply("{not json"),
      () => reply({ level: "loud", confidence: 2, reason: "" }),
      () => reply('{"level":"log"', { stopReason: "max_tokens" }),
      () => new OutputInvalidError("bad"),
    ];
    for (const fail of failures) {
      const caller = new FakeCaller(fail);
      const jev = new FakeJev(() => new ModelUnavailableError("jev down"));
      const { decider } = setup({ caller, jev });
      const d = await decider.decide(input);
      expect(d).toMatchObject({ level: "tell", decidedBy: "rules" });
    }
  });

  it("Claude unsure 'log' becomes 'tell'", async () => {
    const caller = new FakeCaller(() => claudeSays("log", 0.5));
    const { decider } = setup({ caller });
    expect(await decider.decide(input)).toMatchObject({ level: "tell", decidedBy: "claude" });
  });

  it("allowance used: skips Jev and Claude, tells with the reason", async () => {
    const caller = new FakeCaller(() => claudeSays("log", 0.99));
    const jev = new FakeJev(() => ({ level: "log", confidence: 0.99, model: "jev", inputTokens: 1 }));
    const { decider } = setup({ caller, jev, meter: new MemoryMeter(0) });
    const d = await decider.decide(input);
    expect(d).toMatchObject({ level: "tell", decidedBy: "rules" });
    expect(d.reason).toMatch(/allowance used/);
    expect(caller.requests).toHaveLength(0);
    expect(jev.requests).toHaveLength(0);
  });

  it("a failing meter makes us louder, not quieter", async () => {
    const meter: Meter = {
      remaining: async () => {
        throw new Error("DO unreachable");
      },
      charge: async () => {},
    };
    const { decider } = setup({ caller: new FakeCaller(() => claudeSays("log", 0.99)), meter });
    expect(await decider.decide(input)).toMatchObject({ level: "tell", decidedBy: "rules" });
  });

  it("invalid non-floor input tells instead of throwing", async () => {
    const { decider, logs } = setup({});
    const d = await decider.decide({ ...input, rate: { now: -1, baseline: null } });
    expect(d).toMatchObject({ level: "tell", decidedBy: "rules" });
    expect(logs).toHaveLength(1);
  });

  it("logs every decision with confidence, decidedBy and no sample text", async () => {
    const caller = new FakeCaller(() => claudeSays("tell", 0.9));
    const { decider, logs } = setup({ caller });
    await decider.decide({ ...input, samples: [{ type: "E", message: "SECRET-ish sample text" }] });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ confidence: 0.9, decidedBy: "claude", level: "tell" });
    expect(JSON.stringify(logs[0])).not.toContain("SECRET-ish");
  });

  it("replay mode: bundled fixtures drive jev (unsure) → claude deterministically", async () => {
    const store = bundledReplayStore();
    const run = async () => {
      const { decider, logs } = setup({ caller: new ReplayCaller(store), jev: new ReplayJev(store) });
      const d = await decider.decide(SLOW_IMAGES_DECIDE_INPUT);
      return { d, trail: logs[0]?.trail };
    };
    const a = await run();
    const b = await run();
    expect(a.d).toMatchObject({ level: "tell", decidedBy: "claude", confidence: 0.88 });
    expect(b).toEqual(a);
  });

  it("replay miss is a failure, so the cascade tells", async () => {
    const store = bundledReplayStore();
    const { decider } = setup({ caller: new ReplayCaller(store), jev: new ReplayJev(store) });
    expect(await decider.decide({ ...input, title: "never recorded" })).toMatchObject({
      level: "tell",
      decidedBy: "rules",
    });
  });
});
