import type { Channel, Person, Version } from "@pagerless/schema";
import { describe, expect, it } from "vitest";
import { envCredentials, MissingCredentials } from "./credentials.js";
import { seconds } from "./env.js";
import { viewOf } from "./escalate.js";
import {
  type ActionView,
  capacityFactor,
  gate,
  pickUndoTarget,
  REVERT_RULES,
  RUNNABLE_KINDS,
  updateName,
} from "./fix.js";
import {
  channelsFor,
  escalationOrder,
  messages,
  type ProblemView,
  plainDuration,
  quietConfig,
  quietUntil,
} from "./plan.js";

const person = (id: string, order: number): Person => ({
  id,
  name: id,
  email: `${id}@example.com`,
  role: "member",
  order,
  phoneE164: null,
});
const ch = (id: string, personId: string | null, kind: Channel["kind"], levels: Channel["levels"]): Channel => ({
  id,
  kind,
  personId,
  config: {},
  levels,
  lastTestAt: null,
  lastTestOk: null,
});

describe("escalationOrder", () => {
  it("sorts by order then id", () => {
    expect(escalationOrder([person("b", 1), person("z", 0), person("a", 1)]).map((p) => p.id)).toEqual(["z", "a", "b"]);
  });
});

describe("channelsFor", () => {
  const chans = [
    ch("mail", "p", "email", ["wake", "tell"]),
    ch("call", "p", "call", ["wake"]),
    ch("push", "p", "push_ios", ["wake", "tell"]),
    ch("slack", null, "slack", ["wake"]),
    ch("other", "q", "push_ios", ["wake"]),
  ];
  const p = person("p", 0);
  it("puts push first, includes shared only when asked, excludes calls", () => {
    expect(channelsFor(chans, p, "wake", { includeShared: true, calls: false }).map((c) => c.id)).toEqual([
      "push",
      "slack",
      "mail",
    ]);
    expect(channelsFor(chans, p, "wake", { includeShared: false, calls: false }).map((c) => c.id)).toEqual([
      "push",
      "mail",
    ]);
  });
  it("selects only call channels for calls, and respects levels", () => {
    expect(channelsFor(chans, p, "wake", { includeShared: true, calls: true }).map((c) => c.id)).toEqual(["call"]);
    expect(channelsFor(chans, p, "tell", { includeShared: true, calls: true })).toEqual([]);
  });
  it("#7: skips channel kinds deliver can't send (web), so they are neither sent nor failed", () => {
    const withWeb = [ch("web", "p", "web", ["wake", "tell"]), ...chans];
    expect(channelsFor(withWeb, p, "wake", { includeShared: false, calls: false }).map((c) => c.id)).toEqual([
      "push",
      "mail",
    ]);
    expect(channelsFor(withWeb, p, "tell", { includeShared: false, calls: false }).map((c) => c.id)).toEqual([
      "push",
      "mail",
    ]);
  });
});

describe("quietConfig", () => {
  const account = { start: "22:00", end: "07:00", tz: "Europe/London" };
  it("the channel's own quiet hours win over the account's", () => {
    const own = { quietStart: "01:00", quietEnd: "02:00", tz: "UTC", url: "x" };
    expect(quietConfig(own, account)).toBe(own);
  });
  it("falls back to the account's quiet hours, else none", () => {
    expect(quietConfig({ url: "x" }, account)).toEqual({
      url: "x",
      quietStart: "22:00",
      quietEnd: "07:00",
      tz: "Europe/London",
    });
    expect(quietConfig({ url: "x" }, null)).toEqual({ url: "x" });
  });
});

describe("quietUntil", () => {
  const at = (h: number, m = 0) => Date.UTC(2026, 9, 22, h, m, 30);
  const night = { quietStart: "23:00", quietEnd: "07:00" };
  it("returns the end of an overnight window when inside it", () => {
    expect(quietUntil(night, at(23, 30))).toBe(Date.UTC(2026, 9, 23, 7, 0));
    expect(quietUntil(night, at(3))).toBe(Date.UTC(2026, 9, 22, 7, 0));
  });
  it("returns null outside the window or when not configured", () => {
    expect(quietUntil(night, at(7))).toBeNull();
    expect(quietUntil(night, at(12))).toBeNull();
    expect(quietUntil({}, at(3))).toBeNull();
    expect(quietUntil({ quietStart: "25:00", quietEnd: "07:00" }, at(3))).toBeNull();
  });
  it("uses the channel's time zone", () => {
    // 21:30 UTC is 23:30 in Berlin (CEST, UTC+2) on 22 Oct 2026.
    expect(quietUntil({ ...night, tz: "Europe/Berlin" }, at(21, 30))).toBe(Date.UTC(2026, 9, 23, 5, 0));
  });
  it("falls back to UTC for an unknown zone instead of dropping quiet hours", () => {
    expect(quietUntil({ ...night, tz: "Mars/Olympus" }, at(3))).toBe(Date.UTC(2026, 9, 22, 7, 0));
  });
});

describe("pickUndoTarget", () => {
  const v = (id: string, createdAt: number, live = false): Version => ({ id, createdAt, label: id, live });
  it("picks the newest version older than live", () => {
    const r = pickUndoTarget([v("v1", 1), v("v3", 3, true), v("v2", 2)], null);
    expect(r).toEqual({ from: v("v3", 3, true), to: v("v2", 2) });
  });
  it("honours an explicit target and rejects bad ones", () => {
    expect(pickUndoTarget([v("v1", 1), v("v2", 2, true)], "v1")).toMatchObject({ to: { id: "v1" } });
    expect(pickUndoTarget([v("v1", 1), v("v2", 2, true)], "v9")).toHaveProperty("error");
    expect(pickUndoTarget([v("v1", 1), v("v2", 2, true)], "v2")).toHaveProperty("error");
    expect(pickUndoTarget([v("v1", 1, true)], null)).toHaveProperty("error");
    expect(pickUndoTarget([v("v1", 1)], null)).toHaveProperty("error");
  });
  it("B2: the blamed update is no longer live (live is older): gone, not 'no earlier update'", () => {
    // Walkthrough, 22 Oct: v2 was already undone, live was v1, the undo failed and paged everyone.
    expect(pickUndoTarget([v("v1", 1, true), v("v2", 2)], null, "v2")).toEqual({ gone: v("v2", 2) });
    // Labels match on the release name too ("v2: new checkout").
    const labelled = { ...v("dpl_2", 2), label: "v2: new checkout" };
    expect(pickUndoTarget([v("dpl_1", 1, true), labelled], null, "v2")).toEqual({ gone: labelled });
    expect(pickUndoTarget([v("dpl_1", 1, true), { ...v("dpl_2", 2), label: "v20" }], null, "v2")).toHaveProperty(
      "error",
    );
    // Still live, or live is newer: the normal undo.
    expect(pickUndoTarget([v("v1", 1), v("v2", 2, true)], null, "v2")).toMatchObject({ to: { id: "v1" } });
    expect(pickUndoTarget([v("v1", 1), v("v2", 2), v("v3", 3, true)], null, "v2")).toMatchObject({ to: { id: "v2" } });
  });
  it("updateName names the update from the fix title", () => {
    expect(updateName("Undo the 10:29 update")).toBe("The 10:29 update");
    expect(updateName("Undo the latest update")).toBe("The latest update");
    expect(updateName("Go back")).toBe("That update");
  });
});

describe("gate", () => {
  const base: ActionView = {
    id: "a",
    problemId: "p",
    kind: "restart",
    title: "Restart",
    state: "proposed",
    policy: "ask",
    reversible: true,
    target: null,
    toVersionId: null,
    factor: null,
    reported: null,
    problemOpenedAt: null,
  };
  it("runs approved actions and alone actions that are proposed", () => {
    expect(gate({ ...base, state: "approved" })).toBe("run");
    expect(gate({ ...base, policy: "alone" })).toBe("run");
  });
  it("skips anything waiting, rejected or already run", () => {
    for (const state of ["proposed", "awaiting_approval", "rejected", "running", "done", "failed"] as const) {
      expect(gate({ ...base, state })).toBe("skip");
    }
  });
  it("refuses the never-list regardless of approval", () => {
    expect(gate({ ...base, kind: "data_change", state: "approved", policy: "alone" })).toBe("refuse");
    expect(gate({ ...base, policy: "never", state: "approved" })).toBe("refuse");
  });
  it("clamps capacity factors", () => {
    expect(capacityFactor({ ...base, factor: null })).toBe(2);
    expect(capacityFactor({ ...base, factor: 50 })).toBe(10);
    expect(capacityFactor({ ...base, factor: 0.2 })).toBe(1);
  });
});

describe("envCredentials", () => {
  it("reads the JSON map, then per-connection secrets", async () => {
    const c = envCredentials({ PL_CONNECTIONS: '{"con_a":"tok-a"}', PL_CONN_CON_B: "tok-b" });
    await expect(c.accessToken("con_a")).resolves.toBe("tok-a");
    await expect(c.accessToken("con_b")).resolves.toBe("tok-b");
    await expect(c.accessToken("con_c")).rejects.toBeInstanceOf(MissingCredentials);
    await expect(c.accessToken("../etc")).rejects.toBeInstanceOf(MissingCredentials);
  });
  it("rejects a malformed map loudly", () => {
    expect(() => envCredentials({ PL_CONNECTIONS: "[1]" })).toThrow(TypeError);
  });
});

describe("helpers", () => {
  it("seconds() never disables a timer on bad config", () => {
    expect(seconds(undefined, 300)).toBe(300);
    expect(seconds("5", 300)).toBe(5);
    expect(seconds("0", 300)).toBe(300);
    expect(seconds("abc", 300)).toBe(300);
  });
  it("plainDuration speaks plainly", () => {
    expect(plainDuration(1)).toBe("1 second");
    expect(plainDuration(9)).toBe("9 seconds");
    expect(plainDuration(300)).toBe("5 min");
    expect(plainDuration(3900)).toBe("1 h 5 min");
  });
});

describe("REVERT_RULES", () => {
  it("covers every kind Fix runs, and none is ever reverted on a failed verify", () => {
    expect(Object.keys(REVERT_RULES).sort()).toEqual([...RUNNABLE_KINDS].sort());
    for (const k of RUNNABLE_KINDS) expect(REVERT_RULES[k].onFailedVerify).toBe("keep");
  });

  it("only add_capacity may be scaled back, and only after recovery", () => {
    expect(REVERT_RULES.undo_update.onRecovered).toBe("nothing");
    expect(REVERT_RULES.restart.onRecovered).toBe("nothing");
    expect(REVERT_RULES.add_capacity.onRecovered).toBe("scale_back_allowed");
  });

  it("says in plain words what was kept and that someone was woken", () => {
    expect(REVERT_RULES.undo_update.kept).toBe("The undo didn't stop the errors; I left it in place and woke you.");
    for (const k of RUNNABLE_KINDS) expect(REVERT_RULES[k].kept).toMatch(/woke you\.$/);
  });
});

describe("messages", () => {
  const view = (over: Partial<ProblemView> = {}): ProblemView => ({
    id: "prb_1",
    state: "open",
    level: "wake",
    title: "Payments are failing",
    what: "4 in 10 people who try to pay see an error.",
    floor: "payments_failing",
    ...over,
  });

  it("#8: call bodies carry only the message; deliver adds the intro, title and Press 1 once", () => {
    for (const m of [messages.wakeCall(view()), messages.backupCall(view(), [person("Maya", 0)])]) {
      expect(m.body).not.toContain("This is Pagerless");
      expect(m.body).not.toContain("Payments are failing");
      expect(m.body).not.toContain("Press 1");
      expect(m.body).toContain("4 in 10 people who try to pay see an error.");
    }
    expect(messages.backupCall(view(), [person("Maya", 0)]).body).toBe(
      "Maya hasn't answered. 4 in 10 people who try to pay see an error.",
    );
  });

  it('#19: a floor signal at tell level uses the floor\'s plain words, never "no need to drop everything"', () => {
    const m = messages.tell(view({ level: "tell", what: null }));
    expect(m.title).toBe("Payments are failing");
    expect(m.body).toBe("People can't pay right now. Take a look as soon as you can.");
    expect(m.body).not.toMatch(/no need to drop everything/i);
    // Even with a real diagnosis, a floor is never played down.
    expect(messages.tell(view({ level: "tell" })).body).not.toMatch(/no need to drop everything/i);
    // Not a floor: the calm wording stays.
    expect(messages.tell(view({ level: "tell", floor: null, what: "Images load slowly." })).body).toBe(
      "Images load slowly. No need to drop everything; take a look when you can.",
    );
  });

  it("#21: a push carrying Approve / Take over says so, using the fix's title", () => {
    expect(messages.pendingFix(view(), "Undo the 3:08 update", []).body).toBe(
      "4 in 10 people who try to pay see an error. Your helper wants to undo the 3:08 update. Approve it, or take over.",
    );
    const backup = messages.pendingFix(view(), "Undo the 3:08 update", [person("Maya", 0)]);
    expect(backup.title).toBe("Payments are failing");
    expect(backup.body).toMatch(/^Maya hasn't answered\. /);
    expect(backup.body).not.toContain("I'm on it");
  });

  it("#19: with no real diagnosis, a floor's wake push says the floor's plain words", () => {
    expect(messages.wakePush(view({ what: null }), 300).body).toMatch(/^People can't pay right now\. /);
  });
});

describe("viewOf", () => {
  it("#19: the helper's placeholder diagnosis is never used as alert copy", () => {
    const base = {
      id: "prb_1",
      projectId: "prj_1",
      key: "k",
      title: "Payments are failing",
      state: "open" as const,
      decision: {
        level: "tell" as const,
        confidence: 1,
        decidedBy: "floor" as const,
        reason: "",
        floor: "payments_failing" as const,
      },
      eventCount: 1,
      openedAt: 1,
      lastSeenAt: 1,
      ackedAt: null,
      ackedBy: null,
      resolvedAt: null,
      summary: null,
    };
    const placeholder = {
      what: "The helper couldn't diagnose this problem.",
      why: "x",
      plan: [],
      confidence: 0,
      model: "none",
    };
    expect(viewOf({ ...base, diagnosis: placeholder })).toMatchObject({ what: null, floor: "payments_failing" });
    expect(
      viewOf({ ...base, diagnosis: { ...placeholder, what: "Card payments fail.", model: "claude-opus-5-5" } }).what,
    ).toBe("Card payments fail.");
  });
});
