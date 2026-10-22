import { describe, expect, it } from "vitest";
import { event, inDO, maya, msg, uid } from "./fixtures.js";

const MIN = 60_000;

// B1 (walkthrough, 22 Oct): a failed fix started a second Escalate run next to the first, and every
// page went out twice. One escalation at a time per problem.
describe("escalation claim", () => {
  it("a second run for the same problem stands down while the first holds it", async () => {
    const out = await inDO(uid("acc"), async (o) => {
      const a = await o.claimEscalation("prb_1", "esc_a", "wake", 10 * MIN);
      const b = await o.claimEscalation("prb_1", "esc_b", "wake", 10 * MIN);
      const again = await o.claimEscalation("prb_1", "esc_a", "wake", 10 * MIN);
      const other = await o.claimEscalation("prb_2", "esc_b", "wake", 10 * MIN);
      return { a, b, again, other };
    });
    expect(out.a).toEqual({ go: true, holder: "esc_a" });
    expect(out.b).toEqual({ go: false, holder: "esc_a" });
    expect(out.again.go).toBe(true); // the holder's step retries stay idempotent
    expect(out.other.go).toBe(true);
  });

  it("after release, or once the holder's lease runs out, the next run pages", async () => {
    const out = await inDO(uid("acc"), async (o, { clock }) => {
      await o.claimEscalation("prb_1", "esc_a", "wake", 10 * MIN);
      await o.releaseEscalation("prb_1", "esc_b"); // not the holder: no effect
      const stillHeld = await o.claimEscalation("prb_1", "esc_b", "wake", 10 * MIN);
      await o.releaseEscalation("prb_1", "esc_a");
      const afterRelease = await o.claimEscalation("prb_1", "esc_b", "wake", 10 * MIN);
      clock.t += 11 * MIN; // esc_b died without releasing
      const afterLease = await o.claimEscalation("prb_1", "esc_c", "wake", 10 * MIN);
      return { stillHeld, afterRelease, afterLease };
    });
    expect(out.stillHeld.go).toBe(false);
    expect(out.afterRelease.go).toBe(true);
    expect(out.afterLease).toEqual({ go: true, holder: "esc_c" });
  });

  it("a wake run takes over from a tell run; a tell run never displaces a wake run", async () => {
    const out = await inDO(uid("acc"), async (o) => {
      await o.claimEscalation("prb_1", "esc_tell", "tell", 60 * MIN);
      const wake = await o.claimEscalation("prb_1", "esc_wake", "wake", 10 * MIN);
      const tellBack = await o.claimEscalation("prb_1", "esc_tell", "tell", 60 * MIN);
      return { wake, tellBack };
    });
    expect(out.wake.go).toBe(true);
    expect(out.tellBack).toEqual({ go: false, holder: "esc_wake" });
  });

  it("C5: a wake taking over from a tell (running or just finished) learns who the tell reached", async () => {
    const acc = uid("acc");
    const out = await inDO(acc, async (o, { clock }) => {
      await o.upsertPerson(maya);
      const pid = (await o.ingest([msg(acc, event({ route: "/api/products" }))])).opened[0] ?? "";
      await o.claimEscalation(pid, "esc_t", "tell", 10 * MIN);
      await o.recordDelivery(pid, {
        personId: "per_maya",
        channelKind: "push_ios",
        ok: true,
        at: clock.t,
        key: "esc_t:0:tell:chn_p",
      });
      await o.recordDelivery(pid, {
        personId: "per_maya",
        channelKind: "email",
        ok: false,
        at: clock.t,
        key: "esc_t:0:tell:chn_e",
      });
      await o.recordDelivery(pid, {
        personId: "per_maya",
        channelKind: "slack",
        ok: true,
        at: clock.t,
        key: "other:0:x",
      });
      await o.releaseEscalation(pid, "esc_t"); // the tell finished before the floor crossed
      const wake = await o.claimEscalation(pid, "esc_w", "wake", 10 * MIN);
      const again = await o.claimEscalation(pid, "esc_w", "wake", 10 * MIN);
      return { wake, again };
    });
    expect(out.wake).toEqual({
      go: true,
      holder: "esc_w",
      alreadyReached: [{ personId: "per_maya", channelKind: "push_ios" }],
    });
    expect(out.again.alreadyReached).toBeUndefined();
  });
});
