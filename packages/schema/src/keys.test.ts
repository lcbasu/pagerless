import { describe, expect, it } from "vitest";
import { hashIngestKey, IngestKeyRecord } from "./keys.js";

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
