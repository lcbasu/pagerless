import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { changedUrls, parseSitemap, INDEXNOW_KEY as SCRIPT_KEY, submission } from "../scripts/indexnow.mjs";
import { INDEXNOW_KEY } from "./indexnow.ts";

describe("IndexNow", () => {
  it("the deploy script and the build use the same public key", () => {
    expect(SCRIPT_KEY).toBe(INDEXNOW_KEY);
    expect(INDEXNOW_KEY).toMatch(/^[a-f0-9]{32}$/);
  });

  it("submits only new pages and pages whose lastmod moved", () => {
    const prev = parseSitemap(
      "<url><loc>https://pagerless.dev/a</loc><lastmod>2026-10-01</lastmod></url><url><loc>https://pagerless.dev/b</loc><lastmod>2026-10-01</lastmod></url>",
    );
    const next = parseSitemap(
      "<url><loc>https://pagerless.dev/a</loc><lastmod>2026-10-01</lastmod></url><url><loc>https://pagerless.dev/b</loc><lastmod>2026-10-22</lastmod></url><url><loc>https://pagerless.dev/c</loc><lastmod>2026-10-22</lastmod></url>",
    );
    expect(changedUrls(prev, next)).toEqual(["https://pagerless.dev/b", "https://pagerless.dev/c"]);
    expect(submission(["https://pagerless.dev/c"])).toEqual({
      host: "pagerless.dev",
      key: INDEXNOW_KEY,
      keyLocation: `https://pagerless.dev/${INDEXNOW_KEY}.txt`,
      urlList: ["https://pagerless.dev/c"],
    });
  });
});
