import { describe, expect, it } from "vitest";
import { CreateIngestKeyBody, clientKeyEvent, hashIngestKey, IngestKeyRecord, keyKind } from "./keys.js";
import type { IngestEvent } from "./wire.js";

describe("hashIngestKey", () => {
  it("is lowercase hex sha256 (known vector)", async () => {
    expect(await hashIngestKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("IngestKeyRecord", () => {
  it("accepts records without keyId and rejects a missing revoked flag", () => {
    expect(IngestKeyRecord.parse({ accountId: "acc_1", projectId: "prj_1", revoked: false }).keyId).toBeUndefined();
    expect(IngestKeyRecord.safeParse({ accountId: "acc_1", projectId: "prj_1" }).success).toBe(false);
  });
});

describe("client keys", () => {
  const base: IngestEvent = {
    v: 1,
    id: "evt_00000001",
    type: "error",
    ts: 1,
    service: "app",
    env: "production",
    count: 1,
  };

  it("records without a kind are server keys", () => {
    expect(keyKind(IngestKeyRecord.parse({ accountId: "a", projectId: "p", revoked: false }))).toBe("server");
    expect(keyKind(IngestKeyRecord.parse({ accountId: "a", projectId: "p", revoked: false, kind: "client" }))).toBe(
      "client",
    );
    expect(IngestKeyRecord.safeParse({ accountId: "a", projectId: "p", revoked: false, kind: "admin" }).success).toBe(
      false,
    );
  });

  it("accepts errors, custom events and metrics", () => {
    for (const type of ["error", "custom", "metric"] as const) {
      expect(clientKeyEvent({ ...base, type }).ok).toBe(true);
    }
  });

  it("refuses events that steer alerting", () => {
    for (const type of ["heartbeat", "deploy", "resolve", "checkin"] as const) {
      const r = clientKeyEvent({ ...base, type });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain(type);
    }
  });

  it("never lets a client key wake someone by itself", () => {
    const r = clientKeyEvent({ ...base, type: "custom", severity: "wake", title: "x" });
    expect(r.ok && r.event.severity).toBe("tell");
    const kept = clientKeyEvent({ ...base, type: "custom", severity: "log", title: "x" });
    expect(kept.ok && kept.event.severity).toBe("log");
  });

  it("key creation defaults to a server key", () => {
    expect(CreateIngestKeyBody.parse({}).kind).toBe("server");
    expect(CreateIngestKeyBody.parse({ kind: "client" }).kind).toBe("client");
  });
});
