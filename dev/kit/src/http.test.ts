import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { close, HttpError, jsonBody, listen, logger, Router, toServer } from "./http.js";
import { seededRandom } from "./index.js";
import { JsonStore } from "./store.js";

describe("Router", () => {
  const r = new Router()
    .get("/v1/projects/:id", (req) => ({ status: 200, body: { id: req.params.id } }))
    .post("/boom", () => {
      throw new HttpError(409, { error: { code: "conflict" } });
    })
    .post("/echo", (req) => ({ status: 200, body: jsonBody(req) }));

  it("matches params, 404s unknown paths and 405s wrong methods", async () => {
    const base = { query: new URLSearchParams(), headers: {}, rawBody: "", url: "http://x/" };
    expect(await r.handle({ ...base, method: "GET", path: "/v1/projects/p%201" })).toEqual({
      status: 200,
      body: { id: "p 1" },
    });
    expect((await r.handle({ ...base, method: "GET", path: "/nope" })).status).toBe(404);
    expect((await r.handle({ ...base, method: "DELETE", path: "/v1/projects/x" })).status).toBe(405);
    expect(await r.handle({ ...base, method: "POST", path: "/boom" })).toEqual({
      status: 409,
      body: { error: { code: "conflict" } },
    });
    expect((await r.handle({ ...base, method: "POST", path: "/echo", rawBody: "{bad" })).status).toBe(400);
  });

  it("serves over real HTTP", async () => {
    const server = toServer(r, logger("test"));
    const port = await listen(server, 0);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/echo`, { method: "POST", body: '{"a":1}' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ a: 1 });
    } finally {
      await close(server);
    }
  });
});

describe("JsonStore", () => {
  it("persists atomically and reloads", () => {
    const path = join(mkdtempSync(join(tmpdir(), "pl-kit-")), "s.json");
    const parse = (raw: unknown) => raw as { n: number };
    const a = new JsonStore(path, () => ({ n: 0 }), parse);
    a.update((s) => {
      s.n = 5;
    });
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ n: 5 });
    expect(new JsonStore(path, () => ({ n: 0 }), parse).get().n).toBe(5);
  });

  it("refuses a corrupt file loudly instead of resetting it", () => {
    const path = join(mkdtempSync(join(tmpdir(), "pl-kit-")), "s.json");
    writeFileSync(path, "{nope");
    expect(
      () =>
        new JsonStore(
          path,
          () => ({}),
          (x) => x,
        ),
    ).toThrow(/invalid/);
  });
});

describe("seededRandom", () => {
  it("is deterministic", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
