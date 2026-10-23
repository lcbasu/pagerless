import type { ServiceView } from "@pagerless/schema";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createApi } from "../api";
import { appPager, LCD_MAX, servicePager } from "../lib/pager";
import { SEED_NOW } from "../mock/data";
import { createMockServer } from "../mock/server";
import { renderApp } from "../test-utils";
import { findService, serviceFacts, sortServices, watchedText } from "./Services";

const at = (day: number, h: number, m: number) => new Date(2026, 9, day, h, m).getTime();
const svc = (name: string, over: Partial<ServiceView> = {}): ServiceView => ({
  name,
  keys: [name],
  runsOn: "ecs",
  runtime: null,
  status: "ok",
  lastSignalAt: null,
  openProblems: 0,
  signals24h: 0,
  watchedBy: [],
  fromConnect: true,
  ...over,
});

describe("services: pure pieces", () => {
  it("orders failing, then went quiet, OK, no signal yet; by name within each", () => {
    const list = [
      svc("b", { status: "none" }),
      svc("z"),
      svc("a"),
      svc("q", { status: "silent" }),
      svc("y", { status: "failing" }),
    ];
    expect(sortServices(list).map((s) => s.name)).toEqual(["y", "q", "a", "z", "b"]);
  });

  it("says when it last sent, what is open and what watches it, in one line", () => {
    const s = svc("api", {
      lastSignalAt: at(22, 3, 7),
      openProblems: 2,
      watchedBy: [
        { kind: "alarm", name: "a" },
        { kind: "alarm", name: "b" },
        { kind: "aws_rule", name: "r" },
      ],
    });
    expect(serviceFacts(s, SEED_NOW)).toBe(
      "Last signal 3 min ago · 3:07 am · 2 problems open · watched by 2 alarms and 1 rule",
    );
    expect(serviceFacts(svc("new"), SEED_NOW)).toBe("");
    expect(watchedText([{ kind: "alarm", name: "a" }])).toBe("watched by 1 alarm");
  });

  it("finds a service by its name or by a name its signals arrive under", () => {
    const list = [svc("Nightly backup", { keys: ["job:nightly-backup"] }), svc("api", { keys: ["api", "shop-api"] })];
    expect(findService(list, "JOB:nightly-backup")?.name).toBe("Nightly backup");
    expect(findService(list, "shop-api")?.name).toBe("api");
    expect(findService(list, "nope")).toBeUndefined();
  });

  it("the app pager names the failing service and counts the rest, within two lines", () => {
    const fifteen = [svc("api", { status: "failing" }), ...Array.from({ length: 14 }, (_, i) => svc(`s${i}`))];
    expect(appPager(fifteen)).toEqual({ lines: ["API FAILING", "14 OF 15 OK"], tone: "red" });
    expect(appPager([svc("a"), svc("b")])).toEqual({ lines: ["ALL SERVICES OK", "2 OF 2 OK"], tone: "green" });
    expect(appPager([svc("a", { status: "silent" }), svc("b")]).tone).toBe("amber");
    expect(appPager([]).tone).toBe("off");
    const long = svc("a-very-long-service-name-indeed", { status: "failing", openProblems: 3 });
    for (const v of [
      appPager([long]),
      servicePager(long, SEED_NOW),
      servicePager(svc("x", { lastSignalAt: 0 }), SEED_NOW),
    ])
      for (const line of v.lines) expect(line.length).toBeLessThanOrEqual(LCD_MAX);
    expect(servicePager(long, SEED_NOW)).toEqual({ lines: ["SERVICE FAILING", "3 PROBLEMS OPEN"], tone: "red" });
  });
});

describe("api client: services", () => {
  it("validates the catalog and a service's activity", async () => {
    const api = createApi(createMockServer());
    const { services } = await api.services("prj_shop");
    expect(services[0]).toMatchObject({ name: "checkout", status: "failing" });
    const act = await api.serviceActivity("prj_shop", "checkout", 2);
    expect(act.service.name).toBe("checkout");
    expect(act.signals).toHaveLength(2);
    expect(act.signals[0]?.at).toBeGreaterThan(act.signals[1]?.at ?? Number.POSITIVE_INFINITY);
  });

  it("asks for the right url", async () => {
    const urls: string[] = [];
    const mock = createMockServer();
    const api = createApi({
      fetch: (input, init) => {
        urls.push(String(input));
        return mock.fetch(input, init);
      },
    });
    await api.serviceActivity("prj_shop", "Nightly backup", 20);
    expect(urls).toEqual(["/v1/projects/prj_shop/services/Nightly%20backup/activity?limit=20"]);
  });
});

describe("app screen", () => {
  it("is opened from Apps and lists services failing first, with what runs where and when it last sent", async () => {
    renderApp("/apps");
    await userEvent.click(await screen.findByRole("link", { name: "Maya's Shop" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Maya's Shop" })).toBeInTheDocument();
    expect(screen.getByTestId("lcd")).toHaveTextContent("CHECKOUT FAILING 7 OF 10 OK");
    const list = screen.getByRole("list", { name: "Services" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("aria-label")).slice(0, 3)).toEqual(["checkout", "search-indexer", "api"]);
    expect(rows.at(-1)).toHaveAccessibleName("recommendations");
    const api = within(list).getByRole("listitem", { name: "api" });
    expect(api).toHaveTextContent("Go · Gin · ECS");
    expect(api).toHaveTextContent("Last signal 4 min ago · 3:06 am · watched by 3 alarms");
    expect(api).toHaveTextContent("OK");
    expect(within(list).getByRole("listitem", { name: "checkout" })).toHaveTextContent("Failing");
    expect(within(list).getByRole("listitem", { name: "search-indexer" })).toHaveTextContent("Went quiet");
    expect(within(list).getByRole("listitem", { name: "recommendations" })).toHaveTextContent("No signal yet");
  });

  it("shows the map, and a node opens the service", async () => {
    renderApp("/apps/prj_shop");
    const map = await screen.findByRole("region", { name: "Services map" });
    expect(within(map).getByRole("region", { name: "AWS Lambda" })).toHaveTextContent("image-resizer");
    await userEvent.click(within(map).getByRole("link", { name: "image-resizer: OK" }));
    expect(await screen.findByRole("heading", { level: 1, name: "image-resizer" })).toBeInTheDocument();
  });

  it("says what to do when an app has no services yet", async () => {
    renderApp("/apps/prj_blog");
    expect(await screen.findByText(/No services yet\. Run/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Services map" })).not.toBeInTheDocument();
  });
});

describe("service screen", () => {
  it("lists signals newest first with kind, local time, every tag and the problem link", async () => {
    renderApp("/apps/prj_shop/services/checkout");
    const signals = await screen.findByRole("list", { name: "Signals" });
    const rows = within(signals).getAllByRole("listitem", { name: /:/ });
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
      "Failed requests: POST /api/pay failed with 502",
      "Deploy: Update dpl_308 went live",
      "Back to normal: Shop is fast again",
      "Alarm: checkout-5xx-rate went to ALARM",
    ]);
    const first = rows[0] as HTMLElement;
    expect(first).toHaveTextContent("3:10 am");
    expect(first).toHaveTextContent("1,912 times");
    const tags = within(first).getByRole("list", { name: "Tags" });
    expect(tags).toHaveTextContent("route/api/pay");
    expect(tags).toHaveTextContent("/api/pay");
    expect(tags).toHaveTextContent("levelAsked to wake");
    expect(tags).toHaveTextContent("envproduction");
    expect(within(first).getByRole("link", { name: "Open the problem" })).toHaveAttribute(
      "href",
      "/problems/prb_payments",
    );
    // The deploy arrived under another name: it says so.
    expect(rows[1]).toHaveTextContent("sent asmayas-shop");
    expect(within(rows[1] as HTMLElement).queryByRole("link", { name: "Open the problem" })).not.toBeInTheDocument();
  });

  it("cuts a long tag value and shows it all on a tap", async () => {
    renderApp("/apps/prj_shop/services/checkout");
    const btn = await screen.findByRole("button", { name: "stripe.error: show the full value" });
    expect(btn).toHaveAttribute("title", expect.stringContaining("unknown payment method type"));
    expect(btn).toHaveTextContent("…");
    await userEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(btn).toHaveTextContent("for this account");
  });

  it("says so in plain words when a service has sent nothing", async () => {
    renderApp("/apps/prj_shop/services/recommendations");
    expect(
      await screen.findByText("Nothing received from this service yet. Signals show here as they arrive."),
    ).toBeInTheDocument();
  });

  it("opens from the name signals arrive under, as a problem links it", async () => {
    renderApp("/apps/prj_shop/services/job%3Anightly-backup");
    expect(await screen.findByRole("heading", { level: 1, name: "Nightly backup" })).toBeInTheDocument();
  });
});

describe("problems name their service", () => {
  it("each problem row shows its service as a chip", async () => {
    renderApp("/problems");
    const link = await screen.findByRole("link", { name: "Payments stopped working" });
    const row = link.closest("li") as HTMLElement;
    expect(within(row).getByText("checkout")).toHaveClass("chip");
    const email = (await screen.findByRole("link", { name: "Order emails stuck" })).closest("li") as HTMLElement;
    expect(within(email).getByText("email-sender")).toHaveClass("chip");
  });

  it("a job's problem says (job), and the detail chip opens the service", async () => {
    const mock = createMockServer();
    const p = mock.state.problems[0];
    if (!p) throw new Error("seed has problems");
    mock.state.problems[0] = { ...p, service: "job:nightly-backup" };
    renderApp("/problems/prb_payments", { mock: { state: mock.state } });
    const chip = await screen.findByRole("link", { name: "nightly-backup (job)" });
    await userEvent.click(chip);
    expect(await screen.findByRole("heading", { level: 1, name: "Nightly backup" })).toBeInTheDocument();
  });

  it("problems without a service show no chip", async () => {
    const mock = createMockServer();
    mock.state.problems = mock.state.problems.map((p) => ({ ...p, service: undefined }));
    renderApp("/problems", { mock: { state: mock.state } });
    await screen.findByRole("link", { name: "Payments stopped working" });
    expect(document.querySelector(".chip")).toBeNull();
  });
});
