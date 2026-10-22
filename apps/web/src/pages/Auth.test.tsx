import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderApp } from "../test-utils";

describe("Log in", () => {
  it("offers an email link, so someone without a passkey on this device can get in (bug #5)", async () => {
    // Regression (walkthrough, 22 Oct): /login had only Face ID and Google; a returning user on a
    // new browser was stuck.
    const { fetchSpy } = renderApp("/login");
    await userEvent.click(await screen.findByRole("button", { name: "Email me a sign-in link" }));
    await userEvent.type(screen.getByLabelText("Your email"), "maya@mayasshop.com");
    await userEvent.click(screen.getByRole("button", { name: "Send me a sign-in link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Check your email. We sent a sign-in link to maya@mayasshop.com.",
    );
    const call = fetchSpy.mock.calls.find(([u]) => String(u) === "/v1/auth/email");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ email: "maya@mayasshop.com", next: "/home" });
  });
});
