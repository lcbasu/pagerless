import { describe, expect, it } from "vitest";
import { CliAuthorizeBody, CliReport, CliTokenPoll, CliUserCode, connectedLine, formatUserCode } from "./cli.js";

describe("cli contract", () => {
  it("normalizes a typed code and rejects look-alikes", () => {
    expect(CliUserCode.parse(" bcdf-ghjk ")).toBe("BCDFGHJK");
    expect(formatUserCode("BCDFGHJK")).toBe("BCDF-GHJK");
    expect(CliUserCode.safeParse("BCDF-GHJ0").success).toBe(false);
    expect(CliUserCode.safeParse("ABCD-EFGH").success).toBe(false);
  });

  it("keeps labels plain: no control characters or markup", () => {
    const base = { client: { name: "pagerless-cli", version: "0.2.0" } };
    expect(CliAuthorizeBody.parse(base)).toEqual({ ...base, host: null, repo: null });
    expect(CliAuthorizeBody.safeParse({ ...base, repo: "proof\u001b[31m" }).success).toBe(false);
    expect(CliAuthorizeBody.safeParse({ ...base, host: "<b>x</b>" }).success).toBe(false);
  });

  it("only an approved poll carries a token", () => {
    expect(
      CliTokenPoll.safeParse({ status: "approved", token: "pls_x", expiresAt: 1, account: { id: "a", name: "A" } })
        .success,
    ).toBe(false);
    expect(CliTokenPoll.parse({ status: "pending" })).toEqual({ status: "pending" });
  });

  it("says what was connected in plain words", () => {
    expect(connectedLine({ services: 4, alarms: 117, jobs: 1 })).toBe("Connected 4 services · 117 alarms · 1 job");
    expect(CliReport.safeParse({ projectId: "prj_1", units: [], services: 0, alarms: 0, jobs: 0 }).success).toBe(true);
  });
});
