import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { Bridge, type Exec, type ExecResult } from "./bridge.js";

const BOOTED = JSON.stringify({ devices: { "iOS-27-0": [{ name: "iPhone 17", state: "Booted" }] } });
const NONE = JSON.stringify({ devices: { "iOS-27-0": [{ name: "iPhone 17", state: "Shutdown" }] } });

function setup(opts: { list?: ExecResult | "enoent"; push?: ExecResult } = {}) {
  const calls: Array<{ file: string; args: string[]; content?: string }> = [];
  const files = new Map<string, string>();
  const cleaned: string[] = [];
  const exec: Exec = async (file, args) => {
    const entry: { file: string; args: string[]; content?: string } = { file, args };
    if (args[1] === "push") entry.content = files.get(args[4] ?? "");
    calls.push(entry);
    if (args[1] === "list") {
      if (opts.list === "enoent") throw Object.assign(new Error("spawn xcrun ENOENT"), { code: "ENOENT" });
      return opts.list ?? { code: 0, stdout: BOOTED, stderr: "" };
    }
    return opts.push ?? { code: 0, stdout: "Notification sent to 'dev.pagerless.app'", stderr: "" };
  };
  let n = 0;
  const bridge = new Bridge({
    exec,
    bundleId: "dev.pagerless.app",
    now: () => 1000,
    id: () => `psh_${++n}`,
    log: () => {},
    writePayload: async (json) => {
      const path = `/tmp/fake-${n}.apns`;
      files.set(path, json);
      return { path, cleanup: async () => void cleaned.push(path) };
    },
  });
  const app = buildApp(bridge);
  const req = (method: string, path: string, body?: unknown) =>
    app.handle({
      method,
      path,
      query: new URLSearchParams(),
      headers: {},
      rawBody: body === undefined ? "" : JSON.stringify(body),
      url: `http://localhost:3400${path}`,
    });
  return { req, calls, cleaned };
}

const iosPush = {
  platform: "ios",
  deviceToken: "a1b2c3",
  payload: {
    aps: { alert: { title: "Payments stopped", body: "Maya's Shop" }, "interruption-level": "time-sensitive" },
    problemId: "prb_1",
  },
};

describe("push-bridge", () => {
  it("runs `xcrun simctl push booted <bundleId> <file>` with the payload JSON, argv only, and cleans up", async () => {
    const t = setup();
    const r = await t.req("POST", "/push", iosPush);
    expect(r).toMatchObject({ status: 202, body: { status: "delivered", platform: "ios" } });
    const push = t.calls.find((c) => c.args[1] === "push");
    expect(push?.file).toBe("xcrun");
    expect(push?.args.slice(0, 4)).toEqual(["simctl", "push", "booted", "dev.pagerless.app"]);
    expect(JSON.parse(push?.content ?? "{}")).toEqual(iosPush.payload);
    expect(t.cleaned).toHaveLength(1);
  });

  it("skips with a clear status when no Simulator is booted, and still records it for e2e", async () => {
    const t = setup({ list: { code: 0, stdout: NONE, stderr: "" } });
    const r = await t.req("POST", "/push", iosPush);
    expect(r).toMatchObject({ status: 202, body: { status: "skipped_no_simulator" } });
    expect(t.calls.some((c) => c.args[1] === "push")).toBe(false);
    const list = (await t.req("GET", "/pushes")).body as { pushes: unknown[] };
    expect(list.pushes).toHaveLength(1);
  });

  it("skips when xcrun is missing (not a Mac)", async () => {
    const t = setup({ list: "enoent" });
    expect((await t.req("POST", "/push", iosPush)).body).toMatchObject({ status: "skipped_no_xcrun" });
  });

  it("reports a simctl failure as 502 so the sender records a failed delivery", async () => {
    const t = setup({ push: { code: 1, stdout: "", stderr: "Invalid device: booted" } });
    const r = await t.req("POST", "/push", iosPush);
    expect(r).toMatchObject({ status: 502, body: { status: "failed", detail: "Invalid device: booted" } });
  });

  it("logs Android pushes without touching simctl", async () => {
    const t = setup();
    const r = await t.req("POST", "/push", {
      platform: "android",
      deviceToken: "fcm-token",
      payload: { data: { problemId: "prb_1" } },
    });
    expect(r).toMatchObject({ status: 202, body: { status: "logged" } });
    expect(t.calls).toHaveLength(0);
  });

  it("validates the request: platform, token, and an aps object for iOS", async () => {
    const t = setup();
    expect((await t.req("POST", "/push", { ...iosPush, platform: "web" })).status).toBe(400);
    expect((await t.req("POST", "/push", { ...iosPush, deviceToken: "" })).status).toBe(400);
    expect((await t.req("POST", "/push", { ...iosPush, payload: { alert: "x" } })).status).toBe(400);
    expect((await t.req("POST", "/push", { ...iosPush, payload: { aps: "x" } })).status).toBe(400);
  });

  it("keeps only the last 100 pushes, newest first, and can be cleared", async () => {
    const t = setup({ list: { code: 0, stdout: NONE, stderr: "" } });
    for (let i = 0; i < 105; i++) await t.req("POST", "/push", { ...iosPush, deviceToken: `tok${i}` });
    const list = (await t.req("GET", "/pushes")).body as { pushes: Array<{ deviceToken: string }> };
    expect(list.pushes).toHaveLength(100);
    expect(list.pushes[0]?.deviceToken).toBe("tok104");
    expect(list.pushes[99]?.deviceToken).toBe("tok5");
    await t.req("DELETE", "/pushes");
    expect(((await t.req("GET", "/pushes")).body as { pushes: unknown[] }).pushes).toHaveLength(0);
  });
});
