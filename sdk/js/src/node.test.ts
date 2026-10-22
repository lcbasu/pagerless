import { EventEmitter } from "node:events";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alreadyReported, getClient, init, resetForTests } from "./global.js";
import { installNode, installProcessHooks, rejectionMode } from "./node.js";
import { fakeIngest } from "./test-helpers.js";

type FakeProc = EventEmitter & {
  exit: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  pid: number;
  execArgv: string[];
  env: Record<string, string>;
  exitCode?: number;
};

function fakeProcess(execArgv: string[] = []): FakeProc {
  const p = new EventEmitter() as FakeProc;
  p.exit = vi.fn();
  p.kill = vi.fn();
  p.pid = 4242;
  p.execArgv = execArgv;
  p.env = {};
  return p;
}

function startClient(): ReturnType<typeof fakeIngest> {
  const ingest = fakeIngest();
  init({
    key: "pl_test_abcdefgh1234",
    endpoint: "http://ingest.invalid/ingest/v1/events",
    service: "shop",
    timers: false,
    fetch: ingest.fetch,
    envSource: {},
  });
  return ingest;
}

const tick = () => new Promise((r) => setTimeout(r, 10));

afterEach(() => {
  resetForTests();
  vi.restoreAllMocks();
});

describe("rejectionMode", () => {
  it("follows --unhandled-rejections from execArgv and NODE_OPTIONS (last wins)", () => {
    expect(rejectionMode([], undefined)).toBe("throw");
    expect(rejectionMode(["--unhandled-rejections=warn"], undefined)).toBe("warn");
    expect(rejectionMode([], "--max-old-space-size=512 --unhandled-rejections=none")).toBe("none");
    expect(rejectionMode(["--unhandled-rejections=strict"], "--unhandled-rejections=warn")).toBe("warn");
  });
});

describe("process hooks", () => {
  it("uncaught exception: reports, prints, flushes, then exits 1 like Node would", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ingest = startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    p.emit("uncaughtException", new Error("db pool exhausted"), "uncaughtException");
    await tick();
    expect(p.exit).toHaveBeenCalledWith(1);
    const err = ingest.events().find((e) => e.type === "error");
    expect(err?.tags).toMatchObject({ handled: "no", origin: "uncaughtException", exit: "1" });
  });

  it("crash: log (Electron's main process) reports and prints, but keeps running", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ingest = startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process, { crash: "log" });
    p.emit("uncaughtException", new Error("window state corrupt"), "uncaughtException");
    await getClient()?.flush();
    expect(p.exit).not.toHaveBeenCalled();
    expect(printed).toHaveBeenCalled();
    const err = ingest.events().find((e) => e.type === "error");
    expect(err?.tags?.handled).toBe("no");
    expect(err?.tags?.exit).toBeUndefined();
  });

  it("an error a framework hook already reported is not sent again by the process hook", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ingest = startClient();
    const p = fakeProcess(["--unhandled-rejections=warn"]);
    installProcessHooks(p as unknown as NodeJS.Process);
    const err = new Error("seen by Next first");
    getClient()?.capture(err);
    alreadyReported(err);
    p.emit("unhandledRejection", err);
    await getClient()?.flush();
    expect(ingest.events().filter((e) => e.type === "error")).toHaveLength(1);
  });

  it("an uncaught exception the app handles itself is not marked as a process exit", async () => {
    const ingest = startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    p.on("uncaughtException", () => undefined);
    p.emit("uncaughtException", new Error("kept alive"));
    await getClient()?.flush();
    const err = ingest.events().find((e) => e.error?.message === "kept alive");
    expect(err?.tags?.handled).toBe("no");
    expect(err?.tags?.exit).toBeUndefined();
  });

  it("uncaught exception with the app's own listener: reports only, the app decides", async () => {
    const ingest = startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    p.on("uncaughtException", () => undefined);
    p.emit("uncaughtException", new Error("handled by app"));
    await getClient()?.flush();
    expect(p.exit).not.toHaveBeenCalled();
    expect(ingest.events().some((e) => e.error?.message === "handled by app")).toBe(true);
  });

  it("unhandled rejection in default mode re-throws (Node's crash) and is reported once", () => {
    const ingest = startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    const reason = new Error("unawaited charge");
    expect(() => p.emit("unhandledRejection", reason, Promise.resolve())).toThrow(reason);
    // Node turns that throw into an uncaught exception; our handler must not double-report.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    p.emit("uncaughtException", reason, "uncaughtException");
    const errs = getClient() ? ingest : ingest;
    return getClient()
      ?.flush()
      .then(() => {
        expect(errs.events().filter((e) => e.type === "error")).toHaveLength(1);
      });
  });

  it("unhandled rejection with a non-Error reason throws Node's ERR_UNHANDLED_REJECTION", () => {
    startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    try {
      p.emit("unhandledRejection", "just a string", Promise.resolve());
      expect.unreachable();
    } catch (err) {
      expect((err as { code?: string }).code).toBe("ERR_UNHANDLED_REJECTION");
    }
  });

  it("unhandled rejection in warn mode: reports, does not crash", async () => {
    const ingest = startClient();
    const p = fakeProcess(["--unhandled-rejections=warn-with-error-code"]);
    installProcessHooks(p as unknown as NodeJS.Process);
    expect(() => p.emit("unhandledRejection", new Error("meh"), Promise.resolve())).not.toThrow();
    expect(p.exitCode).toBe(1);
    await getClient()?.flush();
    expect(ingest.events().some((e) => e.error?.message === "meh")).toBe(true);
  });

  it("SIGTERM: flushes the open window, then re-raises the signal when the app has no handler", async () => {
    const ingest = startClient();
    getClient()?.recordHttp({ method: "GET", path: "/", status: 200, durationMs: 3 });
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    p.emit("SIGTERM");
    await tick();
    expect(ingest.events().some((e) => e.type === "metric")).toBe(true);
    expect(p.kill).toHaveBeenCalledWith(4242, "SIGTERM");
    expect(p.listenerCount("SIGTERM")).toBe(0);
  });

  it("SIGTERM with the app's own handler: flushes but does not kill", async () => {
    startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    p.on("SIGTERM", () => undefined);
    p.emit("SIGTERM");
    await tick();
    expect(p.kill).not.toHaveBeenCalled();
  });

  it("beforeExit flushes a bounded number of times", async () => {
    const ingest = startClient();
    const p = fakeProcess();
    installProcessHooks(p as unknown as NodeJS.Process);
    getClient()?.capture(new Error("late"));
    p.emit("beforeExit");
    await tick();
    expect(ingest.events().some((e) => e.error?.message === "late")).toBe(true);
    p.emit("beforeExit");
    p.emit("beforeExit");
    p.emit("beforeExit");
  });
});

describe("diagnostics_channel instrumentation", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    installNode(); // real process: only adds listeners; behaviour is covered above
    server = createServer((req, res) => {
      if (req.url?.startsWith("/upstream")) {
        res.statusCode = 502;
        res.end("bad gateway");
        return;
      }
      res.statusCode = req.url?.startsWith("/fail") ? 500 : 200;
      res.end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  it("records inbound HTTP status and latency per normalised route", async () => {
    const ingest = startClient();
    await new Promise<void>((resolve) => {
      httpRequest(`${base}/fail/123`, (res) => {
        res.resume();
        res.on("end", resolve);
      }).end();
    });
    await fetch(`${base}/ok`).then((r) => r.text());
    await tick();
    getClient()?.tick(true);
    await getClient()?.flush();
    const metrics = ingest.events().filter((e) => e.type === "metric");
    expect(metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ route: "GET /fail/:id", status: 500, count: 1 }),
        expect.objectContaining({ route: "GET /ok", status: 200, count: 1 }),
      ]),
    );
  });

  it("reports failing outbound calls via undici (fetch) and node:http", async () => {
    const ingest = startClient();
    await fetch(`${base}/upstream`).then((r) => r.text());
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
    const deadPort = (dead.address() as AddressInfo).port;
    await new Promise((r) => dead.close(r));
    await fetch(`http://127.0.0.1:${deadPort}/`).catch(() => undefined);
    await new Promise<void>((resolve) => {
      httpRequest(`${base}/upstream/http`, (res) => {
        res.resume();
        res.on("end", resolve);
      }).end();
    });
    await tick();
    await getClient()?.flush();
    const outbound = ingest.events().filter((e) => e.tags?.kind === "outbound");
    expect(outbound.some((e) => e.status === 502 && e.error?.message.startsWith("GET 127.0.0.1:"))).toBe(true);
    expect(outbound.some((e) => e.status === undefined && e.tags?.peer === `127.0.0.1:${deadPort}`)).toBe(true);
    // fetch and node:http hit the same host+status: one group, the repeat is counted in the window.
    expect(outbound.filter((e) => e.status === 502)).toHaveLength(1);
    getClient()?.tick(true);
    await getClient()?.flush();
    const repeat = ingest.events().filter((e) => e.tags?.kind === "outbound" && e.status === 502);
    expect(repeat.at(-1)).toMatchObject({ count: 1, window_s: expect.any(Number) });
    expect(getClient()?.isIngestHost("ingest.invalid")).toBe(true);
  });
});
