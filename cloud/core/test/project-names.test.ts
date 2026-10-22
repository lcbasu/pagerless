import { describe, expect, it } from "vitest";
import { plainName } from "../src/account.js";
import { inDO, uid } from "./fixtures.js";

// Alerts name the app ("Payments failing · Maya's Shop"); the name comes from api, stored here.
describe("project names for alert copy", () => {
  it("unknown project: null, so alerts leave the name out", async () => {
    expect(await inDO(uid("acc"), (o) => o.projectName("prj_none"))).toBeNull();
  });

  it("stores, renames and clears a name", async () => {
    const out = await inDO(uid("acc"), async (o) => {
      await o.setProjectName("prj_shop", "Maya's Shop");
      const first = await o.projectName("prj_shop");
      await o.setProjectName("prj_shop", "Maya's Store");
      const renamed = await o.projectName("prj_shop");
      await o.setProjectName("prj_shop", "  ");
      return { first, renamed, cleared: await o.projectName("prj_shop") };
    });
    expect(out).toEqual({ first: "Maya's Shop", renamed: "Maya's Store", cleared: null });
  });

  it("a name is one plain line of at most 100 characters", () => {
    expect(plainName("Maya's\nShop\t\u0007 ")).toBe("Maya's Shop");
    expect(Array.from(plainName("é".repeat(150)))).toHaveLength(100);
  });
});
