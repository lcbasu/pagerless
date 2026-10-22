import { describe, expect, it } from "vitest";
import { deliveryText, FLOOR_WAKE_FOR, groupedMilestone, wholeDays, withFloors } from "./timeline.js";

describe("timeline words", () => {
  it("grouped milestones fire once per power of ten", () => {
    expect(groupedMilestone(0, 3)).toBeNull();
    expect(groupedMilestone(9, 10)).toBe(10);
    expect(groupedMilestone(10, 11)).toBeNull();
    expect(groupedMilestone(95, 1200)).toBe(1200);
    expect(groupedMilestone(5, 5)).toBeNull();
  });
  it("deliveries in plain words", () => {
    expect(deliveryText("Maya", "push_ios", true)).toBe("Paged Maya by iPhone push");
    expect(deliveryText("Maya", "call", true)).toBe("Called Maya");
    expect(deliveryText("Sam", "slack", false)).toBe("Couldn't reach Sam by Slack");
  });
  it("floors always stay in the wake-for list, without duplicates", () => {
    expect(withFloors(["payments down", "Signups broken", " "])).toEqual([...FLOOR_WAKE_FOR, "Signups broken"]);
  });
  it("whole days never go negative", () => {
    expect(wholeDays(10, 0)).toBe(0);
    expect(wholeDays(0, 86_400_000 * 2.5)).toBe(2);
  });
});
