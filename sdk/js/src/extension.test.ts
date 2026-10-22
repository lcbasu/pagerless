import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionApi, ExtensionMessageSender, ExtensionOptions, ExtensionTarget } from "./extension.js";
import { resetForTests } from "./global.js";
import { fakeIngest } from "./test-helpers.js";
import type { OutgoingEvent } from "./types.js";
import { SDK_VERSION } from "./version.js";

type Ext = typeof import("./extension.js");

const ID = "abcdefghijklmnopabcdefghijklmnop";
const BASE = `chrome-extension://${ID}/`;
const KEY = "pl_pub_abcdefgh1234";

class FakeEvent<A extends unknown[]> {
  listeners: ((...args: A) => unknown)[] = [];
  addListener(l: (...args: A) => unknown): void {
    this.listeners.push(l);
  }
  removeListener(l: (...args: A) => unknown): void {
    this.listeners = this.listeners.filter((x) => x !== l);
  }
  emit(...args: A): void {
    for (const l of [...this.listeners]) l(...args);
  }
}

type Sender = ExtensionMessageSender;

/** One installed extension: storage and the message bus are shared by every context. */
function world() {
  const store = new Map<string, unknown>();
  const onMessage = new FakeEvent<[unknown, Sender, (r?: unknown) => void]>();
  const onChanged = new FakeEvent<[Record<string, { newValue?: unknown }>, string]>();
  const alarms = { created: [] as string[], cleared: [] as string[], onAlarm: new FakeEvent<[{ name: string }]>() };
  const messages: unknown[] = [];

  function api(opts: { alarms?: boolean } = {}): ExtensionApi & { onStartup: FakeEvent<[]> } {
    const onStartup = new FakeEvent<[]>();
    return {
      onStartup,
      runtime: {
        id: ID,
        getManifest: () => ({ name: "Demo Helper", version: "1.4.2" }),
        getURL: (p: string) => `${BASE}${p}`,
        sendMessage: async (message: unknown) => {
          messages.push(message);
          if (onMessage.listeners.length === 0) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
          let answer: unknown;
          onMessage.emit(structuredClone(message), { id: ID }, (r) => {
            answer ??= r;
          });
          return answer;
        },
        onMessage,
        onStartup,
      },
      storage: {
        local: {
          get: async (keys: string[]) =>
            Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, structuredClone(store.get(k))])),
          set: async (items: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
            onChanged.emit(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { newValue: v }])), "local");
          },
          remove: async (keys: string | string[]) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
          },
        },
        onChanged,
      },
      ...(opts.alarms
        ? {
            alarms: {
              create: (name: string) => void alarms.created.push(name),
              clear: (name: string) => void alarms.cleared.push(name),
              onAlarm: alarms.onAlarm,
            },
          }
        : {}),
    };
  }
  return { store, onMessage, alarms, messages, api };
}

/** A service worker global: no document, no window. */
class WorkerScope extends EventTarget {
  navigator = { userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/141.0.7390.54 Safari/537.36" };
}

/** A web page a content script runs in. */
class PageWindow extends EventTarget {
  document = {};
  location = { protocol: "https:", pathname: "/account/42", href: "https://bank.example/account/42?tab=1" };
}

/** The extension's popup. */
class PopupWindow extends EventTarget {
  document = {};
  location = { protocol: "chrome-extension:", pathname: "/popup.html" };
}

function errorEvent(fields: Record<string, unknown>): Event {
  return Object.assign(new Event("error"), fields);
}

function rejection(reason: unknown): Event {
  return Object.assign(new Event("unhandledrejection"), { reason });
}

function ownError(message: string, file = "background.js"): Error {
  const e = new Error(message);
  e.stack = `Error: ${message}\n    at run (${BASE}${file}:10:5)\n    at ${BASE}${file}:20:1`;
  return e;
}

/** A fresh copy of the module: what a service worker gets when the browser starts it again. */
async function load(): Promise<Ext> {
  vi.resetModules();
  return import("./extension.js");
}

function start(ext: Ext, opts: ExtensionOptions): void {
  const c = ext.init({ key: KEY, endpoint: "http://ingest.invalid/ingest/v1/events", envSource: {}, ...opts });
  expect(c).toBeDefined();
}

async function settle(ms = 300): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

function storedQueue(store: Map<string, unknown>): { events: OutgoingEvent[]; dropped: number } | undefined {
  return store.get("pagerless.queue") as { events: OutgoingEvent[]; dropped: number } | undefined;
}

function savedEvent(i: number, extra: Partial<OutgoingEvent> = {}): OutgoingEvent {
  return {
    v: 1,
    id: `evt_${String(i).padStart(24, "0")}`,
    type: "error",
    ts: 1_792_670_400_000 + i,
    service: "Demo Helper",
    env: "production",
    count: 1,
    error: { type: "TypeError", message: `old ${i}` },
    ...extra,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
});

afterEach(async () => {
  const ext = await import("./extension.js");
  ext.init({ api: undefined }); // tears the last one down (no key: stays off)
  resetForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("background service worker", () => {
  it("reports uncaught errors and unhandled rejections on self, with extension tags and no sdk header", async () => {
    const w = world();
    const ingest = fakeIngest();
    const scope = new WorkerScope();
    const ext = await load();
    start(ext, { api: w.api(), target: scope as unknown as ExtensionTarget, fetch: ingest.fetch });
    expect(ext.detectContext(w.api(), scope as unknown as ExtensionTarget)).toBe("background");

    scope.dispatchEvent(errorEvent({ error: ownError("sync failed") }));
    scope.dispatchEvent(rejection(ownError("fetch failed", "worker.js")));
    await settle();

    const events = ingest.events();
    expect(events.map((e) => e.error?.message).sort()).toEqual(["fetch failed", "sync failed"]);
    const ev = events[0];
    expect(ev?.service).toBe("Demo Helper");
    expect(ev?.release).toBe("1.4.2");
    expect(ev?.tags).toMatchObject({
      sdk: `pagerless-js/${SDK_VERSION} (extension)`,
      runtime: "extension",
      "extension.context": "background",
      "app.version": "1.4.2",
      browser: "Chrome 141",
      handled: "no",
    });
    expect(events.map((e) => e.tags?.mechanism).sort()).toEqual(["uncaught", "unhandledrejection"]);
    expect(events.every((e) => e.route === undefined)).toBe(true);
    expect(ingest.sent[0]?.headers["x-pagerless-sdk"]).toBeUndefined();
    expect(ingest.sent[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    // Delivered: the stored copy is empty again.
    expect(storedQueue(w.store)?.events).toEqual([]);
  });

  it("keeps events in storage on 5xx and sends them after the worker is started again", async () => {
    const w = world();
    const down = fakeIngest(503);
    let ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: down.fetch });
    ext.capture(ownError("quota exceeded"));
    await settle();
    expect(down.sent.length).toBeGreaterThan(0);
    expect(storedQueue(w.store)?.events.map((e) => e.error?.message)).toEqual(["quota exceeded"]);

    // The browser stops the worker (nothing more runs) and later starts a fresh one.
    ext.init({ api: undefined });
    resetForTests();
    const up = fakeIngest(202);
    ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: up.fetch });
    await settle();
    expect(up.events().map((e) => e.error?.message)).toEqual(["quota exceeded"]);
    expect(storedQueue(w.store)?.events).toEqual([]);
  });

  it("drops a batch the server refuses (4xx) and forgets it", async () => {
    const w = world();
    const ingest = fakeIngest(422);
    const ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: ingest.fetch });
    ext.capture(ownError("bad"));
    await settle();
    expect(ingest.sent).toHaveLength(1);
    expect(storedQueue(w.store)?.events).toEqual([]);
  });

  it("caps the stored queue at 200 events, drops the oldest and reports the count on the next event", async () => {
    const w = world();
    w.store.set("pagerless.queue", { v: 1, events: Array.from({ length: 250 }, (_, i) => savedEvent(i)), dropped: 0 });
    const down = fakeIngest(503);
    const ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: down.fetch });
    await settle();
    const q = storedQueue(w.store);
    expect(q?.events).toHaveLength(200);
    expect(q?.events[0]?.error?.message).toBe("old 50");
    expect(q?.dropped).toBe(50);

    ext.capture(ownError("newest"));
    await settle();
    const newest = storedQueue(w.store)?.events.find((e) => e.error?.message === "newest");
    expect(newest?.tags?.dropped).toBe("50");
    expect(storedQueue(w.store)?.events[0]?.error?.message).toBe("old 51"); // it pushed the oldest out
  });

  it("caps the stored queue at 512 KB", async () => {
    const w = world();
    const big = (i: number) => savedEvent(i, { error: { type: "Error", message: "m", stack: "x".repeat(15_000) } });
    w.store.set("pagerless.queue", { v: 1, events: Array.from({ length: 60 }, (_, i) => big(i)) });
    const ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: fakeIngest(503).fetch });
    await settle();
    const q = storedQueue(w.store);
    expect(JSON.stringify(q?.events).length).toBeLessThanOrEqual(512 * 1024);
    expect(q?.events.at(-1)?.id).toBe(big(59).id);
    expect(q?.dropped).toBeGreaterThan(20);
  });

  it("leaves malformed stored events out", async () => {
    const w = world();
    w.store.set("pagerless.queue", {
      v: 1,
      events: [savedEvent(1), { v: 1, type: "heartbeat" }, "junk", savedEvent(2, { id: "x" })],
    });
    const ingest = fakeIngest();
    const ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: ingest.fetch });
    await settle();
    expect(ingest.events().map((e) => e.id)).toEqual([savedEvent(1).id]);
  });

  it("sets an alarm while events wait (alarms permission) and clears it once they are sent", async () => {
    const w = world();
    let status = 503;
    const ingest = fakeIngest(() => status);
    const ext = await load();
    start(ext, {
      api: w.api({ alarms: true }),
      target: new WorkerScope() as unknown as ExtensionTarget,
      fetch: ingest.fetch,
    });
    await settle();
    expect(w.alarms.cleared).toEqual(["pagerless.flush"]); // a leftover from an earlier run
    ext.capture(ownError("offline"));
    await settle();
    expect(w.alarms.created).toEqual(["pagerless.flush"]);

    status = 202;
    w.alarms.onAlarm.emit({ name: "pagerless.flush" });
    await settle(400_000); // past any backoff
    expect(ingest.sent.at(-1)?.events.map((e) => e.error?.message)).toEqual(["offline"]);
    expect(storedQueue(w.store)?.events).toEqual([]);
    expect(w.alarms.cleared).toEqual(["pagerless.flush", "pagerless.flush"]);
  });

  it("lowers wake to tell: anyone can read a client key out of an extension", async () => {
    const w = world();
    const ingest = fakeIngest();
    const ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: ingest.fetch });
    ext.event({ title: "Sync stuck", severity: "wake" });
    await settle();
    expect(ingest.events()[0]?.severity).toBe("tell");
  });

  it("warns once when given a server key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const w = world();
    const ext = await load();
    const opts = { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: fakeIngest().fetch };
    start(ext, { ...opts, key: "pl_live_abcdefgh1234" });
    start(ext, { ...opts, key: "pl_live_abcdefgh1234" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("client key (pl_pub_");
  });
});

describe("content scripts", () => {
  async function pair(): Promise<{
    w: ReturnType<typeof world>;
    ingest: ReturnType<typeof fakeIngest>;
    page: PageWindow;
    cs: Ext;
    contentFetch: ReturnType<typeof vi.fn>;
  }> {
    const w = world();
    const ingest = fakeIngest();
    const bg = await load();
    start(bg, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: ingest.fetch });
    const page = new PageWindow();
    const contentFetch = vi.fn(ingest.fetch);
    const cs = await load();
    start(cs, { api: w.api(), target: page as unknown as ExtensionTarget, fetch: contentFetch as typeof fetch });
    return { w, ingest, page, cs, contentFetch };
  }

  it("hands its own errors to the background, which sends them; never the page's URL", async () => {
    const { w, ingest, page, contentFetch } = await pair();
    page.dispatchEvent(
      errorEvent({ error: ownError("could not read https://bank.example/account/42?tab=1", "content.js") }),
    );
    await settle();
    expect(contentFetch).not.toHaveBeenCalled();
    expect(w.messages).toHaveLength(1);
    const events = ingest.events();
    expect(events).toHaveLength(1);
    expect(events[0]?.tags?.["extension.context"]).toBe("content");
    expect(events[0]?.route).toBeUndefined();
    expect(events[0]?.error?.message).toBe("could not read [url]");
    expect(JSON.stringify(ingest.sent)).not.toContain("bank.example");
    expect(JSON.stringify(w.messages)).not.toContain("bank.example");
  });

  it("drops routes and page URLs given to capture() and event() too", async () => {
    const { ingest, cs } = await pair();
    cs.capture(new Error("boom"), { route: "/account/42", tags: { where: "https://bank.example/x" } });
    cs.event({ title: "Form on https://bank.example/pay failed", route: "/pay" });
    await settle();
    const events = ingest.events();
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.route === undefined)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("bank.example");
  });

  it("ignores the page's own errors and rejections", async () => {
    const { ingest, page, w } = await pair();
    const pageErr = new Error("page broke");
    pageErr.stack = "Error: page broke\n    at https://bank.example/app.js:1:2";
    page.dispatchEvent(errorEvent({ error: pageErr, filename: "https://bank.example/app.js" }));
    page.dispatchEvent(errorEvent({ message: "Uncaught x", filename: "https://bank.example/app.js" }));
    page.dispatchEvent(rejection(pageErr));
    page.dispatchEvent(rejection("plain string"));
    // Another extension's error is not ours either.
    const other = new Error("other");
    other.stack = "Error: other\n    at chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/c.js:1:1";
    page.dispatchEvent(rejection(other));
    await settle();
    expect(w.messages).toEqual([]);
    expect(ingest.events()).toEqual([]);

    page.dispatchEvent(rejection(ownError("ours", "content.js")));
    await settle();
    expect(ingest.events().map((e) => e.error?.message)).toEqual(["ours"]);
  });

  it("keeps events in memory when no background listens (never sends from the page)", async () => {
    const w = world();
    const contentFetch = vi.fn(fakeIngest().fetch);
    const cs = await load();
    start(cs, {
      api: w.api(),
      target: new PageWindow() as unknown as ExtensionTarget,
      fetch: contentFetch as typeof fetch,
    });
    cs.capture(ownError("lonely", "content.js"));
    await settle(2000);
    expect(w.messages.length).toBeGreaterThan(0);
    expect(contentFetch).not.toHaveBeenCalled();
    expect(cs.getClient()?.stats.queued).toBe(1);
  });

  it("the background accepts relayed events only from its own extension, and only well-formed ones", async () => {
    const w = world();
    const ingest = fakeIngest();
    const bg = await load();
    start(bg, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: ingest.fetch });
    const answers: unknown[] = [];
    const reply = (r?: unknown) => answers.push(r);
    const good = savedEvent(7, { tags: { "extension.context": "content" }, route: "/leak" });

    w.onMessage.emit({ __pagerless: 1, events: [good] }, { id: "someone-else" }, reply);
    w.onMessage.emit({ __pagerless: 1, events: "nope" }, { id: ID }, reply);
    w.onMessage.emit(
      { __pagerless: 1, events: Array.from({ length: 501 }, (_, i) => savedEvent(i)) },
      { id: ID },
      reply,
    );
    w.onMessage.emit({ hello: 1 }, { id: ID }, reply); // not ours: no answer
    await settle();
    expect(ingest.events()).toEqual([]);
    expect(answers).toEqual([
      { __pagerless: 1, ok: false },
      { __pagerless: 1, ok: false },
      { __pagerless: 1, ok: false },
    ]);

    const evil = { ...savedEvent(8), type: "deploy" };
    const huge = savedEvent(9, { error: { type: "E", message: "m".repeat(10_000) }, severity: "wake" });
    w.onMessage.emit({ __pagerless: 1, events: [good, evil, huge, null] }, { id: ID }, reply);
    await settle();
    const sent = ingest.events();
    expect(sent.map((e) => e.id)).toEqual([good.id, huge.id]);
    expect(sent[0]?.route).toBeUndefined(); // a content event never carries a route
    expect(sent[1]?.error?.message).toHaveLength(2000);
    expect(sent[1]?.severity).toBe("tell");
  });
});

describe("extension pages", () => {
  it("reports popup errors with the popup's own path, through the background", async () => {
    const w = world();
    const ingest = fakeIngest();
    const bg = await load();
    start(bg, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: ingest.fetch });
    const popup = new PopupWindow();
    const page = await load();
    expect(page.detectContext(w.api(), popup as unknown as ExtensionTarget)).toBe("page");
    start(page, { api: w.api(), target: popup as unknown as ExtensionTarget, fetch: ingest.fetch });
    popup.dispatchEvent(errorEvent({ error: new Error("button broke") }));
    await settle();
    const ev = ingest.events()[0];
    expect(ev?.route).toBe("/popup.html");
    expect(ev?.tags?.["extension.context"]).toBe("page");
    expect(w.messages).toHaveLength(1);
  });

  it("sends directly when there is no background", async () => {
    const w = world();
    const ingest = fakeIngest();
    const page = await load();
    start(page, { api: w.api(), target: new PopupWindow() as unknown as ExtensionTarget, fetch: ingest.fetch });
    page.capture(new Error("options page broke"));
    await settle();
    expect(ingest.events().map((e) => e.error?.message)).toEqual(["options page broke"]);
  });
});

describe("opt-out", () => {
  it("setEnabled(false) clears the queue, sends nothing, and is remembered after a restart", async () => {
    const w = world();
    const down = fakeIngest(503);
    let ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: down.fetch });
    ext.capture(ownError("waiting"));
    await settle();
    expect(storedQueue(w.store)?.events).toHaveLength(1);

    await ext.setEnabled(false);
    await settle();
    expect(w.store.has("pagerless.queue")).toBe(false);
    expect(w.store.get("pagerless.enabled")).toBe(false);
    expect(await ext.isEnabled()).toBe(false);
    expect(ext.capture(ownError("after"))).toBeUndefined();

    ext.init({ api: undefined });
    resetForTests();
    const up = fakeIngest(202);
    ext = await load();
    start(ext, { api: w.api(), target: new WorkerScope() as unknown as ExtensionTarget, fetch: up.fetch });
    ext.capture(ownError("still off"));
    await settle();
    expect(up.sent).toEqual([]);
    expect(w.store.has("pagerless.queue")).toBe(false);

    await ext.setEnabled(true);
    ext.capture(ownError("back on"));
    await settle();
    expect(up.events().map((e) => e.error?.message)).toEqual(["back on"]);
  });

  it("turning off in the popup turns the background off too", async () => {
    const w = world();
    let status = 503;
    const ingest = fakeIngest(() => status);
    const scope = new WorkerScope();
    const bg = await load();
    start(bg, { api: w.api(), target: scope as unknown as ExtensionTarget, fetch: ingest.fetch });
    bg.capture(ownError("waiting"));
    await settle();
    const popup = await load();
    start(popup, { api: w.api(), target: new PopupWindow() as unknown as ExtensionTarget, fetch: ingest.fetch });
    await popup.setEnabled(false);
    await settle();
    expect(w.store.has("pagerless.queue")).toBe(false);
    status = 202;
    const before = ingest.sent.length;
    scope.dispatchEvent(errorEvent({ error: ownError("ignored") }));
    await settle(400_000);
    expect(ingest.sent.length).toBe(before);
    expect(w.store.has("pagerless.queue")).toBe(false);
  });
});

describe("browserName", () => {
  it("is coarse: name and major version", async () => {
    const { browserName } = await import("./extension.js");
    expect(
      browserName({
        userAgentData: {
          brands: [
            { brand: "Not=A?Brand", version: "24" },
            { brand: "Google Chrome", version: "141" },
          ],
        },
      }),
    ).toBe("Chrome 141");
    expect(browserName({ userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0" })).toBe(
      "Firefox 141",
    );
    expect(
      browserName({ userAgent: "Mozilla/5.0 AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0" }),
    ).toBe("Edge 141");
    expect(browserName({})).toBeUndefined();
  });
});
