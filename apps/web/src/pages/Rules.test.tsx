import { type PolicyRule, PRESETS } from "@pagerless/schema";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createApi } from "../api";
import { createMockServer } from "../mock/server";
import { renderApp } from "../test-utils";
import { modeFor, RULE_ROWS, ruleFor } from "./Rules";

const row = (id: string) => {
  const r = RULE_ROWS.find((x) => x.id === id);
  if (!r) throw new Error(`no row ${id}`);
  return r;
};

describe("rule rows", () => {
  const rules: PolicyRule[] = PRESETS.balanced;

  it("maps the balanced preset onto the rows", () => {
    expect(modeFor(row("restart"), rules)).toBe("alone");
    expect(modeFor(row("add_capacity"), rules)).toBe("alone");
    expect(modeFor(row("undo_payments"), rules)).toBe("ask"); // inherits the general undo rule
    expect(modeFor(row("undo_any"), rules)).toBe("ask");
    expect(modeFor(row("data"), rules)).toBe("never");
  });

  it("a floor-scoped row saves a floor-scoped rule and leaves the general rule alone", () => {
    const r = ruleFor(row("undo_payments"), "alone", rules);
    expect(r).toEqual({ kind: "undo_update", mode: "alone", when: { floor: ["payments_failing"] } });
    expect(modeFor(row("undo_payments"), [...rules, r])).toBe("alone");
    expect(modeFor(row("undo_any"), [...rules, r])).toBe("ask");
  });

  it("keeps the capacity limit when changing the capacity rule", () => {
    expect(ruleFor(row("add_capacity"), "ask", rules)).toEqual({
      kind: "add_capacity",
      mode: "ask",
      when: { maxCapacityFactor: 2 },
    });
  });

  it("data changes are always never, even if a rule says otherwise", () => {
    expect(modeFor(row("data"), [{ kind: "data_change", mode: "alone" }])).toBe("never");
  });
});

describe("Helper rules page", () => {
  it("renders the mock's rows with the capacity limit", async () => {
    renderApp("/rules");
    expect(await screen.findByRole("radiogroup", { name: "Restart something that's stuck" })).toBeInTheDocument();
    expect(screen.getByText("Up to 2× · costs extra while on")).toBeInTheDocument();
    expect(screen.getByText("HELPER: BALANCED 3 ALONE, 4 ASK", { selector: ".sr-only" })).toBeInTheDocument();
  });

  it("changes a rule with the keyboard and saves it", async () => {
    const { server } = renderApp("/rules");
    const group = await screen.findByRole("radiogroup", { name: "Undo an update that broke payments" });
    within(group).getByRole("radio", { name: "Ask me" }).focus();
    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() => expect(within(group).getByRole("radio", { name: "Just do it" })).toBeChecked());
    await waitFor(() =>
      expect(server.state.rules).toContainEqual({
        kind: "undo_update",
        mode: "alone",
        when: { floor: ["payments_failing"] },
      }),
    );
    expect(await screen.findByText("Changed just now")).toBeInTheDocument();
  });

  it("14: a row switched away and back shows the preset again on the pager", async () => {
    renderApp("/rules");
    const group = await screen.findByRole("radiogroup", { name: "Undo an update that broke payments" });
    await userEvent.click(within(group).getByRole("radio", { name: "Just do it" }));
    expect(await screen.findByText(/^HELPER: CUSTOM/, { selector: ".sr-only" })).toBeInTheDocument();
    await userEvent.click(within(group).getByRole("radio", { name: "Ask me" }));
    expect(await screen.findByText("HELPER: BALANCED 3 ALONE, 4 ASK", { selector: ".sr-only" })).toBeInTheDocument();
  });

  it("the never-list row is locked", async () => {
    renderApp("/rules");
    const group = await screen.findByRole("radiogroup", { name: "Change or delete saved data" });
    expect(within(group).getByRole("radio", { name: "Never" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Just do it" })).toBeDisabled();
    expect(within(group).getByRole("radio", { name: "Ask me" })).toBeDisabled();
    expect(group).toHaveAccessibleDescription("Always off. Locked.");
  });

  it("irreversible fixes can't be set to Just do it", async () => {
    renderApp("/rules");
    const group = await screen.findByRole("radiogroup", { name: "Email customers" });
    expect(within(group).getByRole("radio", { name: "Just do it" })).toBeDisabled();
    expect(within(group).getByRole("radio", { name: "Ask me" })).toBeEnabled();
  });

  it("rolls back and explains when saving fails", async () => {
    const server = createMockServer();
    const failingPut: typeof fetch = async (input, init) =>
      init?.method === "PUT"
        ? new Response(JSON.stringify({ error: { code: "down", message: "We couldn't save that. Try again." } }), {
            status: 503,
          })
        : server.fetch(input, init);
    renderApp("/rules", { deps: { api: createApi({ fetch: failingPut }) } });
    const group = await screen.findByRole("radiogroup", { name: "Restart something that's stuck" });
    await userEvent.click(within(group).getByRole("radio", { name: "Never" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't save that. Try again.");
    expect(within(group).getByRole("radio", { name: "Just do it" })).toBeChecked();
  });
});
