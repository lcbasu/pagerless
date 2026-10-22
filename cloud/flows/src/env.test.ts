import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type FlowsEnv, withRetryDelay } from "./env.js";

/** Records the config each step.do gets. */
function fakeStep() {
  const configs: Array<WorkflowStepConfig | null> = [];
  const step = {
    do: async (_name: string, a: unknown, b?: unknown) => {
      configs.push(typeof a === "function" ? null : (a as WorkflowStepConfig));
      return (typeof a === "function" ? a : b) as unknown;
    },
    sleep: async () => {},
    sleepUntil: async () => {},
    waitForEvent: async () => ({}),
  } as unknown as WorkflowStep;
  return { step, configs };
}

const env = (v?: string) => ({ FLOWS_RETRY_DELAY_MS: v }) as unknown as FlowsEnv;
const SEND: WorkflowStepConfig = {
  retries: { limit: 1, delay: "3 seconds", backoff: "constant" },
  timeout: "45 seconds",
};

// Flaky flows tests (22 Oct): retry backoff waited in real time (disableSleeps doesn't cover it).
describe("withRetryDelay", () => {
  it("unset (production): the step is used as is", () => {
    const { step } = fakeStep();
    expect(withRetryDelay(env(), step)).toBe(step);
    expect(withRetryDelay(env("nope"), step)).toBe(step);
  });

  it("set (tests): every retry delay becomes that many ms, limits and timeouts kept", async () => {
    const { step, configs } = fakeStep();
    const fast = withRetryDelay(env("1"), step);
    await fast.do("send", SEND, async () => 1);
    await fast.do("plain", async () => 2);
    expect(configs).toEqual([{ retries: { limit: 1, delay: 1, backoff: "constant" }, timeout: "45 seconds" }, null]);
  });
});
