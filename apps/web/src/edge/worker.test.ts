import { describe, expect, it, vi } from "vitest";
import worker, { isApiPath } from "./worker";

describe("web Worker", () => {
  it("sends api paths to the api and everything else to the app", () => {
    for (const p of ["/v1/me", "/v1", "/mcp", "/mcp/sse", "/ingest/v1/events", "/health"])
      expect(isApiPath(p), p).toBe(true);
    for (const p of [
      "/",
      "/home",
      "/problems/prb_1",
      "/v1x",
      "/mcpx",
      "/healthz",
      "/assets/v1.js",
      "/.well-known/apple-app-site-association",
    ])
      expect(isApiPath(p), p).toBe(false);
  });

  it("forwards the request untouched (same origin: cookies and passkeys keep working)", async () => {
    const api = { fetch: vi.fn(async () => new Response("api")) };
    const assets = { fetch: vi.fn(async () => new Response("app")) };
    const req = new Request("https://pl-prod-web.example.workers.dev/v1/me", { headers: { cookie: "s=1" } });
    expect(await (await worker.fetch(req, { API: api, ASSETS: assets })).text()).toBe("api");
    expect(api.fetch).toHaveBeenCalledWith(req);
    expect(await (await worker.fetch(new Request("https://x/home"), { API: api, ASSETS: assets })).text()).toBe("app");
  });
});
