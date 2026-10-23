import type { ServiceView } from "@pagerless/schema";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import {
  edgePath,
  litNodes,
  MAX_WATCHERS,
  mapEdges,
  mapLanes,
  mapLayout,
  mapWatchers,
  roundedPath,
  ServicesMap,
  STACK_BELOW,
} from "./ServicesMap";

const svc = (name: string, runsOn: ServiceView["runsOn"], over: Partial<ServiceView> = {}): ServiceView => ({
  name,
  keys: [name],
  runsOn,
  runtime: null,
  status: "ok",
  lastSignalAt: 1,
  openProblems: 0,
  signals24h: 0,
  watchedBy: [],
  fromConnect: true,
  ...over,
});
const alarm = (name: string) => ({ kind: "alarm" as const, name });

const SERVICES = [
  svc("api", "ecs", { status: "failing", watchedBy: [alarm("api-5xx"), alarm("cpu")] }),
  svc("worker", "ecs", { watchedBy: [alarm("cpu")] }),
  svc("resizer", "lambda"),
  svc("Nightly backup", "jobs", { keys: ["job:nightly-backup"] }),
  svc("shop-db", "aws", { watchedBy: [{ kind: "aws_rule", name: "rds-events" }] }),
];

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderMap(width?: number) {
  return render(
    <MemoryRouter initialEntries={["/apps/prj_shop"]}>
      <Routes>
        <Route
          path="/apps/prj_shop"
          element={<ServicesMap services={SERVICES} hrefOf={(s) => `/svc/${s.name}`} width={width} />}
        />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("services map: pure pieces", () => {
  it("groups services into lanes in a fixed order, leaving empty lanes out", () => {
    expect(mapLanes(SERVICES).map((l) => [l.title, l.services.map((s) => s.name)])).toEqual([
      ["AWS ECS", ["api", "worker"]],
      ["AWS Lambda", ["resizer"]],
      ["Scheduled jobs", ["Nightly backup"]],
      ["AWS alarms and events", ["shop-db"]],
    ]);
  });

  it("lists each watcher once, those on a failing service first, and caps how many are drawn", () => {
    expect(mapWatchers(SERVICES).shown.map((w) => w.name)).toEqual(["cpu", "api-5xx", "rds-events"]);
    const many = [svc("x", "ecs", { watchedBy: Array.from({ length: 15 }, (_, i) => alarm(`a${i}`)) })];
    expect(mapWatchers(many)).toMatchObject({ more: 15 - MAX_WATCHERS });
    expect(mapWatchers(many).shown).toHaveLength(MAX_WATCHERS);
  });

  it("draws a line per watcher and service it watches; lines to a failing service are hot", () => {
    const edges = mapEdges(SERVICES, mapWatchers(SERVICES).shown);
    expect(edges).toEqual([
      { from: "alarm:api-5xx", to: "svc:api", hot: true },
      { from: "alarm:cpu", to: "svc:api", hot: true },
      { from: "alarm:cpu", to: "svc:worker", hot: false },
      { from: "aws_rule:rds-events", to: "svc:shop-db", hot: false },
    ]);
  });

  it("stacks lanes below the phone breakpoint, and keeps them side by side before it knows the width", () => {
    expect(mapLayout(375)).toBe("stack");
    expect(mapLayout(STACK_BELOW)).toBe("lanes");
    expect(mapLayout(0)).toBe("lanes");
  });

  it("curves straight to the next lane, and goes round other lanes through the gutters", () => {
    const a = { left: 0, top: 0, right: 10, bottom: 10 };
    expect(edgePath(a, { left: 30, top: 20, right: 40, bottom: 30 }, 0)).toBe("M10,5 C20,5 20,25 30,25");
    // Far right: out to x=22, up to the channel (y=-12), across to x=188, down to the node's middle, in.
    const far = edgePath(a, { left: 200, top: 20, right: 260, bottom: 30 }, -12);
    expect(far.startsWith("M10,5 L")).toBe(true);
    expect(far).toContain("Q22,-12");
    expect(far).toContain("Q188,-12");
    expect(far.endsWith("L200,25")).toBe(true);
    expect(
      roundedPath([
        [0, 0],
        [0, 0],
        [10, 0],
      ]),
    ).toBe("M0,0 L10,0");
  });

  it("lights up what a watcher watches, and what watches a service", () => {
    const edges = mapEdges(SERVICES, mapWatchers(SERVICES).shown);
    expect([...litNodes("alarm:cpu", edges)].sort()).toEqual(["alarm:cpu", "svc:api", "svc:worker"]);
    expect([...litNodes("svc:api", edges)].sort()).toEqual(["alarm:api-5xx", "alarm:cpu", "svc:api"]);
    expect(litNodes(null, edges).size).toBe(0);
  });
});

describe("services map", () => {
  it("renders a node per service in its lane, with its status in words", () => {
    renderMap();
    const ecs = screen.getByRole("region", { name: "AWS ECS" });
    expect(
      within(ecs)
        .getAllByRole("link")
        .map((a) => a.getAttribute("aria-label")),
    ).toEqual(["api: Failing", "worker: OK"]);
    expect(within(screen.getByRole("region", { name: "Scheduled jobs" })).getByRole("link")).toHaveAccessibleName(
      "Nightly backup: OK",
    );
    expect(
      within(screen.getByRole("region", { name: "Alarms and rules" })).getByText("rds-events"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(SERVICES.length);
  });

  it("opens a service when its node is clicked", async () => {
    renderMap();
    await userEvent.click(screen.getByRole("link", { name: "resizer: OK" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/svc/resizer");
  });

  it("a tap on an alarm marks it, so its lines stand out", async () => {
    renderMap();
    const cpu = screen.getByRole("button", { name: "Alarm cpu" });
    expect(cpu).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(cpu);
    expect(cpu).toHaveAttribute("aria-pressed", "true");
    await userEvent.unhover(cpu);
    expect(screen.getByRole("link", { name: "worker: OK" })).toHaveClass("lit");
    expect(screen.getByRole("link", { name: "resizer: OK" })).not.toHaveClass("lit");
  });

  it("uses the stacked layout at phone width and lanes on a wide screen", () => {
    const { unmount } = renderMap(375);
    expect(screen.getByRole("region", { name: "Services map" })).toHaveClass("svc-map", "stack");
    unmount();
    renderMap(1000);
    expect(screen.getByRole("region", { name: "Services map" })).toHaveClass("svc-map", "lanes");
  });
});
