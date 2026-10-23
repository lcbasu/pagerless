import { describe, expect, it } from "vitest";
import { scrub } from "./scrub.js";

describe("scrub keeps names", () => {
  // Regression: these CloudWatch alarm names were stored as "[blob]" in problem titles.
  it.each([
    "proofsource-api-vendor-balance-low-openai",
    "proofsource-api-listicle-sweep-paying-org-unfunded",
    "proofsource-api-deploy-health",
    "proofsource_api_worker_queue_depth_too_high_for_ten_minutes",
    "TargetTracking-service/proofsource/proofsource-api-AlarmHigh-7f0b1c2e-3d4e-5f60-7182-93a4b5c6d7e8",
    "ECSServiceAverageCPUUtilization-proofsource-api-api-high",
  ])("keeps %s", (name) => {
    expect(scrub(`AWS alarm: ${name}`)).toBe(`AWS alarm: ${name}`);
  });
});

describe("scrub still removes secrets", () => {
  it.each([
    ["base64 token", "aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9dE1f"],
    ["base64url token with separators", "aB3dE5fG7hI9jK1lM3nO5p-Q7rS9tU1vW3xY5zA7bC9"],
    ["padded base64", "c2VjcmV0LXZhbHVlLXRoYXQtaXMtbG9uZy1lbm91Z2gtdG8tbWF0dGVy=="],
    ["hex key", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"],
    ["JWT", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["AWS key id", "AKIAIOSFODNN7EXAMPLE"],
    ["OpenAI-style key", "sk-proj-Abc123Def456Ghi789Jkl012"],
  ])("removes a %s", (_what, secret) => {
    expect(scrub(`failed with ${secret} today`)).not.toContain(secret);
  });
});
