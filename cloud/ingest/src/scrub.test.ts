import { describe, expect, it } from "vitest";
import { scrub } from "./scrub.js";

describe("ingest scrub", () => {
  it.each([
    "proofsource-api-vendor-balance-low-openai",
    "proofsource-api-listicle-sweep-paying-org-unfunded",
    "proofsource-api-deploy-health",
    "proofsource_api_worker_queue_depth_too_high_for_ten_minutes",
  ])("keeps the name %s", (name) => {
    expect(scrub(`alarm ${name} fired`)).toBe(`alarm ${name} fired`);
  });

  it.each([
    "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9dE1f",
    "aB3dE5fG7hI9jK1lM3nO5p-Q7rS9tU1vW3xY5zA7bC9",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    "AKIAIOSFODNN7EXAMPLE",
  ])("removes the secret %s", (secret) => {
    expect(scrub(`failed with ${secret} today`)).not.toContain(secret);
  });
});
