import { describe, expect, it } from "vitest";
import { fingerprint, normalizeFile, normalizeMessage, normalizeRoute, topFrames } from "./fingerprint.js";

const stackA = `TypeError: Cannot read properties of undefined (reading 'id')
    at chargeCard (/var/task/.next/server/app/api/pay/route.js:41:17)
    at async POST (/var/task/.next/server/app/api/pay/route.js:12:5)
    at async handler (/var/task/node_modules/.pnpm/next@15.1.0/node_modules/next/dist/server/base-server.js:900:3)
    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)`;

// Same code path after a redeploy: different build dir, shifted lines and columns.
const stackB = `TypeError: Cannot read properties of undefined (reading 'customer')
    at chargeCard (/tmp/build-91af/.next/server/app/api/pay/route.js:58:9)
    at async POST (/tmp/build-91af/.next/server/app/api/pay/route.js:13:1)
    at async handler (/tmp/build-91af/node_modules/.pnpm/next@15.2.0/node_modules/next/dist/server/base-server.js:950:3)
    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)`;

describe("fingerprint", () => {
  it("is stable across deploys (paths, line numbers, versions and message details change)", () => {
    const a = fingerprint({ type: "TypeError", stack: stackA, message: "x", route: "POST /api/pay" });
    const b = fingerprint({ type: "TypeError", stack: stackB, message: "y", route: "POST /api/pay" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });

  it("differs by error type, route and code path", () => {
    const base = fingerprint({ type: "TypeError", stack: stackA, route: "POST /api/pay" });
    expect(fingerprint({ type: "RangeError", stack: stackA, route: "POST /api/pay" })).not.toBe(base);
    expect(fingerprint({ type: "TypeError", stack: stackA, route: "GET /api/cart" })).not.toBe(base);
    const other = stackA.replace(/chargeCard/g, "refundCard");
    expect(fingerprint({ type: "TypeError", stack: other, route: "POST /api/pay" })).not.toBe(base);
  });

  it("ignores bundler content hashes", () => {
    const s1 = "Error: x\n    at f (https://shop.dev/_next/static/chunks/page-3f9a1c2b7d.js:1:200)";
    const s2 = "Error: x\n    at f (https://shop.dev/_next/static/chunks/page-a81b22e0c4.js:1:999)";
    expect(fingerprint({ type: "Error", stack: s1 })).toBe(fingerprint({ type: "Error", stack: s2 }));
  });

  it("parses Firefox/Safari frames", () => {
    const gecko = "chargeCard@https://shop.dev/app.js:10:5\nPOST@https://shop.dev/app.js:2:1";
    expect(topFrames(gecko)).toEqual(["chargeCard@app.js", "POST@app.js"]);
  });

  it("falls back to the normalised message when there is no stack", () => {
    const a = fingerprint({ type: "NonError", message: "user 41 not found (id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc)" });
    const b = fingerprint({ type: "NonError", message: "user 9 not found (id 00000000-1b2c-4d5e-8f90-123456789abc)" });
    expect(a).toBe(b);
  });

  it("skips node internals and the SDK's own frames", () => {
    const s = `Error: boom
    at Client.capture (/app/node_modules/pagerless/dist/edge-abc.js:1:1)
    at work (/app/src/jobs/work.ts:3:3)
    at node:internal/timers:1:1`;
    expect(topFrames(s)).toEqual(["work@jobs/work.ts"]);
  });
});

describe("normalizers", () => {
  it.each([
    ["/orders/123/items?x=1", "/orders/:id/items"],
    ["/u/7f9c1e2a-1b2c-4d5e-8f90-123456789abc", "/u/:id"],
    ["/c/cus_9s8d7f6g5h", "/c/:id"],
    ["/users/maya@example.com", "/users/:id"],
    ["/blog/hello-world", "/blog/hello-world"],
    ["/v1/events", "/v1/events"],
    ["GET /orders/42", "GET /orders/:id"],
    ["https://shop.dev/a/1?q", "/a/:id"],
  ])("route %s → %s", (input, out) => {
    expect(normalizeRoute(input)).toBe(out);
  });

  it("normalizes files", () => {
    expect(normalizeFile("file:///Users/maya/shop/src/pay.ts")).toBe("src/pay.ts");
    expect(normalizeFile("/x/node_modules/.pnpm/stripe@17.0.0/node_modules/stripe/esm/net.js")).toBe(
      "stripe/esm/net.js",
    );
  });

  it("normalizes messages", () => {
    expect(normalizeMessage('Order 42 failed for "maya" at 0xdeadbeef')).toBe("Order <n> failed for <str> at <hex>");
  });
});
