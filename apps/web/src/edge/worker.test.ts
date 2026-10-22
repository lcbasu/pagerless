import { describe, expect, it, vi } from "vitest";
import worker, { isApiPath, redirectTo } from "./worker";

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

  it("the bare domain is the marketing site; app paths move to the app address, path and query kept", async () => {
    const app = "https://app.pagerless.dev";
    for (const p of ["/", "/assets/index-abc.js", "/favicon.svg", "/.well-known/apple-app-site-association"])
      expect(redirectTo(new URL(`https://pagerless.dev${p}`), app), p).toBeNull();
    expect(redirectTo(new URL("https://pagerless.dev/signup?next=%2Fhome"), app)).toBe(
      "https://app.pagerless.dev/signup?next=%2Fhome",
    );
    expect(redirectTo(new URL("https://app.pagerless.dev/home"), app)).toBeNull();
    expect(redirectTo(new URL("https://www.pagerless.dev/"), app)).toBe("https://app.pagerless.dev/");
    expect(redirectTo(new URL("https://pl-prod-web.x.workers.dev/home"), undefined)).toBeNull();
    const api = { fetch: vi.fn(async () => new Response("api")) };
    const assets = { fetch: vi.fn(async () => new Response("page")) };
    const env = { API: api, ASSETS: assets, APP_ORIGIN: app };
    const r = await worker.fetch(new Request("https://pagerless.dev/v1/me"), env);
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("https://app.pagerless.dev/v1/me");
    expect(api.fetch).not.toHaveBeenCalled();
    expect(await (await worker.fetch(new Request("https://pagerless.dev/"), env)).text()).toBe("page");
  });
});
