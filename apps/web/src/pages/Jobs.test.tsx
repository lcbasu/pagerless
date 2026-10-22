import type { CheckInView } from "@pagerless/schema";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SEED_NOW, seed } from "../mock/data";
import { renderApp } from "../test-utils";
import { buildEdit, jobLine, scheduleText, when } from "./Jobs";

const at = (day: number, h: number, m: number) => new Date(2026, 9, day, h, m).getTime();
const view = (over: Partial<CheckInView>): CheckInView => ({
  projectId: "prj_shop",
  slug: "nightly-backup",
  name: "Nightly backup",
  expectEverySeconds: null,
  cron: "30 3 * * *",
  tz: null,
  graceSeconds: 900,
  level: "tell",
  editedInApp: false,
  paused: false,
  createdAt: at(1, 0, 0),
  lastAt: at(22, 3, 31),
  lastStatus: "ok",
  lastDurationMs: 1000,
  nextDueAt: at(23, 3, 30),
  state: "ok",
  problemId: null,
  ...over,
});

describe("job lines (plain words)", () => {
  it("says what happened last and what's next", () => {
    expect(jobLine(view({}), SEED_NOW)).toBe("Ran 3:31 am · next Fri 3:30 am");
    expect(jobLine(view({ state: "late" }), SEED_NOW)).toBe("Didn't run · last ran 3:31 am");
    expect(jobLine(view({ state: "failed", lastStatus: "failed" }), SEED_NOW)).toBe("Failed 3:31 am");
    expect(jobLine(view({ state: "paused" }), SEED_NOW)).toBe("Paused by you");
    expect(jobLine(view({ state: "new", lastAt: null }), SEED_NOW)).toBe("Waiting for first run · due Fri 3:30 am");
    expect(jobLine(view({ state: "unscheduled", nextDueAt: null }), SEED_NOW)).toBe("Ran 3:31 am · no schedule yet");
    expect(when(at(21, 3, 30) + 30 * 86_400_000, SEED_NOW)).toBe("20 Nov 3:30 am");
  });

  it("schedules", () => {
    expect(scheduleText({ expectEverySeconds: 86_400, cron: null, tz: null })).toBe("every day");
    expect(scheduleText({ expectEverySeconds: 6 * 3600, cron: null, tz: null })).toBe("every 6 hours");
    expect(scheduleText({ expectEverySeconds: null, cron: "30 3 * * *", tz: "Europe/London" })).toBe(
      "at 30 3 * * * Europe/London",
    );
  });

  it("builds a valid edit, or says why not", () => {
    const base = {
      kind: "every" as const,
      n: "6",
      unit: "hours" as const,
      cron: "",
      graceMin: "30",
      level: "wake" as const,
      paused: false,
      name: "Sync",
      tz: "Asia/Kolkata",
    };
    expect(buildEdit(base)).toEqual({
      edit: { name: "Sync", level: "wake", paused: false, expectEverySeconds: 21_600, graceSeconds: 1800 },
    });
    expect(buildEdit({ ...base, kind: "cron", cron: " 0 2 * * * " })).toMatchObject({
      edit: { cron: "0 2 * * *", tz: "Asia/Kolkata" },
    });
    expect(buildEdit({ ...base, n: "0" })).toEqual({ error: "Say how often it runs, as a whole number." });
    expect(buildEdit({ ...base, kind: "cron", cron: "" })).toHaveProperty("error");
  });
});

describe("Apps: scheduled jobs", () => {
  it("lists jobs under their app and saves an edit", async () => {
    const { server } = renderApp("/apps");
    const row = await screen.findByRole("listitem", { name: "Scheduled job: Nightly backup" });
    expect(within(row).getByText("Ran 3:31 am · next Fri 3:30 am · at 30 3 * * *")).toBeInTheDocument();
    expect(await screen.findByText(/every 7 days$/)).toBeInTheDocument();

    await userEvent.click(within(row).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit Nightly backup" });
    await userEvent.selectOptions(within(form).getByLabelText("If it misses a run or fails"), "wake");
    await userEvent.clear(within(form).getByLabelText("Cron schedule"));
    await userEvent.type(within(form).getByLabelText("Cron schedule"), "0 2 * * *");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/at 0 2 \* \* \*$/)).toBeInTheDocument();
    expect(server.state.checkIns[0]).toMatchObject({ cron: "0 2 * * *", level: "wake", editedInApp: true });
  });

  it("a bad cron is refused loudly and nothing is saved", async () => {
    const { server } = renderApp("/apps");
    const row = await screen.findByRole("listitem", { name: "Scheduled job: Nightly backup" });
    await userEvent.click(within(row).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit Nightly backup" });
    await userEvent.clear(within(form).getByLabelText("Cron schedule"));
    await userEvent.type(within(form).getByLabelText("Cron schedule"), "every night");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Not a cron expression that ever runs (use 5 fields: minute hour day month weekday).",
    );
    expect(server.state.checkIns[0]?.cron).toBe("30 3 * * *");
  });

  it("apps with no jobs show none", async () => {
    const state = seed();
    state.checkIns = [];
    renderApp("/apps", { mock: { state } });
    expect(await screen.findByText("Maya's Shop")).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /Scheduled job/ })).not.toBeInTheDocument();
  });
});
