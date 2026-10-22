import { describe, expect, it } from "vitest";
import { MAYA_DIAGNOSE_INPUT } from "../fixtures/maya.js";
import bundled from "../fixtures/replay.json";
import type { ModelCaller } from "./ai.js";
import { CascadeDecider } from "./decider.js";
import { ConfigError, ReplayMissError } from "./errors.js";
import { createAiClients, createDecide, parseAiMode } from "./factory.js";
import { MemoryMeter } from "./meter.js";
import { Recorder, type ReplayEntry, ReplayFile, ReplayStore, replayKey } from "./replay.js";
import { FakeCaller, reply } from "./testing.js";

describe("replay fixtures", () => {
  it("every bundled fixture's key matches its stored input", async () => {
    const file = ReplayFile.parse(bundled);
    expect(file.entries.length).toBeGreaterThanOrEqual(3);
    for (const e of file.entries) {
      expect(await replayKey(e.kind, e.purpose, e.model, e.input)).toBe(e.key);
    }
  });

  it("keys are independent of property order and change with the input", async () => {
    const a = await replayKey("model", "decide", "m", { x: 1, y: { b: 2, a: 1 } });
    const b = await replayKey("model", "decide", "m", { y: { a: 1, b: 2 }, x: 1 });
    const c = await replayKey("model", "decide", "m", { x: 2, y: { a: 1, b: 2 } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(await replayKey("model", "decide", "other", { x: 1, y: { a: 1, b: 2 } })).not.toBe(a);
  });

  it("record then replay returns the same decision", async () => {
    const recorded: ReplayEntry[] = [];
    const live = new FakeCaller(() => reply({ level: "tell", confidence: 0.9, reason: "r" }));
    const rec = new Recorder((e) => void recorded.push(e));
    const input = { ...MAYA_DIAGNOSE_INPUT, floor: null, rate: { now: 2, baseline: null }, recentDeploy: null };
    const mk = (caller: ModelCaller) =>
      new CascadeDecider({ caller, jev: null, meter: new MemoryMeter(10), now: () => 0, log: () => {} });
    const first = await mk(rec.caller(live)).decide(input);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.input).toMatchObject({ problemKey: input.problemKey });

    const store = ReplayStore.fromJson(JSON.parse(JSON.stringify(new ReplayStore(recorded))));
    const { caller } = createAiClients({ AI: "replay" }, { store });
    expect(await mk(caller).decide(input)).toEqual(first);
  });

  it("the bundled helper diagnoses a live-shaped Maya night (fresh ids, rates, times) from the scenario fixture", async () => {
    // make e2e runs against the real stack: nothing in the input matches the exact-key fixture.
    const { helper } = createDecide({}, { meter: new MemoryMeter(10), log: { helper: () => {} } });
    const live = {
      ...MAYA_DIAGNOSE_INPUT,
      problemKey: "prj_01m5gpgffwv66gjqqm50ac13pw:floor:payments_failing",
      title: "Payments are failing",
      rate: { now: 3120, baseline: null },
      recentDeploy: { release: "v2", at: 1_792_636_000_000 },
      samples: [
        {
          type: "StripeInvalidRequestError",
          message: "parameter_missing: payment_method_options",
          route: "POST /checkout",
        },
      ],
      deploys: [{ release: "v2", at: 1_792_636_000_000 }],
    };
    const d = await helper.diagnose(live);
    expect(d.plan.map((p) => p.kind)).toEqual(["undo_update"]);
    expect(d.why).toMatch(/update/);

    // A different shape (no payments floor) still misses: scenarios never answer everything.
    const other = await helper.diagnose({ ...live, floor: null });
    expect(other.plan).toEqual([]);
  });

  it("a miss throws ReplayMissError", async () => {
    const { caller } = createAiClients({ AI: "replay" }, { store: new ReplayStore() });
    await expect(
      caller.call({
        purpose: "decide",
        model: "m",
        effort: null,
        system: "",
        user: "",
        schema: null,
        maxTokens: 1,
        timeoutMs: 1,
        replayKey: "0".repeat(64),
        replayInput: null,
      }),
    ).rejects.toBeInstanceOf(ReplayMissError);
  });
});

describe("factory", () => {
  it("AI defaults to replay; bad values and missing keys are config errors", () => {
    expect(parseAiMode(undefined)).toBe("replay");
    expect(parseAiMode("live")).toBe("live");
    expect(() => parseAiMode("yolo")).toThrow(ConfigError);
    expect(() => createAiClients({ AI: "live" })).toThrow(ConfigError);
  });

  it("record mode wraps live clients", () => {
    expect(createAiClients({ AI: "record", ANTHROPIC_API_KEY: "k" }, { sink: () => {} }).mode).toBe("record");
  });

  it("live without a Jev key has no Jev stage", () => {
    expect(createAiClients({ AI: "live", ANTHROPIC_API_KEY: "k" }).jev).toBeNull();
    expect(createAiClients({ AI: "live", ANTHROPIC_API_KEY: "k", JEV_API_KEY: "j" }).jev).not.toBeNull();
  });

  it("createDecide in default (replay) mode diagnoses Maya's night from bundled fixtures", async () => {
    const { mode, helper } = createDecide(
      {},
      { meter: new MemoryMeter(10), timeZone: "UTC", log: { helper: () => {} } },
    );
    expect(mode).toBe("replay");
    const d = await helper.diagnose(MAYA_DIAGNOSE_INPUT);
    expect(d.plan[0]?.title).toBe("Undo the 3:08 update");
  });

  it("createDecide with no time zone never shows a UTC clock time as if it were local", async () => {
    const { helper } = createDecide({}, { meter: new MemoryMeter(10), log: { helper: () => {} } });
    const d = await helper.diagnose(MAYA_DIAGNOSE_INPUT);
    expect(d.plan[0]?.title).toBe("Undo the latest update");
    expect(JSON.stringify(d)).not.toMatch(/\d:\d\d/);
  });
});
