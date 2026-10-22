import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { cliConnectPager, LCD_MAX } from "../lib/pager";
import { seed } from "../mock/data";
import { renderApp } from "../test-utils";

describe("/connect: allow a terminal", () => {
  it("shows the code to check, then Allow with passkey → done", async () => {
    const { fetchSpy } = renderApp("/connect?code=bcdf-ghjk");
    expect(await screen.findByRole("heading", { level: 1, name: "Connect proofsource?" })).toBeInTheDocument();
    expect(screen.getByText("CODE BCDF-GHJK ALLOW TERMINAL?", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByText(/The Pagerless command on lokesh-mbp wants to connect/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Allow with passkey" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Allowed" })).toBeInTheDocument();
    expect(screen.getByText("TERMINAL CONNECTED", { selector: ".sr-only" })).toBeInTheDocument();
    const paths = fetchSpy.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`);
    expect(paths).toContain("POST /v1/cli/authorize/BCDF-GHJK/options");
    expect(paths).toContain("POST /v1/cli/authorize/BCDF-GHJK/approve");
  });

  it("Deny stops it", async () => {
    renderApp("/connect?code=BCDF-GHJK");
    await userEvent.click(await screen.findByRole("button", { name: "Deny" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Not allowed" })).toBeInTheDocument();
  });

  it("no passkey yet: add one here, then allow", async () => {
    const state = seed();
    state.me = { ...state.me, hasPasskey: false };
    renderApp("/connect?code=BCDF-GHJK", { mock: { state } });
    await userEvent.click(await screen.findByRole("button", { name: "Allow with passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Add a passkey" }));
    await userEvent.click(await screen.findByRole("button", { name: "Allow with passkey" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Allowed" })).toBeInTheDocument();
  });

  it("expired and missing codes say what to do", async () => {
    renderApp("/connect?code=BCDF-GHJK", { mock: { cliExpired: true } });
    expect(await screen.findByRole("heading", { level: 1, name: "This code has expired" })).toBeInTheDocument();
  });

  it("a malformed code never reaches the api", async () => {
    const { fetchSpy } = renderApp("/connect?code=../../v1/me");
    expect(await screen.findByRole("heading", { level: 1, name: "No code here" })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes("/v1/cli"))).toBe(false);
  });

  it("pager lines always fit", () => {
    for (const state of ["pending", "approved", "denied", "used", "expired", "error"] as const) {
      for (const line of cliConnectPager({ code: "BCDF-GHJK", state }).lines)
        expect(line.length).toBeLessThanOrEqual(LCD_MAX);
    }
  });
});
