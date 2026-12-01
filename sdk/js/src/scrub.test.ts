import { describe, expect, it } from "vitest";
import { luhnValid, scrubString, scrubTags } from "./scrub.js";

// Fake credentials, assembled at runtime so secret scanners don't flag the test file.
const stripeKey = ["sk", "live", "51HxYzAbCdEfGhIjKlMn0123"].join("_");
const restricted = ["rk", "test", "51HxYzAbCdEfGhIjKlMn0123"].join("_");
const openai = `sk-proj-${"Ab3dEf6hIj9lMn2pQr5tUv8x"}`;
const anthropic = `sk-ant-api03-${"Ab3dEf6hIj9lMn2pQr5tUv8xYz"}`;
const github = `ghp_${"A".repeat(36)}`;
const aws = `AKIA${"IOSFODNN7EXAMPLE"}`;
const slack = `xoxb-${"1234567890-abcdefghij"}`;
const pagerless = ["pl", "live", "8f2ca91b77d0"].join("_");
const jwt = `eyJhbGciOiJIUzI1NiJ9.${"eyJzdWIiOiIxMjM0NTY3ODkwIn0"}.${"dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"}`;

const cases: [string, string, string][] = [
  ["stripe secret key", `Stripe auth failed with ${stripeKey}`, "Stripe auth failed with [key]"],
  ["stripe restricted key", `key ${restricted} rejected`, "key [key] rejected"],
  ["openai key", `OpenAI: invalid ${openai}`, "OpenAI: invalid [key]"],
  ["anthropic key", `x ${anthropic} y`, "x [key] y"],
  ["github token", `push with ${github}`, "push with [key]"],
  ["aws access key", `creds ${aws} denied`, "creds [key] denied"],
  ["slack token", `slack ${slack}`, "slack [key]"],
  ["pagerless key", `ingest ${pagerless}`, "ingest [key]"],
  ["jwt", `token expired: ${jwt}`, "token expired: [jwt]"],
  ["bearer header", "Authorization: Bearer abc.def-ghi_jkl123", "Authorization: [redacted] [redacted]"],
  ["bearer inline", "sent Bearer abcdefghijklmnop to api", "sent Bearer [redacted] to api"],
  [
    "password in db url",
    "connect postgres://admin:hunter2@db.internal:5432/shop failed",
    "connect postgres://[redacted]@db.internal:5432/shop failed",
  ],
  [
    "token in git url",
    "fetch https://x-access-token:abc123@github.com/o/r.git",
    "fetch https://[redacted]@github.com/o/r.git",
  ],
  [
    "password query param",
    "GET /login?user=maya&password=hunter2&next=/",
    "GET /login?user=maya&password=[redacted]&next=/",
  ],
  ["api_key query param", "https://api.x.dev/v1?api_key=abc123def&q=1", "https://api.x.dev/v1?api_key=[redacted]&q=1"],
  ["json secret", '{"client_secret": "s3cr3t value", "ok": true}', '{"client_secret": "[redacted]", "ok": true}'],
  ["assignment", "DB_PASSWORD=hunter2 not accepted", "DB_PASSWORD=[redacted] not accepted"],
  ["email", "no account for maya.lee+shop@example.co.uk", "no account for [email]"],
  ["visa with spaces", "card 4242 4242 4242 4242 declined", "card [card] declined"],
  ["mastercard dashes", "card 5555-5555-5555-4444 declined", "card [card] declined"],
  ["amex", "card 378282246310005 declined", "card [card] declined"],
  ["us phone", "call (415) 555-0132 now", "call [phone] now"],
  ["intl phone", "sms to +44 20 7946 0958 failed", "sms to [phone] failed"],
  ["e164 phone", "sms to +14155550132 failed", "sms to [phone] failed"],
];

const keep: [string, string][] = [
  ["epoch ms (passes Luhn sometimes, but no card prefix)", "at 1792670400000 ms"],
  ["luhn-invalid card-like number", "order 4242 4242 4242 4241"],
  ["stack frame positions", "at chargeCard (/var/task/route.js:41:17)"],
  ["version strings", "next@15.1.0 node v22.22.3"],
  ["dates and times", "2026-10-22 03:08:11"],
  ["plain ids", "order 1234567 not found"],
  ["author is not auth", "author=maya"],
  ["ports and ips", "connect ECONNREFUSED 127.0.0.1:5432"],
  ["uuid", "id 7f9c1e2a-1b2c-4d5e-8f90-123456789abc"],
];

describe("scrubString", () => {
  it.each(cases)("redacts %s", (_name, input, expected) => {
    expect(scrubString(input)).toBe(expected);
  });

  it.each(keep)("keeps %s", (_name, input) => {
    expect(scrubString(input)).toBe(input);
  });

  it("allowlist keeps exact values and patterns", () => {
    const msg = "contact support@pagerless.dev or maya@example.com";
    expect(scrubString(msg, { allow: ["support@pagerless.dev"] })).toBe("contact support@pagerless.dev or [email]");
    expect(scrubString(msg, { allow: [/@pagerless\.dev$/] })).toBe("contact support@pagerless.dev or [email]");
  });

  it("applies extra patterns", () => {
    expect(scrubString("tenant ACME-991 failed", { patterns: [/ACME-\d+/] })).toBe("tenant [redacted] failed");
  });

  it("scrubs secrets inside stacks", () => {
    const stack = `Error: auth failed for maya@example.com\n    at login (/app/src/auth.ts:3:1)`;
    expect(scrubString(stack)).toBe("Error: auth failed for [email]\n    at login (/app/src/auth.ts:3:1)");
  });
});

describe("scrubTags", () => {
  it("drops values of sensitive keys and scrubs the rest", () => {
    expect(scrubTags({ api_key: "abc", Authorization: "x", plan: "pro", user: "maya@example.com" })).toEqual({
      api_key: "[redacted]",
      Authorization: "[redacted]",
      plan: "pro",
      user: "[email]",
    });
  });
});

describe("luhnValid", () => {
  it("checks the Luhn sum", () => {
    expect(luhnValid("4242424242424242")).toBe(true);
    expect(luhnValid("4242424242424241")).toBe(false);
  });
});

describe("scrubbing stays fast on hostile input", () => {
  // Scrubbing runs synchronously in the customer's app. Patterns that rescanned a run of letters from
  // every position took seconds on one long word (40k chars: 9 s) and froze the app's event loop.
  it("scrubs 100k-character runs in linear time", () => {
    const shapes = [
      "s".repeat(100_000),
      "s.".repeat(50_000),
      "a-".repeat(50_000),
      "1".repeat(100_000),
      "x_".repeat(50_000),
      "a+".repeat(50_000),
    ];
    const started = performance.now();
    for (const s of shapes) expect(scrubString(s)).toBe(s);
    // Linear: well under a second for 600k characters. Before the fix this took minutes.
    expect(performance.now() - started).toBeLessThan(2000);
  }, 120_000);

  it("still redacts secrets that sit after a long run", () => {
    const run = "s".repeat(20_000);
    expect(scrubString(`${run} maya@example.com`)).toBe(`${run} [email]`);
    expect(scrubString(`${run}.password=hunter2`)).toBe(`${run}.password=[redacted]`);
    expect(scrubString(`${run} postgres://app:pw@db.internal/x`)).toBe(`${run} postgres://[redacted]@db.internal/x`);
  });
});
