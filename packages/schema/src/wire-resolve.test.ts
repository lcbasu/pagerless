import { describe, expect, it } from "vitest";
import { Ingest } from "./contracts.js";
import { IngestEvent } from "./wire.js";

describe("resolve events", () => {
  it("accepts a resolve event with a fingerprint", () => {
    const e = IngestEvent.parse({
      v: 1,
      id: "sns_00000001",
      type: "resolve",
      ts: 1,
      service: "api",
      fingerprint: "cw:abc",
    });
    expect(e.type).toBe("resolve");
  });

  it("still accepts every older event type", () => {
    for (const type of ["error", "metric", "heartbeat", "deploy", "custom"]) {
      expect(IngestEvent.safeParse({ v: 1, id: "evt_00000001", type, ts: 1, service: "api" }).success).toBe(true);
    }
  });

  it("names the SNS path", () => {
    expect(Ingest.awsSnsPath).toBe("/v1/aws/sns");
  });
});
