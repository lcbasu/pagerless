import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ROUTES } from "./App";
import { createApi } from "./api";
import { SEED_NOW, seed } from "./mock/data";
import { createMockServer } from "./mock/server";
import { renderApp } from "./test-utils";

/** Smoke: every route renders its main heading on the mock api, with no error shown. */
const HEADINGS: Record<(typeof ROUTES)[number], string | RegExp> = {
  "/": /^(Hello|Good morning|Good afternoon|Good evening), Maya$/,
  "/signup": "Create your account",
  "/login": "Log in",
  "/auth/verify": "Sign in to Pagerless",
  "/connect?code=BCDF-GHJK": "Connect proofsource?",
  "/setup": "Connect your app",
  "/setup/people": "Who should we wake?",
  "/setup/helper": "How much can your helper do without asking?",
  "/home": /^(Hello|Good morning|Good afternoon|Good evening), Maya$/,
  "/problems": "Problems",
  "/problems/prb_payments": "Payments stopped working",
  "/apps": "Apps",
  "/apps/prj_shop": "Maya's Shop",
  "/apps/prj_shop/services/checkout": "checkout",
  "/rules": "What your helper may do",
  "/people": "Who should we wake?",
  "/alerts": "Alerts",
  "/plan": "Plan",
  "/weekly": "This week",
};

describe("every route renders in mock mode", () => {
  it.each(ROUTES)("%s", async (path) => {
    renderApp(path);
    expect(await screen.findByRole("heading", { level: 1, name: HEADINGS[path] })).toBeInTheDocument();
    // Let the remaining requests settle, then make sure none of them failed.
    await waitFor(() =>
      expect(screen.queryAllByRole("status").filter((s) => s.textContent?.endsWith("…"))).toEqual([]),
    );
    expect(screen.queryByText(/Something went wrong|couldn't read/)).not.toBeInTheDocument();
  });

  it("unknown paths show a friendly not-found page", async () => {
    renderApp("/nope");
    expect(await screen.findByRole("heading", { name: "We can't find that page" })).toBeInTheDocument();
  });
});

describe("screens with data", () => {
  it("home shows the LCD hello, three stats and the week feed", async () => {
    renderApp("/home");
    expect(await screen.findByText("Shop got slow during a sale")).toBeInTheDocument();
    expect(screen.getByText("fixed by your helper").previousSibling).toHaveTextContent("148");
    expect(screen.getByText("Order emails stuck")).toBeInTheDocument();
    expect(screen.getByText("Nightly backup ran 12 minutes late")).toBeInTheDocument();
    // Design v2: the decision is on the card (no "Open" link in front of it), and the top-bar pager carries status.
    expect(await screen.findByRole("heading", { name: "Payments stopped working" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Yes, undo it" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Problems, 1 open" })).toBeInTheDocument();
    // The pager leads with what needs you; the week heading carries the total.
    expect(screen.getAllByText("1 NEEDS YOU HELPER FIXED 0 TODAY", { selector: ".sr-only" })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "This week · 152 problems" })).toBeInTheDocument();
  });

  it("home uses the explicit counts: fixed by your helper, needed you, and the resolved total (bug #18)", async () => {
    // Regression (walkthrough, 22 Oct): Maya approved 3 fixes and the helper did 1 alone. The old
    // fields read 0 and 0 on a server that only fills the explicit ones correctly.
    const state = seed();
    state.stats = { fixed: 0, told: 0, needed: 0, resolved: 4, fixedByHelper: 1, neededYou: 3 };
    renderApp("/home", { mock: { state } });
    expect(await screen.findByRole("heading", { name: "This week · 4 problems" })).toBeInTheDocument();
    expect(screen.getByText("fixed by your helper").previousSibling).toHaveTextContent("1");
    expect(screen.getByText("needed you").previousSibling).toHaveTextContent("3");
  });

  it("home never says 'you haven't been needed' when the stats say you were (bug #4)", async () => {
    const state = seed();
    state.problems = state.problems.map((p) => ({ ...p, state: "resolved" as const }));
    state.stats = { fixed: 1, told: 0, needed: 3, resolved: 4, fixedByHelper: 1, neededYou: 3 };
    renderApp("/home", { mock: { state } });
    expect(await screen.findByText("ALL GOOD HELPER FIXED 0 TODAY", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByText("needed you").previousSibling).toHaveTextContent("3");
    expect(screen.queryByText(/haven't been needed/)).not.toBeInTheDocument();
  });

  it("f: the top-bar pager says FIXING NOW, not ALL GOOD, while a fix runs", async () => {
    const state = seed();
    state.problems = state.problems.map((p) => (p.id === "prb_payments" ? { ...p, state: "fixing" as const } : p));
    renderApp("/apps", { mock: { state } });
    expect(await screen.findByRole("link", { name: "Status: fixing now" })).toHaveTextContent("FIXING NOW");
    expect(screen.queryByRole("link", { name: "Status: all good" })).not.toBeInTheDocument();
  });

  it("an owner's browser sets the account time zone once; a member's never does", async () => {
    const { server, fetchSpy } = renderApp("/home", { deps: { timeZone: () => "Asia/Kolkata" } });
    await waitFor(() => expect(server.state.settings.timeZone).toBe("Asia/Kolkata"));
    const puts = () => fetchSpy.mock.calls.filter(([u, i]) => String(u) === "/v1/settings" && i?.method === "PUT");
    expect(puts()).toHaveLength(1);

    const state = seed();
    state.me = { ...state.me, person: { ...state.me.person, role: "member" } };
    const member = renderApp("/home", { mock: { state }, deps: { timeZone: () => "Asia/Kolkata" } });
    await screen.findAllByText(/NEEDS YOU/);
    expect(member.server.state.settings.timeZone).toBeNull();
    expect(member.fetchSpy.mock.calls.some(([u]) => String(u) === "/v1/settings")).toBe(false);
  });

  it("1+2: problems say Closed for a hand close, show the ask on open rows, and count closes, not fixes", async () => {
    const state = seed();
    const [, slow] = state.problems;
    if (!slow) throw new Error("seed");
    state.problems.push({ ...slow, id: "prb_hand", title: "Payments stopped working", summary: "Closed by make e2e" });
    renderApp("/problems", { mock: { state } });
    expect(await screen.findByText("Undo the 3:08 update?")).toBeInTheDocument();
    const hand = (await screen.findByText("Closed by make e2e")).closest("li");
    expect(hand?.querySelector(".st")).toHaveTextContent("Closed");
    expect(await screen.findAllByText("Your helper fixed it alone")).toHaveLength(2);
    expect(screen.getByText(/^1 NEEDS YOU \d+ CLOSED/, { selector: ".sr-only" })).toBeInTheDocument();
  });

  it("3: home rows show when the problem started, like Problems", async () => {
    const state = seed();
    // The feed's time is last seen (21:40); the problem opened at 19:40.
    state.feed = state.feed.map((f) => (f.problemId === "prb_slow" ? { ...f, at: f.at + 2 * 3_600_000 } : f));
    renderApp("/home", { mock: { state } });
    const row = (await screen.findByRole("link", { name: "Shop got slow during a sale" })).closest("li");
    expect(row?.querySelector("time")).toHaveTextContent("7:40");
  });

  it("C1: home's 'fixed today' counts only fix logs: your yes, else the helper alone; hand closes count for neither", async () => {
    const state = seed();
    const [, slow] = state.problems;
    if (!slow) throw new Error("seed");
    const today = SEED_NOW - 60_000;
    const closed = (id: string) => ({ ...slow, id, state: "resolved" as const, resolvedAt: today });
    state.problems = [closed("prb_alone"), closed("prb_hand"), closed("prb_yes")];
    const base = state.actions[0];
    if (!base) throw new Error("seed");
    const done = (id: string, problemId: string, yes: boolean) => ({
      ...base,
      id,
      problemId,
      state: "done" as const,
      approval: yes ? { personId: "per_maya", at: today, method: "passkey" as const } : null,
    });
    state.actions = [done("a1", "prb_alone", false)];
    state.today = { resolved: 3, fixedByHelper: 2, neededYou: 1 };
    const first = renderApp("/home", { mock: { state } });
    expect(await screen.findByText("ALL GOOD HELPER FIXED 1 TODAY", { selector: ".sr-only" })).toBeInTheDocument();
    first.unmount();

    state.actions = [done("a1", "prb_alone", false), done("a2", "prb_yes", true)];
    renderApp("/home", { mock: { state } });
    expect(await screen.findByText("ALL GOOD YOU FIXED 1 TODAY", { selector: ".sr-only" })).toBeInTheDocument();
  });

  it("G1: when the feed holds fewer problems than the week's count, the list ends with 'N more · See all'", async () => {
    const state = seed();
    // 152 this week (148 resolved + 4 told); the feed sends 3.
    renderApp("/home", { mock: { state } });
    expect(await screen.findByRole("heading", { name: "This week · 152 problems" })).toBeInTheDocument();
    const more = screen.getByText(/^149 more this week/);
    expect(within(more).getByRole("link", { name: "See all" })).toHaveAttribute("href", "/problems");
  });

  it("G1: no 'more' line when the list shows them all", async () => {
    const state = seed();
    state.stats = { fixed: 2, told: 1, needed: 0, resolved: 2, fixedByHelper: 2, neededYou: 0 };
    renderApp("/home", { mock: { state } });
    expect(await screen.findByRole("heading", { name: "This week · 3 problems" })).toBeInTheDocument();
    expect(screen.queryByText(/more this week/)).not.toBeInTheDocument();
  });

  it("E1: the top-bar chip is unlit, never ALL GOOD, until the problems are loaded", async () => {
    const server = createMockServer({ now: () => SEED_NOW });
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const slowProblems: typeof fetch = async (input, init) => {
      if (String(input) === "/v1/problems") await held;
      return server.fetch(input, init);
    };
    renderApp("/apps", { deps: { api: createApi({ fetch: slowProblems }) } });
    const chip = await screen.findByRole("link", { name: "Status: loading" });
    expect(chip).toHaveTextContent("...");
    expect(chip.querySelector("[data-tone]")).toHaveAttribute("data-tone", "off");
    expect(screen.queryByText("ALL GOOD")).not.toBeInTheDocument();
    release();
    expect(await screen.findByRole("link", { name: "Problems, 1 open" })).toHaveTextContent("1 NEEDS YOU");
  });

  it("D1: home shows no count or nameless greeting before today's fix logs are in", async () => {
    const state = seed();
    const [, slow] = state.problems;
    const base = state.actions[0];
    if (!slow || !base) throw new Error("seed");
    state.problems = [{ ...slow, id: "prb_yes", state: "resolved", resolvedAt: SEED_NOW - 60_000 }];
    state.actions = [
      {
        ...base,
        id: "a2",
        problemId: "prb_yes",
        state: "done",
        approval: { personId: "per_maya", at: SEED_NOW, method: "passkey" },
      },
    ];
    const server = createMockServer({ now: () => SEED_NOW, state });
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const slowLogs: typeof fetch = async (input, init) => {
      if (String(input) === "/v1/problems/prb_yes") await held;
      return server.fetch(input, init);
    };
    renderApp("/home", { deps: { api: createApi({ fetch: slowLogs }) } });
    // Everything else has loaded; the fix log hasn't.
    await screen.findByText("Loading your week…");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/FIXED/, { selector: ".sr-only" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    release();
    expect(await screen.findByText("ALL GOOD YOU FIXED 1 TODAY", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: /, Maya$/ })).toBeInTheDocument();
  });

  it("C2: the home card after a failed fix says so and offers Open", async () => {
    const state = seed();
    state.actions = state.actions.map((a) => (a.id === "act_undo" ? { ...a, state: "failed" as const } : a));
    renderApp("/home", { mock: { state } });
    const card = await screen.findByRole("region", { name: "Payments stopped working" });
    expect(await within(card).findByText("The fix failed. Needs you.")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "Open" })).toHaveAttribute("href", "/problems/prb_payments");
  });

  it("9: home never says 'Apps up 0 days'", async () => {
    renderApp("/home");
    expect(await screen.findByText("No outage in 7 days")).toBeInTheDocument();
    expect(screen.queryByText(/Apps up 0 days/)).not.toBeInTheDocument();
  });

  it("5+6: alerts lists every channel per person (email too); people links there instead", async () => {
    const state = seed();
    state.channels.push({
      id: "chn_email",
      kind: "email",
      personId: "per_sam",
      config: {},
      levels: ["tell"],
      lastTestAt: null,
      lastTestOk: null,
    });
    renderApp("/alerts", { mock: { state } });
    expect(await screen.findByRole("checkbox", { name: /Email · Sam/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Phone · Maya/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Slack · Everyone/ })).not.toBeChecked();
    // Pager and list agree: 3 channels on, one not tested.
    expect(screen.getByText("3 CHANNELS ON NOT TESTED YET", { selector: ".sr-only" })).toBeInTheDocument();
  });

  it("6: people has no channel list, just a link to Alerts", async () => {
    renderApp("/people");
    const main = await screen.findByRole("main");
    expect(await within(main).findByRole("link", { name: "Alerts" })).toHaveAttribute("href", "/alerts");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("apps lists each app with its host", async () => {
    renderApp("/apps");
    expect(await screen.findByText("Maya's Shop")).toBeInTheDocument();
    // 4: Maya's Shop has an open problem, so it is failing, not "up".
    expect(screen.getByText("Failing: 1 problem open · Vercel")).toBeInTheDocument();
    expect(screen.getByText("MAYA'S SHOP FAILING 1 PROBLEM OPEN", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByText("Up 30 days · Railway")).toBeInTheDocument();
    expect(screen.getByText("Paused by you")).toBeInTheDocument();
  });

  it("alerts can send a test", async () => {
    renderApp("/alerts");
    expect(await screen.findByText("Payments down, Shop down, Can't log in")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send a test" }));
    expect(await screen.findByText("Test sent. Check your phone.")).toBeInTheDocument();
  });

  it("weekly report is one pager", async () => {
    renderApp("/weekly");
    expect(
      await screen.findByText("HELPER FIXED 213 YOU ANSWERED 1 PAGE", { selector: ".sr-only" }),
    ).toBeInTheDocument();
    // 8: the week's dates and the time in plain words; two pager lines.
    expect(screen.getByText("15–22 Oct · 9 sec from page to your answer")).toBeInTheDocument();
  });

  it("weekly report shows time spent as minutes and seconds (bug #15)", async () => {
    const state = seed();
    state.weekly = { ...state.weekly, secondsSpent: 411 };
    renderApp("/weekly", { mock: { state } });
    expect(await screen.findByText("15–22 Oct · 6 min 51 sec from page to your answer")).toBeInTheDocument();
  });

  it("plan says Free is you + 1 backup and shows people used of the cap (D-12)", async () => {
    renderApp("/plan");
    expect(await screen.findByText("You + 1 backup · 3 apps · unlimited fixes")).toBeInTheDocument();
    expect(screen.getByText("2 of 2 people · 3 apps")).toBeInTheDocument();
    expect(screen.getByText("FREE PLAN PEOPLE 2/2, APPS 3/3", { selector: ".sr-only" })).toBeInTheDocument();
  });

  it("plan upgrade goes to checkout", async () => {
    const { deps } = renderApp("/plan");
    await userEvent.click(await screen.findByRole("button", { name: "Upgrade" }));
    await waitFor(() => expect(deps.redirect).toHaveBeenCalledWith("https://example.com/checkout/mock"));
  });

  it("a signed-out visitor is sent to log in", async () => {
    const signedOut = async () =>
      new Response(JSON.stringify({ error: { code: "signed_out", message: "Please log in." } }), { status: 401 });
    renderApp("/home", { deps: { api: createApi({ fetch: signedOut }) } });
    expect(await screen.findByRole("heading", { name: "Log in" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Log in with Face ID" })).toBeInTheDocument();
  });
});
