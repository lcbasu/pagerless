import { HookSources, hookUrl } from "@pagerless/schema";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LCD_MAX, sourcesPager } from "../lib/pager";
import { renderApp } from "../test-utils";
import { hookBase, hookSteps } from "./Sources";

const KEY = "pl_live_8f2c4e7d1b9a0c3e5f6a7b8c9d0e1a91";

describe("other tools: pure pieces", () => {
  it("the pager fits two lines before and after the key", () => {
    for (const v of [sourcesPager(false, 14), sourcesPager(true, 14), sourcesPager(true, 1400)]) {
      for (const line of v.lines) expect(line.length).toBeLessThanOrEqual(LCD_MAX);
    }
    expect(sourcesPager(false, 14).lines).toEqual(["ALERTS FROM TOOLS", "MAKE A KEY TO START"]);
    expect(sourcesPager(true, 14)).toEqual({ lines: ["14 TOOLS READY", "PASTE A URL IN ONE"], tone: "amber" });
  });

  it("URLs go to the product ingest host, or this server's /ingest when self-hosted", () => {
    expect(hookBase("https://app.pagerless.dev")).toBe("https://events.pagerless.dev");
    expect(hookBase("http://localhost:5180")).toBe("http://localhost:5180/ingest");
  });

  it("every tool has a step; Alertmanager's snippet carries the URL and asks for resolved", () => {
    for (const t of HookSources) expect(hookSteps(t.source, "u").note.length).toBeGreaterThan(0);
    expect(hookSteps("alertmanager", "https://x/y").snippet).toContain("url: https://x/y\n        send_resolved: true");
  });
});

describe("other tools page", () => {
  it("is reached from Apps, makes a key once, and lists a URL to copy per tool", async () => {
    const { deps, fetchSpy } = renderApp("/apps");
    await userEvent.click((await screen.findAllByRole("link", { name: /Other tools for/ }))[0] as HTMLElement);
    await userEvent.click(await screen.findByRole("button", { name: "Make a key" }));
    const tools = await screen.findByRole("list", { name: "Tools" });
    expect(within(tools).getAllByRole("listitem")).toHaveLength(HookSources.length);

    const grafana = within(tools).getByRole("listitem", { name: "Grafana alerts" });
    await userEvent.click(within(grafana).getByText("Grafana alerts"));
    await userEvent.click(within(grafana).getByRole("button", { name: "Copy URL" }));
    expect(deps.copy).toHaveBeenCalledWith(hookUrl("grafana", KEY, hookBase(window.location.origin)));
    expect(fetchSpy.mock.calls.some(([u, init]) => String(u).endsWith("/keys") && init?.method === "POST")).toBe(true);
  });

  it("saves Stripe's signing secret without showing it back", async () => {
    renderApp("/apps/prj_shop/tools");
    await userEvent.click(await screen.findByRole("button", { name: "Make a key" }));
    const stripe = within(await screen.findByRole("list", { name: "Tools" })).getByRole("listitem", {
      name: "Stripe failed payments",
    });
    await userEvent.click(within(stripe).getByText("Stripe failed payments"));
    await userEvent.type(within(stripe).getByLabelText("Stripe failed payments signing secret"), "whsec_abcdefgh");
    await userEvent.click(within(stripe).getByRole("button", { name: "Save secret" }));
    expect(await within(stripe).findByText(/Saved\. Unsigned messages/)).toBeInTheDocument();
    expect(within(stripe).getByLabelText("Stripe failed payments signing secret")).toHaveValue("");
  });
});
