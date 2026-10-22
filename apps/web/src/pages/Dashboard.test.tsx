import { describe, expect, it } from "vitest";
import type { FeedItem } from "../api";
import { groupFeed, weekSentence } from "./Dashboard";

const at = (h: number, m: number) => new Date(2026, 9, 22, h, m).getTime();
const item = (id: string, title: string, kind: FeedItem["kind"], when: number): FeedItem => ({
  id,
  kind,
  title,
  detail: "detail",
  at: when,
  problemId: `prb_${id}`,
});

describe("week story (design rule 5)", () => {
  it("collapses repeats of the same problem and outcome into one line with their times", () => {
    const days = groupFeed([
      item("a", "Payments are failing", "needed", at(8, 51)),
      item("b", "Payments are failing", "needed", at(8, 52)),
      item("c", "Payments are failing", "needed", at(9, 3)),
      item("d", "Backup ran late", "told", at(2, 15)),
    ]);
    expect(days).toHaveLength(1);
    const [pay, backup] = days[0]?.groups ?? [];
    expect(pay?.items.map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(pay?.first).toBe(at(8, 51));
    expect(pay?.last).toBe(at(9, 3));
    expect(backup?.items).toHaveLength(1);
  });

  it("does not merge different outcomes or different days", () => {
    const days = groupFeed([
      item("a", "Payments are failing", "needed", at(9, 3)),
      item("b", "Payments are failing", "fixed", at(9, 1)),
      { ...item("c", "Payments are failing", "needed", at(9, 0)), at: at(9, 0) - 86_400_000 },
    ]);
    expect(days).toHaveLength(2);
    expect(days[0]?.groups).toHaveLength(2);
  });

  it("one sentence from the same counts as the cards", () => {
    expect(weekSentence({ resolved: 4, fixedByHelper: 1, neededYou: 3 }, 0)).toBe(
      "4 problems. You stepped in 3 times. Your helper handled 1 alone.",
    );
    expect(weekSentence({ resolved: 148, fixedByHelper: 148, neededYou: 0 }, 4)).toBe(
      "152 problems. Your helper handled 148 alone. You weren't needed once.",
    );
    expect(weekSentence({ resolved: 0, fixedByHelper: 0, neededYou: 0 }, 0)).toBe("Nothing happened this week.");
  });
});
