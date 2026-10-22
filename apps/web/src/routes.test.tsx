import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ROUTES } from "./App";
import { createApi } from "./api";
import { seed } from "./mock/data";
import { renderApp } from "./test-utils";

/** Smoke: every route renders its main heading on the mock api, with no error shown. */
const HEADINGS: Record<(typeof ROUTES)[number], string | RegExp> = {
  "/": "Your app has a night shift now.",
  "/signup": "Create your account",
  "/login": "Log in",
  "/auth/verify": "Sign in to Pagerless",
  "/setup": "Connect your app",
  "/setup/people": "Who should we wake?",
  "/setup/helper": "How much can your helper do without asking?",
  "/home": /^(Hello|Good morning|Good afternoon|Good evening), Maya$/,
  "/problems": "Problems",
  "/problems/prb_payments": "Payments stopped working",
  "/apps": "Apps",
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
    expect(screen.getAllByText("1 NEEDS YOU HELPER FIXED 12 TODAY", { selector: ".sr-only" })).toHaveLength(1);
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
    expect(await screen.findByText("ALL GOOD HELPER FIXED 12 TODAY", { selector: ".sr-only" })).toBeInTheDocument();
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

  it("apps lists each app with its host", async () => {
    renderApp("/apps");
    expect(await screen.findByText("Maya's Shop")).toBeInTheDocument();
    expect(screen.getByText("Up 7 days · Vercel")).toBeInTheDocument();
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
    expect(screen.getByText("Time from page to your answer: 9 sec in total.")).toBeInTheDocument();
  });

  it("weekly report shows time spent as minutes and seconds (bug #15)", async () => {
    const state = seed();
    state.weekly = { ...state.weekly, secondsSpent: 411 };
    renderApp("/weekly", { mock: { state } });
    expect(await screen.findByText("Time from page to your answer: 6 min 51 sec in total.")).toBeInTheDocument();
  });

  it("plan says Free is you + 1 backup and shows people used of the cap (D-12)", async () => {
    renderApp("/plan");
    expect(await screen.findByText("You + 1 backup · 3 apps · unlimited fixes")).toBeInTheDocument();
    expect(screen.getByText("2 of 2 people · 3 apps")).toBeInTheDocument();
    expect(screen.getByText("FREE PLAN: FULL 2/2 PEOPLE, 3/3 APPS", { selector: ".sr-only" })).toBeInTheDocument();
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
