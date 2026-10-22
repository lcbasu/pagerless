import { PRESETS } from "@pagerless/schema";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderApp } from "../test-utils";
import { aiPrompt, envLines, foundLine, ingestEndpoint, presetOf } from "./Setup";

describe("setup step 1: connect", () => {
  it("asks your AI to run npx pagerless connect (no key in the prompt), then goes live on the first event", async () => {
    const { deps } = renderApp("/setup", { mock: { onlineAfterPolls: 2 } });
    expect(await screen.findByText(/Run npx pagerless connect/)).toBeInTheDocument();
    expect(screen.queryByText(/My key is/)).not.toBeInTheDocument();
    expect(screen.getByText("WAITING FOR YOUR APP", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();

    // C3: the display name, in the heading and on the pager; never the service slug.
    expect(await screen.findByText("MAYA'S SHOP IS CONNECTED", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Maya's Shop is connected" })).toBeInTheDocument();
    expect(screen.queryByText(/MAYAS-SHOP/)).not.toBeInTheDocument();
    expect(
      screen.getByText("Found Maya's Shop: checkout, product pages, payments (Stripe), emails. Nothing to set up."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
    // 10: found means done: the three ways to connect go away.
    expect(screen.queryByText("Ask your AI to do it")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Vercel" })).not.toBeInTheDocument();
    expect(deps.copy).not.toHaveBeenCalled();
  });

  it("copies the ask-your-AI prompt while waiting", async () => {
    const { deps } = renderApp("/setup", { mock: { onlineAfterPolls: 1000 } });
    await userEvent.click((await screen.findAllByRole("button", { name: "Copy" }))[0] as HTMLElement);
    expect(deps.copy).toHaveBeenCalledWith(aiPrompt(window.location.origin));
    expect(await screen.findByText("Copied. Paste it into your AI.")).toBeInTheDocument();
  });

  it("shows what the terminal connected while it waits for the first signal", async () => {
    renderApp("/setup", {
      mock: {
        onlineAfterPolls: 1000,
        cliReport: { projectId: "prj_shop", units: [], services: 7, alarms: 4, jobs: 7, at: 1, repo: "proofsource" },
      },
    });
    // After the terminal set it up, the page says so instead of offering install options again.
    expect(await screen.findByRole("heading", { name: "proofsource is set up" })).toBeInTheDocument();
    expect(
      screen.getByText(/Connected 7 services · 4 alarms · 7 jobs in proofsource\. Merge the pull request/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ask your AI to do it")).not.toBeInTheDocument();
    expect(screen.getByText("7 SERVICES SET UP WAITING FOR DEPLOY", { selector: ".sr-only" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Connect another app" }));
    expect(screen.getByText("Ask your AI to do it")).toBeInTheDocument();
  });

  it("one-click connect sends the browser to the host's connect flow", async () => {
    const { deps } = renderApp("/setup");
    await userEvent.click(await screen.findByRole("button", { name: "Connect Vercel" }));
    expect(deps.redirect).toHaveBeenCalledWith("/v1/connections/vercel/start?project=prj_shop");
  });
});

describe("setup step 2: people and channels", () => {
  it("lists Maya first and Sam as backup, and can invite someone", async () => {
    renderApp("/setup/people");
    expect(await screen.findByText("Maya")).toBeInTheDocument();
    expect(screen.getByText(/If Maya doesn't answer in 10 min/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add someone" }));
    await userEvent.type(screen.getByLabelText("Name"), "Ari");
    await userEvent.type(screen.getByLabelText("Email"), "ari@mayasshop.com");
    await userEvent.click(screen.getByRole("button", { name: "Send invite" }));
    expect(await screen.findByText("Ari")).toBeInTheDocument();
  });

  it("e: never claims a passkey on this device it doesn't know about; adding one here says so", async () => {
    // Regression (live demo, 22 Oct): "passkey saved" while no passkey worked on this device.
    localStorage.clear();
    renderApp("/people");
    expect(await screen.findByText(/passkey on another device/)).toBeInTheDocument();
    expect(screen.queryByText(/passkey saved/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add one for this device" }));
    expect(await screen.findByText(/passkey on this device/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add another device" })).toBeInTheDocument();
    localStorage.clear();
  });

  it("turning a channel on saves it", async () => {
    const { server } = renderApp("/setup/people");
    const slack = await screen.findByRole("checkbox", { name: /Slack or Telegram/ });
    expect(slack).not.toBeChecked();
    await userEvent.click(slack);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /Slack or Telegram/ })).toBeChecked());
    expect(server.state.channels.find((c) => c.kind === "slack")?.levels).toEqual(["tell"]);
  });
});

describe("setup step 3: helper presets", () => {
  it("defaults to Balanced, supports arrow keys, and applies the preset", async () => {
    const { server } = renderApp("/setup/helper");
    const balanced = await screen.findByRole("radio", { name: /Balanced/ });
    expect(balanced).toBeChecked();
    balanced.focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: /Careful/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Careful/ })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Finish, go to my dashboard" }));
    expect(await screen.findByText("fixed by your helper")).toBeInTheDocument();
    expect(presetOf(server.state.rules)).toBe("careful");
  });
});

describe("foundLine", () => {
  it("D3: names the app by its display name, never the service slug", () => {
    expect(foundLine("Maya's Shop", { online: true, service: "mayas-shop", found: ["mayas-shop"] })).toBe(
      "Found Maya's Shop. Nothing to set up.",
    );
    expect(foundLine(null, null)).toBe("Found your app. Nothing to set up.");
  });
});

describe("presetOf", () => {
  it("recognises each preset and returns null for custom rules", () => {
    expect(presetOf(PRESETS.balanced)).toBe("balanced");
    expect(presetOf(PRESETS.handsoff)).toBe("handsoff");
    expect(presetOf([...PRESETS.balanced, { kind: "undo_update", mode: "alone" }])).toBeNull();
    // A payments-only rule that differs from the general one is custom.
    expect(
      presetOf([...PRESETS.balanced, { kind: "undo_update", mode: "alone", when: { floor: ["payments_failing"] } }]),
    ).toBeNull();
  });

  it("14: switching a row away and back reads as the preset again", () => {
    // Regression (walkthrough): Ask me → Just do it → Ask me left a payments-only "ask" rule behind, and the
    // pager said HELPER: CUSTOM though every row matched Balanced.
    const back = [...PRESETS.balanced, { kind: "undo_update", mode: "ask", when: { floor: ["payments_failing"] } }];
    expect(presetOf(back)).toBe("balanced");
  });
});

describe("where the app sends events (regression: prod setup pointed apps at a host that didn't exist)", () => {
  it("a deploy that isn't the built-in address tells the app its ingest URL", () => {
    const e = ingestEndpoint("https://pl-prod-web.lokesh-4ec.workers.dev");
    expect(e).toBe("https://pl-prod-web.lokesh-4ec.workers.dev/ingest/v1/events");
    expect(aiPrompt("https://pl-prod-web.lokesh-4ec.workers.dev")).toBe(
      "Run npx pagerless connect --api https://pl-prod-web.lokesh-4ec.workers.dev in this repo and follow what it asks.",
    );
    expect(envLines("pl_live_x", e)).toBe(
      "PAGERLESS_KEY=pl_live_x\nPAGERLESS_ENDPOINT=https://pl-prod-web.lokesh-4ec.workers.dev/ingest/v1/events",
    );
  });

  it("the built-in address needs no extra line", () => {
    expect(ingestEndpoint("https://app.pagerless.dev")).toBeNull();
    expect(ingestEndpoint("https://pagerless.dev")).toBeNull();
    expect(ingestEndpoint("https://evilpagerless.dev")).not.toBeNull();
    expect(aiPrompt("https://app.pagerless.dev")).toBe(
      "Run npx pagerless connect in this repo and follow what it asks.",
    );
    expect(envLines("k", null)).toBe("PAGERLESS_KEY=k");
  });
});
