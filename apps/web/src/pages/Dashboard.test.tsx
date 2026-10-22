import type { Problem } from "@pagerless/schema";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { FeedItem } from "../api";
import { SEED_NOW, seed } from "../mock/data";
import { renderApp } from "../test-utils";
import { groupFeed, groupOutcome, outcomeLabel } from "./Dashboard";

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
});

describe("home bugs from the live demo (22 Oct)", () => {
  it("an open problem groups as 'needs you' even when the server says 'told'", () => {
    const [day] = groupFeed([item("a", "Payments are failing", "told", at(9, 3))], new Set(["prb_a"]));
    expect(day?.groups[0]?.kind).toBe("open");
    expect(outcomeLabel("open", null)).toBe("needs you");
    expect(outcomeLabel("fixed", false)).toBe("closed");
    expect(outcomeLabel("fixed", true)).toBe("handled alone");
  });

  /** The outcome label on the week row for this problem title. */
  async function outcomeOf(title: string) {
    const link = await screen.findByRole("link", { name: title });
    const row = link.closest("li");
    if (!row) throw new Error(`no row for ${title}`);
    return row.querySelector(".outcome");
  }

  it("a: an open problem that needs you says 'needs you', not 'told you'", async () => {
    const state = seed();
    // The server labels an open, un-acked problem "told" (cloud/api feedKind).
    state.feed = [
      {
        id: "prb_payments",
        kind: "told",
        title: "Payments stopped working",
        detail: "4 in 10 fail.",
        at: SEED_NOW,
        problemId: "prb_payments",
      },
      ...state.feed,
    ];
    renderApp("/home", { mock: { state } });
    await screen.findByRole("button", { name: "Yes, undo it" });
    const rows = await screen.findAllByRole("link", { name: "Payments stopped working" });
    const row = rows.map((r) => r.closest("li")).find((li) => li?.classList.contains("story-row"));
    await waitFor(() => expect(row?.querySelector(".outcome")).toHaveTextContent("needs you"));
  });

  it("b: the problem title on the yes/no card always opens the problem", async () => {
    renderApp("/home");
    await screen.findByRole("button", { name: "Yes, undo it" });
    const card = screen.getByRole("region", { name: "Payments stopped working" });
    expect(within(card).getByRole("link", { name: "Payments stopped working" })).toHaveAttribute(
      "href",
      "/problems/prb_payments",
    );
  });

  it("c: a problem closed by hand is not 'handled alone'; one the helper fixed is", async () => {
    const state = seed();
    const closed = {
      ...(state.problems[1] as Problem),
      id: "prb_hand",
      title: "Checkout test problem",
      summary: "Closed by make e2e",
    };
    state.problems.push(closed);
    state.feed = [
      {
        id: "prb_hand",
        kind: "fixed",
        title: closed.title,
        detail: "Closed by make e2e",
        at: SEED_NOW - 60_000,
        problemId: "prb_hand",
      },
      ...state.feed,
    ];
    renderApp("/home", { mock: { state } });
    const hand = await outcomeOf("Checkout test problem");
    await waitFor(() => expect(hand).toHaveTextContent("closed"));
    expect(hand).not.toHaveTextContent("handled alone");
    const slow = await outcomeOf("Shop got slow during a sale");
    await waitFor(() => expect(slow).toHaveTextContent("handled alone"));
  });

  it("j: a grouped row's outcome speaks for every member, not just the first", async () => {
    expect(groupOutcome([true, true])).toBe("handled alone");
    expect(groupOutcome([false])).toBe("closed");
    expect(groupOutcome([true, false, false])).toBe("1 alone, 2 closed");
    const state = seed();
    const hand = { ...(state.problems[1] as Problem), id: "prb_hand", summary: "Closed by make e2e" };
    state.problems.push(hand);
    // Same title, same "fixed" kind, same day: the server sends both; the row groups them.
    state.feed = [
      {
        id: "prb_hand",
        kind: "fixed",
        title: hand.title,
        detail: "Closed by make e2e",
        at: hand.openedAt + 60_000,
        problemId: "prb_hand",
      },
      ...state.feed,
    ];
    renderApp("/home", { mock: { state } });
    const link = await screen.findByRole("link", { name: `${hand.title}, 2 times` });
    const row = link.closest("li");
    await waitFor(() => expect(row?.querySelector(".outcome")).toHaveTextContent("1 alone, 1 closed"));
    expect(row).toHaveTextContent("Latest: Closed by make e2e");
  });
});
