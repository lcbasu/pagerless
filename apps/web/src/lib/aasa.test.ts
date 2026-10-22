import { describe, expect, it } from "vitest";
import { AASA_PATH, aasaPlugin, appleAppSiteAssociation, DEFAULT_IOS_APP_ID } from "./aasa";

describe("apple-app-site-association (bug #16)", () => {
  it("links sign-in, problem and alert paths to the app, and shares passkeys with it", () => {
    expect(appleAppSiteAssociation(DEFAULT_IOS_APP_ID)).toEqual({
      applinks: {
        details: [
          {
            appIDs: ["TEAMID.dev.pagerless.app"],
            components: [{ "/": "/auth/verify" }, { "/": "/problems/*" }, { "/": "/p/*" }],
          },
        ],
      },
      webcredentials: { apps: ["TEAMID.dev.pagerless.app"] },
    });
  });

  it("refuses an app id that isn't TEAMID.bundle.id", () => {
    expect(() => appleAppSiteAssociation("dev.pagerless.app")).toThrow(/TEAMID/);
    expect(() => appleAppSiteAssociation("")).toThrow();
  });

  it("is written into the build at /.well-known/ as JSON", () => {
    const emitted: Array<{ fileName?: string; source?: unknown }> = [];
    const plugin = aasaPlugin("ABCDE12345.dev.pagerless.app");
    const generate = plugin.generateBundle as unknown as (this: { emitFile: (f: object) => void }) => void;
    generate.call({ emitFile: (f) => emitted.push(f) });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.fileName).toBe(AASA_PATH.slice(1));
    expect(JSON.parse(String(emitted[0]?.source)).webcredentials.apps).toEqual(["ABCDE12345.dev.pagerless.app"]);
  });
});
