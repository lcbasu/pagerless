import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderApp } from "../test-utils";

const TOKEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";

describe("Sign-in link page /auth/verify (bugs #10, #16)", () => {
  it("shows the pager and one Continue button, and does nothing until it is pressed", async () => {
    const { fetchSpy } = renderApp(`/auth/verify?token=${TOKEN}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Sign in to Pagerless" })).toBeInTheDocument();
    expect(screen.getByText("SIGN IN", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
    // Mail scanners open links: loading the page must never use the token.
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes("/auth/email/verify"))).toEqual([]);
  });

  it("Continue POSTs the token as JSON, then goes where the api says", async () => {
    const { fetchSpy } = renderApp(`/auth/verify?token=${TOKEN}`);
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { level: 1, name: /Maya$/ })).toBeInTheDocument();
    const call = fetchSpy.mock.calls.find(([u]) => String(u) === "/v1/auth/email/verify");
    expect(call?.[1]).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ token: TOKEN });
  });

  it("an used or expired link says so in plain words, with a way back", async () => {
    renderApp(`/auth/verify?token=${"x".repeat(43)}`);
    await userEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This sign-in link was already used. Ask for a new one.",
    );
    expect(screen.getByRole("link", { name: "Get a new link" })).toHaveAttribute("href", "/login");
  });

  it("a link with no usable token never offers Continue", async () => {
    renderApp("/auth/verify?token=%3Cscript%3E");
    expect(await screen.findByText("This sign-in link is not valid.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
  });
});

describe("alert short links", () => {
  it("/p/:id opens the problem in a browser (the app takes it on a phone)", async () => {
    renderApp("/p/prb_payments");
    expect(await screen.findByRole("heading", { name: "Payments stopped working" })).toBeInTheDocument();
  });
});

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

describe("Sign-in providers (regression: prod showed Google and GitHub buttons that could only fail)", () => {
  it("shows only the providers the server is set up for", async () => {
    renderApp("/signup");
    expect(await screen.findByRole("button", { name: "Continue with GitHub" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeInTheDocument();
  });

  it("with none set up, sign-up and log-in offer only the email link (and passkey)", async () => {
    const r = renderApp("/signup");
    r.unmount();
    const api = { ...r.deps.api, oauthProviders: async () => [] };
    renderApp("/signup", { deps: { api } });
    expect(await screen.findByRole("button", { name: "Send me a sign-in link" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue with/ })).not.toBeInTheDocument();
    expect(screen.queryByText("or")).not.toBeInTheDocument();
  });
});

describe("sign-up page (regression: plain heading, no pager, demo placeholder)", () => {
  it("leads with the pager like log-in, says what's free, and uses a neutral placeholder", async () => {
    renderApp("/signup");
    expect(await screen.findByRole("heading", { level: 1, name: "Create your account" })).toBeInTheDocument();
    expect(screen.getByText("START FREE", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByText("You + one backup. No card, no password.")).toBeInTheDocument();
    expect(screen.getByLabelText("Your email")).toHaveAttribute("placeholder", "you@yourapp.com");
  });

  it("says what happens next, in order, and the sign-up button is the one orange key", async () => {
    renderApp("/signup");
    const next = await screen.findByRole("region", { name: "Five minutes, then sleep" });
    const steps = within(next)
      .getAllByRole("listitem")
      .map((li) => li.querySelector("b")?.textContent);
    expect(steps).toEqual(["Open the link we email you", "Connect your app", "Pick your backup"]);
    expect(within(next).getByText("npx pagerless connect")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send me a sign-in link" })).toHaveClass("hot");
  });
});
