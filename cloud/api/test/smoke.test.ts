import { describe, expect, it } from "vitest";
import { harness } from "./harness.js";

describe("smoke", () => {
  it("health", async () => {
    const h = harness();
    const r = await h.req("GET", "/health");
    expect(r.status).toBe(200);
    expect(r.headers.get("x-request-id")).toMatch(/^req_/);
  });
});
