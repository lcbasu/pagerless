import { describe, expect, it, vi } from "vitest";
import { APP_HEADERS } from "./headers";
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

  it("any host but the app address moves to it, path and query kept; api paths are never served off-origin", async () => {
    const app = "https://app.pagerless.dev";
    expect(redirectTo(new URL("https://app.pagerless.dev/home"), app)).toBeNull();
    expect(redirectTo(new URL("https://pl-prod-web.x.workers.dev/signup?next=%2Fhome"), app)).toBe(
      "https://app.pagerless.dev/signup?next=%2Fhome",
    );
    expect(redirectTo(new URL("https://pl-prod-web.x.workers.dev/home"), undefined)).toBeNull();
    const api = { fetch: vi.fn(async () => new Response("api")) };
    const assets = { fetch: vi.fn(async () => new Response("page")) };
    const env = { API: api, ASSETS: assets, APP_ORIGIN: app };
    const r = await worker.fetch(new Request("https://pl-prod-web.x.workers.dev/v1/me"), env);
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe("https://app.pagerless.dev/v1/me");
    expect(api.fetch).not.toHaveBeenCalled();
    expect(await (await worker.fetch(new Request("https://app.pagerless.dev/"), env)).text()).toBe("page");
  });

  it("app responses carry the security headers: no framing, strict CSP; api responses are untouched", async () => {
    const api = { fetch: vi.fn(async () => new Response("api", { headers: { "content-type": "application/json" } })) };
    const assets = {
      fetch: vi.fn(async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } })),
    };
    const env = { API: api, ASSETS: assets };
    const page = await worker.fetch(new Request("https://app.pagerless.dev/problems/prb_1"), env);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<!doctype html>");
    expect(page.headers.get("content-type")).toBe("text/html");
    for (const [k, v] of Object.entries(APP_HEADERS)) expect(page.headers.get(k), k).toBe(v);
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    // Cloudflare Web Analytics, inserted at the edge: its script and report address, nothing wider.
    expect(csp).toContain("script-src 'self' https://static.cloudflareinsights.com;");
    expect(csp).toContain("connect-src 'self' https://cloudflareinsights.com;");
    expect(csp).not.toMatch(/\*|https:(?:;| )/);
    expect(page.headers.get("x-frame-options")).toBe("DENY");

    const fromApi = await worker.fetch(new Request("https://app.pagerless.dev/v1/me"), env);
    expect(fromApi.headers.get("content-security-policy")).toBeNull();
    expect(fromApi.headers.get("content-type")).toBe("application/json");

    // Responses with immutable headers (as Workers Static Assets returns) still get them.
    assets.fetch.mockImplementationOnce(async () => Response.redirect("https://app.pagerless.dev/home", 307));
    const moved = await worker.fetch(new Request("https://app.pagerless.dev/old"), env);
    expect(moved.status).toBe(307);
    expect(moved.headers.get("location")).toBe("https://app.pagerless.dev/home");
    expect(moved.headers.get("x-frame-options")).toBe("DENY");
  });
});
