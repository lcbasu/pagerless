#!/usr/bin/env node
// IndexNow: tell Bing (whose index feeds ChatGPT search and Copilot), Yandex, Seznam, Naver and the
// other participants which pages a deploy changed, so they recrawl in hours, not weeks.
//
//   node apps/site/scripts/indexnow.mjs snapshot   before the deploy: save the LIVE sitemap
//   node apps/site/scripts/indexnow.mjs submit     after it: submit pages that are new or whose
//                                                  <lastmod> moved since the snapshot
//   --dry-run prints the request; --all submits every URL.
//
// The key is public by design: engines verify it at https://pagerless.dev/<key>.txt (the build writes
// that file). A failed submission prints and exits 0: it must never fail a deploy that worked.
// Protocol: https://www.indexnow.org/documentation
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Same value as src/indexnow.ts (indexnow.test.ts checks). */
export const INDEXNOW_KEY = "6f1d2c9a8b7e4f30a5c1d9e2b4f7a803";
const ENDPOINT = "https://api.indexnow.org/indexnow";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_SITEMAP = join(ROOT, "dist/sitemap.xml");
const SNAPSHOT = join(ROOT, "node_modules/.tmp/indexnow-live-sitemap.xml");

/** Every <url> in a sitemap, as loc → lastmod ("" when absent). */
export function parseSitemap(xml) {
  const out = new Map();
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = m[1].match(/<loc>([^<]+)<\/loc>/)?.[1];
    if (loc) out.set(loc.trim(), m[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim() ?? "");
  }
  return out;
}

/** URLs new in `next`, or whose lastmod differs from `prev`. */
export function changedUrls(prev, next) {
  return [...next].filter(([loc, lastmod]) => !prev.has(loc) || prev.get(loc) !== lastmod).map(([loc]) => loc);
}

/** The IndexNow request body for `urls`, all on one host. */
export function submission(urls) {
  const host = new URL(urls[0]).host;
  return {
    host,
    key: INDEXNOW_KEY,
    keyLocation: `https://${host}/${INDEXNOW_KEY}.txt`,
    urlList: urls.slice(0, 10_000),
  };
}

async function main(argv) {
  const [cmd = "", ...flags] = argv;
  const built = parseSitemap(readFileSync(DIST_SITEMAP, "utf8"));
  const first = [...built.keys()][0];
  if (!first) throw new Error("dist/sitemap.xml lists no URLs; build first");
  const live = `${new URL(first).origin}/sitemap.xml`;
  if (cmd === "snapshot") {
    const res = await fetch(live).catch(() => null);
    mkdirSync(dirname(SNAPSHOT), { recursive: true });
    if (res?.ok) {
      writeFileSync(SNAPSHOT, await res.text());
      console.log(`  indexnow: saved the live sitemap for the post-deploy diff`);
    } else {
      rmSync(SNAPSHOT, { force: true });
      console.log(`  indexnow: no live sitemap at ${live}; submit will send every URL`);
    }
    return;
  }
  if (cmd !== "submit") throw new Error("usage: indexnow.mjs snapshot|submit [--dry-run] [--all]");
  const prev =
    !flags.includes("--all") && existsSync(SNAPSHOT) ? parseSitemap(readFileSync(SNAPSHOT, "utf8")) : new Map();
  const urls = changedUrls(prev, built);
  if (urls.length === 0) return console.log("  indexnow: nothing changed");
  const body = submission(urls);
  if (flags.includes("--dry-run")) return console.log(JSON.stringify(body, null, 2));
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body),
  }).catch((e) => ({ ok: false, status: String(e) }));
  console.log(
    res.ok
      ? `  indexnow: submitted ${urls.length} URL(s)`
      : `  indexnow: submission failed (${res.status}); the deploy is fine`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.log(`  indexnow: ${e.message}; the deploy is fine`);
  });
}
