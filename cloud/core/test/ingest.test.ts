import { runDurableObjectAlarm } from "cloudflare:test";
import { type Decider, WorkflowIds } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { event, inDO, msg, type Started, stub, T0, uid } from "./fixtures.js";

const MIN = 60_000;

describe("ingest: grouping and idempotency", () => {
  it("groups 1,000 errors of one pattern into one problem, decided and escalated once", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { started }) => {
      const msgs = Array.from({ length: 1000 }, (_, i) => msg(acc, event(), T0 + i));
      const r = await o.ingest(msgs);
      return { r, started, problems: await o.listProblems({}) };
    });
    expect(out.r.opened).toHaveLength(1);
    expect(out.r.ignored).toBe(0);
    expect(out.problems).toHaveLength(1);
    const p = out.problems[0];
    expect(p?.eventCount).toBe(1000);
    expect(p?.decision).toMatchObject({ level: "tell", decidedBy: "rules", floor: null });
    expect(out.started).toEqual([
      { binding: "ESCALATE", id: WorkflowIds.escalate(p?.id ?? ""), params: { accountId: acc, problemId: p?.id } },
    ]);
    const signal = await stub(acc).problemSignal(p?.id ?? "");
    expect(signal?.samples.length).toBe(5);
  });

  it("keeps different patterns apart and groups ids out of routes", async () => {
    const acc = uid("acc");
    const problems = await inDO(acc, async (o) => {
      await o.ingest([
        msg(acc, event({ route: "/orders/123" })),
        msg(acc, event({ route: "/orders/456" })),
        msg(acc, event({ error: { type: "RangeError", message: "x" } })),
      ]);
      return o.listProblems({});
    });
    expect(problems.map((p) => p.eventCount).sort()).toEqual([1, 2]);
  });

  it("is idempotent by event id, within a batch and across redeliveries", async () => {
    const acc = uid("acc");
    const e = event();
    const out = await inDO(acc, async (o) => {
      const first = await o.ingest([msg(acc, e), msg(acc, e)]);
      const again = await o.ingest([msg(acc, e)]);
      return { first, again, problems: await o.listProblems({}) };
    });
    expect(out.first.ignored).toBe(1);
    expect(out.again).toEqual({ opened: [], updated: [], ignored: 1 });
    expect(out.problems[0]?.eventCount).toBe(1);
  });

  it("ignores invalid messages and messages for another account", async () => {
    const acc = uid("acc");
    const r = await inDO(acc, (o) =>
      o.ingest([msg(acc, event()), { bogus: true } as never, msg("acc_other", event())]),
    );
    expect(r.ignored).toBe(2);
    expect(r.opened).toHaveLength(1);
  });

  it("scrubs secrets and emails out of stored samples", async () => {
    const acc = uid("acc");
    const signal = await inDO(acc, async (o) => {
      const r = await o.ingest([
        msg(
          acc,
          event({
            error: { type: "AuthError", message: "token=sk_live_abcdefghijklmnop for maya@example.com failed" },
          }),
        ),
      ]);
      return o.problemSignal(r.opened[0] ?? "");
    });
    const text = signal?.samples[0]?.message ?? "";
    expect(text).not.toContain("sk_live_abcdefghijklmnop");
    expect(text).not.toContain("maya@example.com");
  });
});

describe("ingest: floor signals", () => {
  it("payments_failing: three checkout errors wake, decided by the floor", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { started }) => {
      const r = await o.ingest(
        Array.from({ length: 3 }, () => msg(acc, event({ route: "/api/checkout", status: 500 }))),
      );
      return { r, started, p: await o.getProblem(r.opened[0] ?? "") };
    });
    expect(out.r.opened).toHaveLength(1);
    expect(out.p).toMatchObject({ title: "Payments are failing", eventCount: 3 });
    expect(out.p?.decision).toMatchObject({ level: "wake", decidedBy: "floor", floor: "payments_failing" });
    expect(out.started.map((s) => s.binding)).toEqual(["ESCALATE"]);
  });

  it("C5: the first payment failure wakes at once (one escalation); more failures don't start another", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { started }) => {
      const first = await o.ingest([msg(acc, event({ route: "/api/pay", tags: { provider: "stripe" } }))]);
      const before = await o.getProblem(first.opened[0] ?? "");
      await o.ingest([msg(acc, event({ route: "/api/pay" })), msg(acc, event({ route: "/api/pay" }))]);
      const after = await o.getProblem(first.opened[0] ?? "");
      return { before, after, started };
    });
    // Walkthrough cycle 3: a tell first, then the floor 17 s later, paged Maya twice.
    expect(out.before?.decision).toMatchObject({ level: "wake", decidedBy: "floor", floor: "payments_failing" });
    expect(out.after?.decision).toMatchObject({ level: "wake", floor: "payments_failing" });
    const id = out.after?.id ?? "";
    expect(out.started.map((s) => s.id)).toEqual([WorkflowIds.escalate(id)]);
  });

  it("payments: request metrics give a rate; a tiny failure share stays below the floor", async () => {
    const acc = uid("acc");
    const p = await inDO(acc, async (o) => {
      const r = await o.ingest([
        msg(acc, event({ type: "metric", route: "/api/checkout", status: 200, count: 1000, error: undefined })),
        msg(acc, event({ type: "metric", route: "/api/checkout", status: 502, count: 5, error: undefined })),
      ]);
      return o.getProblem(r.opened[0] ?? "");
    });
    expect(p?.decision.floor).toBeNull();
  });

  it("http_5xx: 5xx request metrics over threshold wake; the same count over huge traffic does not", async () => {
    const hot = uid("acc");
    const hotP = await inDO(hot, async (o) => {
      await o.ingest([
        msg(hot, event({ type: "metric", route: "/api/products", status: 200, count: 100, error: undefined })),
        msg(hot, event({ type: "metric", route: "/api/products", status: 500, count: 30, error: undefined })),
      ]);
      return o.listProblems({});
    });
    expect(hotP.map((p) => p.decision.floor)).toContain("http_5xx");
    expect(hotP.find((p) => p.decision.floor === "http_5xx")?.title).toBe("Many requests are failing");

    const calm = uid("acc");
    const calmP = await inDO(calm, async (o) => {
      await o.ingest([
        msg(calm, event({ type: "metric", route: "/api/products", status: 200, count: 100_000, error: undefined })),
        msg(calm, event({ type: "metric", route: "/api/products", status: 500, count: 30, error: undefined })),
      ]);
      return o.listProblems({});
    });
    expect(calmP.map((p) => p.decision.floor)).not.toContain("http_5xx");
  });

  const deploy = (acc: string) =>
    msg(acc, event({ type: "deploy", release: "v2", error: undefined, route: undefined }));

  it("crash_loop: a re-announced release never counts, even with errors around it", async () => {
    const acc = uid("acc");
    const problems = await inDO(acc, async (o) => {
      await o.ingest([deploy(acc)]);
      await o.ingest([deploy(acc)]);
      await o.ingest([msg(acc, event({ error: { type: "Panic", message: "nil map" } })), deploy(acc), deploy(acc)]);
      await o.ingest(Array.from({ length: 10 }, () => deploy(acc)));
      return o.listProblems({});
    });
    expect(problems.map((p) => p.key).filter((k) => k.includes("crash_loop"))).toEqual([]);
    expect(problems.map((p) => p.decision.floor)).not.toContain("crash_loop");
  });

  it("crash_loop: one boot failing many times at startup (windowed repeats) is one restart, not a loop", async () => {
    const acc = uid("acc");
    const problems = await inDO(acc, async (o) => {
      await o.ingest([
        deploy(acc),
        msg(acc, event({ tags: { phase: "startup" } })),
        msg(acc, event({ tags: { phase: "startup" }, count: 40, window_s: 10 })),
        deploy(acc),
        deploy(acc),
      ]);
      return o.listProblems({});
    });
    expect(problems.map((p) => p.decision.floor)).not.toContain("crash_loop");
  });

  it("crash_loop: process exits across 3 restarts wake; a single exit is an ordinary error", async () => {
    const acc = uid("acc");
    const exit = () =>
      msg(acc, event({ error: { type: "TypeError", message: "x is undefined" }, tags: { exit: "1" } }));
    const out = await inDO(acc, async (o) => {
      await o.ingest([exit()]);
      const after1 = await o.listProblems({});
      await o.ingest([exit(), exit()]);
      return { after1, after3: await o.listProblems({}) };
    });
    expect(out.after1.map((p) => p.decision.floor)).not.toContain("crash_loop");
    expect(out.after1.map((p) => p.key).filter((k) => k.includes("crash_loop"))).toEqual([]);
    expect(out.after3.find((p) => p.decision.floor === "crash_loop")?.decision.level).toBe("wake");
  });

  it("crash_loop: cold starts without errors (serverless) never page", async () => {
    const acc = uid("acc");
    const problems = await inDO(acc, async (o) => {
      await o.ingest(Array.from({ length: 20 }, () => deploy(acc)));
      return o.listProblems({});
    });
    expect(problems).toHaveLength(0);
  });

  it("crash_loop: startup-phase errors count as process starts", async () => {
    const acc = uid("acc");
    const problems = await inDO(acc, async (o) => {
      await o.ingest(Array.from({ length: 3 }, () => msg(acc, event({ tags: { phase: "startup" } }))));
      return o.listProblems({});
    });
    expect(problems[0]?.decision.floor).toBe("crash_loop");
  });

  const beat = (acc: string, at: number, tags?: Record<string, string>) =>
    msg(acc, event({ type: "heartbeat", error: undefined, route: undefined, ...(tags ? { tags } : {}) }), at);

  it("app_silent: armed by a steady cadence, fires from the alarm, resolves when beats return", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const started: Started = [];
    await inDO(acc, (o) => o.ingest(Array.from({ length: 10 }, (_, i) => beat(acc, T0 + i * MIN))), { clock, started });
    clock.t = T0 + 9 * MIN + 6 * MIN;
    expect(await runDurableObjectAlarm(stub(acc))).toBe(true);
    const silent = await inDO(acc, (o) => o.listProblems({}), { clock, started });
    expect(silent).toHaveLength(1);
    expect(silent[0]).toMatchObject({ title: "shop has gone quiet", state: "open" });
    expect(silent[0]?.decision).toMatchObject({ level: "wake", floor: "app_silent" });
    expect(started.some((s) => s.binding === "ESCALATE")).toBe(true);

    const back = await inDO(
      acc,
      async (o) => {
        await o.ingest([beat(acc, clock.t)]);
        return { p: await o.getProblem(silent[0]?.id ?? ""), hb: await o.heartbeatStatus() };
      },
      { clock, started },
    );
    expect(back.p?.state).toBe("resolved");
    // A long gap breaks the cadence: it must be learned again before silence counts.
    expect(back.hb[0]?.armed).toBe(false);
  });

  it("app_silent: a single beat or an irregular (edge, request-driven) cadence never arms", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const gaps = [0, 1, 9, 10, 30, 31, 32, 50, 51, 52, 90]; // minutes: bursty, request-driven
    const out = await inDO(
      acc,
      async (o) => {
        await o.ingest(gaps.map((m) => beat(acc, T0 + m * MIN, m === 90 ? { dropped: "12" } : undefined)));
        clock.t = T0 + 200 * MIN;
        o.checkSilent();
        return { problems: await o.listProblems({}), hb: await o.heartbeatStatus() };
      },
      { clock },
    );
    expect(out.problems).toHaveLength(0);
    expect(out.hb[0]).toMatchObject({ armed: false, droppedTotal: 12 });
  });
});

describe("decide step", () => {
  it("a decider that says log stops escalation for a non-floor problem", async () => {
    const quiet: Decider = {
      decide: async () => ({ level: "log", confidence: 0.9, decidedBy: "jev", reason: "noise", floor: null }),
    };
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o, { started }) => {
        const r = await o.ingest([msg(acc, event())]);
        return { started, p: await o.getProblem(r.opened[0] ?? "") };
      },
      { decider: quiet },
    );
    expect(out.p?.decision).toMatchObject({ level: "log", decidedBy: "jev" });
    expect(out.started).toHaveLength(0);
  });

  it("a failing decider means tell, escalates, and is audited", async () => {
    const broken: Decider = {
      decide: async () => {
        throw new Error("model down");
      },
    };
    const acc = uid("acc");
    const out = await inDO(
      acc,
      async (o, { started }) => {
        const r = await o.ingest([msg(acc, event())]);
        return { started, p: await o.getProblem(r.opened[0] ?? ""), audit: await o.audit(0, 100) };
      },
      { decider: broken },
    );
    expect(out.p?.decision.level).toBe("tell");
    expect(out.started).toHaveLength(1);
    expect(out.audit.map((a) => a.kind)).toContain("problem.decide_failed");
  });

  it("the floor is never demoted, whatever the decider says", async () => {
    const demote: Decider = {
      decide: async () => ({ level: "log", confidence: 1, decidedBy: "claude", reason: "fine", floor: null }),
    };
    const acc = uid("acc");
    const p = await inDO(
      acc,
      async (o) => {
        const r = await o.ingest(Array.from({ length: 3 }, () => msg(acc, event({ route: "/checkout" }))));
        return o.getProblem(r.opened[0] ?? "");
      },
      { decider: demote },
    );
    expect(p?.decision).toMatchObject({ level: "wake", decidedBy: "floor" });
  });

  it("the default decider from @pagerless/decide (replay mode) answers without network", async () => {
    const acc = uid("acc");
    const p = await inDO(
      acc,
      async (o) => {
        const r = await o.ingest([msg(acc, event())]);
        return o.getProblem(r.opened[0] ?? "");
      },
      { decider: null },
    );
    expect(["tell", "wake", "log"]).toContain(p?.decision.level);
    expect(p?.decision.decidedBy).not.toBe("floor");
  });
});

describe("rates and stats", () => {
  it("getProblemRate counts events in the trailing window", async () => {
    const acc = uid("acc");
    const clock = { t: T0 };
    const rate = await inDO(
      acc,
      async (o) => {
        const r = await o.ingest([
          msg(acc, event({ count: 10 }), T0 - 10 * MIN),
          msg(acc, event({ count: 4 }), T0 - MIN),
          msg(acc, event({ count: 2 }), T0),
        ]);
        return o.getProblemRate(r.opened[0] ?? "", 300);
      },
      { clock },
    );
    expect(rate.count).toBe(6);
    expect(rate.perMinute).toBeCloseTo(1.2);
  });

  it("#11: getProblemTraffic with no traffic at all: no errors and no requests (nobody tried)", async () => {
    const acc = uid("acc");
    const t = await inDO(acc, async (o) => {
      const r = await o.ingest([msg(acc, event({ count: 500 }), T0 - 20_000)]);
      return o.getProblemTraffic(r.opened[0] ?? "", 10);
    });
    expect(t).toMatchObject({ errors: 0, requests: 0, heartbeats: 0, requestMetrics: false, windowS: 10 });
  });

  it("#11: getProblemTraffic counts successful requests and heartbeats in the window only", async () => {
    const acc = uid("acc");
    const metric = (status: number, count: number, route = "/api/products") =>
      event({ type: "metric", status, count, route, error: undefined });
    const t = await inDO(acc, async (o) => {
      const r = await o.ingest([msg(acc, event({ count: 500 }), T0 - 20_000)]);
      await o.ingest([
        msg(acc, metric(200, 100), T0 - 60_000),
        msg(acc, metric(200, 7), T0 - 5_000),
        msg(acc, metric(503, 4), T0 - 4_000),
        msg(acc, event({ type: "heartbeat", error: undefined, route: undefined }), T0 - 3_000),
      ]);
      return o.getProblemTraffic(r.opened[0] ?? "", 10);
    });
    expect(t).toMatchObject({ errors: 0, requests: 7, heartbeats: 1, requestMetrics: true });
  });

  it("#11: for a payments problem only payment-route requests count as traffic", async () => {
    const acc = uid("acc");
    const metric = (route: string, count: number) =>
      event({ type: "metric", status: 200, count, route, error: undefined });
    const t = await inDO(acc, async (o) => {
      const r = await o.ingest([
        msg(acc, event({ route: "/api/checkout", count: 50, error: { type: "CardError", message: "x" } }), T0 - 20_000),
      ]);
      const p = (await o.listProblems({})).find((x) => x.decision.floor === "payments_failing");
      await o.ingest([
        msg(acc, metric("/api/products", 40), T0 - 5_000),
        msg(acc, metric("/api/checkout", 3), T0 - 5_000),
      ]);
      return { opened: r.opened.length, t: await o.getProblemTraffic(p?.id ?? "", 10) };
    });
    expect(t.opened).toBeGreaterThan(0);
    expect(t.t).toMatchObject({ errors: 0, requests: 3 });
  });

  it("getProblemRate is 0 for a short window with nothing in it, even when the minute bucket has events", async () => {
    // Fix verifies in slices of VERIFY_WINDOW_S / 3 (10 s locally). Errors from before the fix sat in the
    // same minute buckets, so the last slice counted them, Fix judged the undo a failure and put v2 back.
    const acc = uid("acc");
    const clock = { t: T0 };
    const rate = await inDO(
      acc,
      async (o) => {
        const r = await o.ingest([msg(acc, event({ count: 500 }), T0 - 20_000)]);
        return o.getProblemRate(r.opened[0] ?? "", 10);
      },
      { clock },
    );
    expect(rate.count).toBe(0);
    expect(rate.perMinute).toBe(0);
  });
});

describe("ingest: resolve events", () => {
  const alarm = (over: Partial<Parameters<typeof event>[0]> = {}) =>
    event({
      type: "custom",
      fingerprint: "cw:checkout-5xx",
      title: "AWS alarm: checkout-5xx",
      severity: "wake",
      route: undefined,
      ...over,
    });

  it("closes the open problem for the fingerprint, and a later alarm opens a fresh one", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o) => {
      const opened = await o.ingest([msg(acc, alarm())]);
      const resolved = await o.ingest([
        msg(
          acc,
          event({ type: "resolve", fingerprint: "cw:checkout-5xx", title: "Alarm is back to OK", error: undefined }),
        ),
      ]);
      const after = await o.listProblems({});
      const again = await o.ingest([msg(acc, alarm())]);
      return { opened, resolved, after, again };
    });
    const id = out.opened.opened[0] ?? "";
    expect(out.resolved).toEqual({ opened: [], updated: [id], ignored: 0 });
    expect(out.after[0]).toMatchObject({ id, state: "resolved", summary: "Alarm is back to OK" });
    expect(out.again.opened).toHaveLength(1);
    expect(out.again.opened[0]).not.toBe(id);
  });

  it("ignores a resolve with no fingerprint or nothing open, and never closes a floor", async () => {
    const acc = uid("acc");
    const r = await inDO(acc, async (o) => {
      await o.ingest([msg(acc, event({ route: "/api/checkout/pay" }))]);
      return o.ingest([
        msg(acc, event({ type: "resolve", error: undefined, route: undefined })),
        msg(acc, event({ type: "resolve", fingerprint: "cw:nothing-open", error: undefined })),
        msg(acc, event({ type: "resolve", fingerprint: "payments_failing", error: undefined })),
      ]);
    });
    expect(r).toEqual({ opened: [], updated: [], ignored: 3 });
  });
});
