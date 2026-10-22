import type { ApprovalProof } from "@pagerless/schema";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createApi } from "../api";
import { type Passkey, PasskeyCancelled, PasskeyUnavailable } from "../lib/passkey";
import { SEED_NOW, seed } from "../mock/data";
import { createMockServer } from "../mock/server";
import { renderApp } from "../test-utils";

const proof: ApprovalProof = {
  method: "passkey",
  credentialId: "cred",
  clientDataJSON: "cd",
  authenticatorData: "ad",
  signature: "sig",
};

function passkeyWith(approve: Passkey["approve"]): Passkey {
  return { approve, login: vi.fn(), register: vi.fn() };
}

/** The (method, path) of every api call, in order. */
function calls(fetchSpy: ReturnType<typeof vi.fn>): string[] {
  return fetchSpy.mock.calls.map(
    ([url, init]) => `${(init as RequestInit | undefined)?.method ?? "GET"} ${String(url)}`,
  );
}

describe("Problem page", () => {
  it("shows what, why, the plan and the ask while waiting for a yes", async () => {
    renderApp("/problems/prb_payments");
    expect(await screen.findByRole("heading", { name: "Payments stopped working" })).toBeInTheDocument();
    expect(screen.getByText(/4 in 10 people who try to pay see an error/)).toBeInTheDocument();
    expect(screen.getByText(/started right after the 3:08 update/)).toBeInTheDocument();
    expect(screen.getByText(/Your shop goes back to how it was at 3:07/)).toBeInTheDocument();
    expect(screen.getByText(/waiting for you/)).toBeInTheDocument();
    const ask = screen.getByRole("region", { name: "Undo the 3:08 update?" });
    expect(within(ask).getByRole("button", { name: "Yes, undo it" })).toBeEnabled();
    expect(within(ask).getByRole("button", { name: "I'll handle it" })).toBeEnabled();
    expect(within(ask).getByRole("button", { name: "Not now" })).toBeEnabled();
    expect(within(ask).getByText(/Your rule: ask before undoing an update/)).toBeInTheDocument();
    const tl = screen.getByRole("region", { name: "What happened" });
    expect(within(tl).getByText("Phone rang Maya. Calls at 3:15 if no answer")).toBeInTheDocument();
  });

  it("approve: challenge → passkey signs that challenge → approve with the proof → fixed screen", async () => {
    const approve = vi.fn<Passkey["approve"]>(async () => proof);
    const { fetchSpy } = renderApp("/problems/prb_payments", { deps: { passkey: passkeyWith(approve) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));

    expect(
      await screen.findByText("FIXED IN 6 MIN 29 SEC YOU TAPPED IN 9 SEC", { selector: ".sr-only" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Payments fixed" })).toBeInTheDocument();
    // D2: the browser tab says the same as the headline.
    await waitFor(() => expect(document.title).toBe("Payments fixed · Pagerless"));
    // C4: one column, and "Back to home" sits in the head under the title, not floating in a side column.
    expect(document.querySelector("main .two")).toBeNull();
    expect(screen.getByRole("link", { name: "Back to home" }).closest(".head")).not.toBeNull();
    expect(approve).toHaveBeenCalledTimes(1);
    // The top-bar pager goes back to all good once the problem is fixed.
    await waitFor(() => expect(screen.getByRole("link", { name: "Status: all good" })).toBeInTheDocument());
    const [challenge] = approve.mock.calls[0] ?? [];
    expect(challenge?.actionId).toBe("act_undo");
    expect(challenge?.challenge).toMatch(/^mock-challenge-act_undo-/);

    const seq = calls(fetchSpy).filter((c) => c.includes("/actions/"));
    expect(seq).toEqual(["POST /v1/actions/act_undo/challenge", "POST /v1/actions/act_undo/approve"]);
    const approveCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith("/approve"));
    expect(JSON.parse(String(approveCall?.[1]?.body))).toEqual({ proof });

    // Follow-ups and the teach-the-rule prompt from screen 9.
    expect(screen.getByText("A proper fix is ready for review")).toBeInTheDocument();
    expect(screen.getByText(/please try again” note/)).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Next time, can your helper undo a bad update without waking you?" }),
    ).toBeInTheDocument();
  });

  it("teach the rule: saves undo_update=alone only for payments failing", async () => {
    const { fetchSpy, server } = renderApp("/problems/prb_payments");
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    await userEvent.click(await screen.findByRole("button", { name: "Yes, do it alone next time" }));
    expect(await screen.findByText(/Next time your helper will undo a bad update alone/)).toBeInTheDocument();
    const put = fetchSpy.mock.calls.find(
      ([u, i]) => String(u) === "/v1/rules" && (i as RequestInit | undefined)?.method === "PUT",
    );
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({
      rule: { kind: "undo_update", mode: "alone", when: { floor: ["payments_failing"] } },
    });
    // The general "undo any other update" rule is untouched.
    expect(server.state.rules.find((r) => r.kind === "undo_update" && !r.when)?.mode).toBe("ask");
  });

  it("a cancelled Face ID changes nothing and says so", async () => {
    const approve = vi.fn<Passkey["approve"]>(async () => {
      throw new PasskeyCancelled();
    });
    const { fetchSpy } = renderApp("/problems/prb_payments", { deps: { passkey: passkeyWith(approve) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Face ID was cancelled. Nothing was changed.");
    expect(calls(fetchSpy)).not.toContain("POST /v1/actions/act_undo/approve");
    expect(screen.getByRole("button", { name: "Yes, undo it" })).toBeEnabled();
  });

  it("a browser that can't do passkeys says so and points to People or the phone (bug #6)", async () => {
    // Regression (walkthrough, 22 Oct): this said "Face ID was cancelled" when nothing was cancelled.
    const approve = vi.fn<Passkey["approve"]>(async () => {
      throw new PasskeyUnavailable();
    });
    const { fetchSpy } = renderApp("/problems/prb_payments", { deps: { passkey: passkeyWith(approve) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("This browser can't use a passkey. Approve from your phone.");
    expect(alert).not.toHaveTextContent(/cancelled/);
    expect(calls(fetchSpy)).not.toContain("POST /v1/actions/act_undo/approve");
    expect(screen.getByRole("button", { name: "Yes, undo it" })).toBeEnabled();
  });

  it("'cancelled' from someone with no passkey at all means no passkey here, not a cancel (bug #6)", async () => {
    const state = seed();
    state.me = { ...state.me, hasPasskey: false };
    const approve = vi.fn<Passkey["approve"]>(async () => {
      throw new PasskeyCancelled();
    });
    renderApp("/problems/prb_payments", { deps: { passkey: passkeyWith(approve) }, mock: { state } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/has no passkey for you\./);
  });

  it("d: a passkey the server can't match is not a dead end: save one here, then the yes goes through", async () => {
    // Regression (live demo, 22 Oct): "The passkey check failed. Please try again." — retrying never works.
    const server = createMockServer({ now: () => SEED_NOW });
    let firstApprove = true;
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/approve") && firstApprove) {
        firstApprove = false;
        return new Response(
          JSON.stringify({ error: { code: "proof_invalid", message: "The passkey check failed. Please try again." } }),
          { status: 403 },
        );
      }
      return server.fetch(input, init);
    });
    const register = vi.fn<Passkey["register"]>(async () => ({
      id: "new-cred",
      rawId: "new-cred",
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: "cd", attestationObject: "ao" },
    }));
    const approve = vi.fn<Passkey["approve"]>(async () => proof);
    renderApp("/problems/prb_payments", {
      deps: { api: createApi({ fetch: fetchSpy }), passkey: { approve, login: vi.fn(), register } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/has no passkey for you\./);
    expect(alert).not.toHaveTextContent(/Please try again/);
    await userEvent.click(within(alert).getByRole("button", { name: "Save one now" }));
    expect(await screen.findByText(/FIXED IN/, { selector: ".sr-only" })).toBeInTheDocument();
    expect(register).toHaveBeenCalledTimes(1);
    expect(approve).toHaveBeenCalledTimes(2);
    expect(calls(fetchSpy).filter((c) => c.includes("/passkey/register/"))).toEqual([
      "POST /v1/auth/passkey/register/options",
      "POST /v1/auth/passkey/register/verify",
    ]);
  });

  it("12: the api's passkey_unknown is the same: names the device and offers to save one", async () => {
    const server = createMockServer({ now: () => SEED_NOW });
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) =>
      String(input).endsWith("/approve")
        ? new Response(JSON.stringify({ error: { code: "passkey_unknown", message: "We don't know that passkey." } }), {
            status: 403,
          })
        : server.fetch(input, init),
    );
    renderApp("/problems/prb_payments", { deps: { api: createApi({ fetch: fetchSpy }) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/^This (Mac|iPhone|iPad|phone|PC|device) has no passkey for you\./);
    expect(within(alert).getByRole("button", { name: "Save one now" })).toBeInTheDocument();
  });

  it("11: after a failed fix the page says it needs you (red), never 'helper is watching'", async () => {
    const state = seed();
    state.actions = state.actions.map((a) => (a.id === "act_undo" ? { ...a, state: "failed" as const } : a));
    const { fetchSpy } = renderApp("/problems/prb_payments", { mock: { state } });
    expect(
      await screen.findByText("FIX FAILED, NEEDS YOU PAYMENTS FAILING", { selector: ".sr-only" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/helper is watching|Nothing needs you yet/)).not.toBeInTheDocument();
    expect(screen.getByText(/waiting for you/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "I'll handle it" }));
    expect(await screen.findByText("YOU TOOK IT PAYMENTS FAILING", { selector: ".sr-only" })).toBeInTheDocument();
    expect(calls(fetchSpy)).toContain("POST /v1/problems/prb_payments/ack");
  });

  it("13: the timeline doesn't repeat the diagnosis already shown above it", async () => {
    const state = seed();
    const why = state.problems[0]?.diagnosis?.why ?? "";
    state.timelines.prb_payments = [
      ...(state.timelines.prb_payments ?? []),
      { at: SEED_NOW, text: `Likely cause: ${why}`, hot: false },
    ];
    renderApp("/problems/prb_payments", { mock: { state } });
    const tl = await screen.findByRole("region", { name: "What happened" });
    expect(within(tl).queryByText(/Likely cause/)).not.toBeInTheDocument();
    expect(screen.getByText(why)).toBeInTheDocument();
  });

  it("d: a cancelled Face ID also offers to save a passkey here", async () => {
    const approve = vi.fn<Passkey["approve"]>(async () => {
      throw new PasskeyCancelled();
    });
    renderApp("/problems/prb_payments", { deps: { passkey: passkeyWith(approve) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Save one now" })).toBeInTheDocument();
  });

  it("after a yes goes through, the button stays off so it can't send again (bug #13)", async () => {
    // Regression (walkthrough, 22 Oct): the button came back while the page reloaded, and a second
    // tap asked to approve a fix that was already running.
    const server = createMockServer({ now: () => SEED_NOW });
    let approved = false;
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      // Hold the reload after the yes, so the ask box stays on screen.
      if (approved && url === "/v1/problems/prb_payments") return new Promise<Response>(() => {});
      const res = await server.fetch(input, init);
      if (url.endsWith("/approve")) approved = true;
      return res;
    });
    renderApp("/problems/prb_payments", { deps: { api: createApi({ fetch: fetchSpy }) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    const sent = await screen.findByRole("button", { name: "Sent. Fixing now…" });
    expect(sent).toBeDisabled();
    await userEvent.click(sent);
    expect(calls(fetchSpy).filter((c) => c.endsWith("/approve"))).toHaveLength(1);
    expect(calls(fetchSpy).filter((c) => c.endsWith("/challenge"))).toHaveLength(1);
  });

  it("a 409 'already running' is treated as done, not as an error (bug #13)", async () => {
    const already = async () =>
      new Response(JSON.stringify({ error: { code: "already_running", message: "This fix is already running." } }), {
        status: 409,
      });
    const server = createMockServer({ now: () => SEED_NOW });
    const fetchSpy = vi.fn<typeof fetch>(async (input, init) =>
      String(input).endsWith("/challenge") ? already() : server.fetch(input, init),
    );
    renderApp("/problems/prb_payments", { deps: { api: createApi({ fetch: fetchSpy }) } });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    expect(await screen.findByRole("status")).toHaveTextContent("This fix is already running.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("an expired challenge shows the server's plain message", async () => {
    let t = 0;
    const approve = vi.fn<Passkey["approve"]>(async () => proof);
    const { fetchSpy } = renderApp("/problems/prb_payments", {
      deps: { passkey: passkeyWith(approve) },
      // The mock server's clock jumps past the 10-minute window between challenge and approve.
      mock: { now: () => (t += 11 * 60_000) },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Yes, undo it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That request timed out. Try again.");
    expect(calls(fetchSpy)).toContain("POST /v1/actions/act_undo/approve");
  });

  it("I'll handle it: rejects the fix, takes the problem over", async () => {
    const { fetchSpy } = renderApp("/problems/prb_payments");
    await userEvent.click(await screen.findByRole("button", { name: "I'll handle it" }));
    expect(await screen.findByText("YOU TOOK IT PAYMENTS FAILING", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByText(/Calls stopped; helper won't act alone/)).toBeInTheDocument();
    expect(calls(fetchSpy).filter((c) => c.startsWith("POST"))).toEqual([
      "POST /v1/actions/act_undo/reject",
      "POST /v1/problems/prb_payments/ack",
    ]);
    expect(screen.queryByRole("button", { name: "Yes, undo it" })).not.toBeInTheDocument();
  });

  it("Not now: rejects the fix, keeps watching", async () => {
    renderApp("/problems/prb_payments");
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(await screen.findByText(/You said not now/)).toBeInTheDocument();
  });

  it("shows a fixed problem from history", async () => {
    renderApp("/problems/prb_email");
    // g: once fixed, the headline says fixed, never the problem's alarm title.
    expect(await screen.findByRole("heading", { name: "Fixed: Order emails stuck" })).toBeInTheDocument();
    expect(screen.getByText("FIXED IN 3 MIN HELPER DID IT ALONE", { selector: ".sr-only" })).toBeInTheDocument();
    // No human approval on this one, so no teach prompt.
    expect(screen.queryByText(/Next time, can your helper/)).not.toBeInTheDocument();
  });

  it("unknown problem shows a plain not-found message", async () => {
    renderApp("/problems/prb_nope");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("We can't find that problem"));
  });
});
