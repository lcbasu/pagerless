import { afterEach, describe, expect, it } from "vitest";
import { type BrowserTarget, errorFromEvent, init, installBrowser } from "./browser.js";
import { getClient, resetForTests } from "./global.js";
import { fakeIngest } from "./test-helpers.js";

class FakeDoc extends EventTarget {
  visibilityState = "visible";
}

class FakeWindow extends EventTarget {
  location = { pathname: "/orders/12345" };
  document = new FakeDoc();
}

function errorEvent(fields: Record<string, unknown>): Event {
  return Object.assign(new Event("error"), fields);
}

function rejection(reason: unknown): Event {
  return Object.assign(new Event("unhandledrejection"), { reason });
}

let uninstall: () => void = () => undefined;

function start(win: FakeWindow): ReturnType<typeof fakeIngest> {
  const ingest = fakeIngest();
  const client = init({
    key: "pl_test_abcdefgh1234",
    endpoint: "http://ingest.invalid/ingest/v1/events",
    service: "dashboard",
    release: "2026.10.22-1",
    timers: false,
    instrument: false,
    fetch: ingest.fetch,
    envSource: {},
  });
  expect(client).toBeDefined();
  uninstall = installBrowser(win as unknown as BrowserTarget);
  return ingest;
}

afterEach(() => {
  uninstall();
  resetForTests();
});

describe("browser init", () => {
  it("sends no heartbeat and no deploy marker: a closed tab is not an outage, a page load is not a deploy", async () => {
    const ingest = start(new FakeWindow());
    await getClient()?.flush();
    expect(ingest.events().filter((e) => e.type === "heartbeat" || e.type === "deploy")).toEqual([]);
  });

  it("without a key stays off and installs nothing", () => {
    expect(init({ envSource: {} })).toBeUndefined();
  });
});

describe("page errors", () => {
  it("reports an uncaught error with the page route (IDs collapsed) and handled=no", async () => {
    const win = new FakeWindow();
    const ingest = start(win);
    win.dispatchEvent(errorEvent({ error: new TypeError("cannot read properties of undefined"), message: "x" }));
    await getClient()?.flush();
    const err = ingest.events().find((e) => e.type === "error");
    expect(err?.error).toMatchObject({ type: "TypeError", message: "cannot read properties of undefined" });
    expect(err?.route).toBe("/orders/:id");
    expect(err?.tags).toMatchObject({ handled: "no", origin: "window.error" });
  });

  it("reports an unhandled rejection, including non-Error reasons", async () => {
    const win = new FakeWindow();
    const ingest = start(win);
    win.dispatchEvent(rejection(new Error("save failed")));
    win.dispatchEvent(rejection("timeout"));
    await getClient()?.flush();
    const errs = ingest.events().filter((e) => e.type === "error");
    expect(errs.map((e) => e.error?.message).sort()).toEqual(["save failed", "timeout"]);
    expect(errs.every((e) => e.tags?.origin === "unhandledrejection")).toBe(true);
  });

  it("reports the same error object once even if both events fire for it", async () => {
    const win = new FakeWindow();
    const ingest = start(win);
    const e = new Error("once");
    win.dispatchEvent(errorEvent({ error: e }));
    win.dispatchEvent(rejection(e));
    getClient()?.tick(true);
    await getClient()?.flush();
    const total = ingest
      .events()
      .filter((x) => x.error?.message === "once")
      .reduce((n, x) => n + x.count, 0);
    expect(total).toBe(1);
  });

  it("ignores cross-origin 'Script error.' and errors from browser extensions", async () => {
    const win = new FakeWindow();
    const ingest = start(win);
    win.dispatchEvent(errorEvent({ message: "Script error.", error: null }));
    win.dispatchEvent(
      errorEvent({ message: "boom", filename: "chrome-extension://abc/content.js", error: new Error("ext") }),
    );
    await getClient()?.flush();
    expect(ingest.events().filter((e) => e.type === "error")).toEqual([]);
  });

  it("does not change the page: the error event is not cancelled", () => {
    const win = new FakeWindow();
    start(win);
    const ev = Object.assign(new Event("error", { cancelable: true }), { error: new Error("x") });
    win.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
  });

  it("sends what it has when the page is hidden", async () => {
    const win = new FakeWindow();
    const ingest = start(win);
    await getClient()?.flush();
    const before = ingest.sent.length;
    getClient()?.capture(new Error("queued"));
    win.document.visibilityState = "hidden";
    win.document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((r) => setTimeout(r, 10));
    expect(ingest.sent.length).toBeGreaterThan(before);
    expect(ingest.events().some((e) => e.error?.message === "queued")).toBe(true);
  });

  it("installs once per window and uninstalls cleanly", async () => {
    const win = new FakeWindow();
    const ingest = start(win);
    expect(installBrowser(win as unknown as BrowserTarget)).toBeTypeOf("function"); // no second listener
    win.dispatchEvent(errorEvent({ error: new Error("one") }));
    uninstall();
    win.dispatchEvent(errorEvent({ error: new Error("after") }));
    getClient()?.tick(true);
    await getClient()?.flush();
    const msgs = ingest.events().filter((e) => e.type === "error");
    expect(msgs.map((e) => [e.error?.message, e.count])).toEqual([["one", 1]]);
  });
});

describe("errorFromEvent", () => {
  it("builds an error from message and location when the browser gives no error object", () => {
    expect(
      errorFromEvent({ message: "x is not defined", filename: "https://app.dev/a.js", lineno: 3, colno: 9 }),
    ).toEqual({
      name: "Error",
      message: "x is not defined",
      stack: "Error: x is not defined\n    at https://app.dev/a.js:3:9",
    });
  });

  it("drops errors whose top frame is an extension script", () => {
    const e = new Error("ext");
    e.stack = "Error: ext\n    at f (moz-extension://abc/inject.js:1:1)";
    expect(errorFromEvent({ error: e })).toBeUndefined();
  });
});
