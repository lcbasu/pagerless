import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { build, outputFile } from "./build.ts";
import type { Page } from "./model.ts";
import { LCD_MAX, lcdText } from "./render.ts";
import { CRAWLERS } from "./seo.ts";
import { SITE } from "./site.ts";

const DIST = resolve(import.meta.dirname, "..", process.env.SITE_OUT ?? "dist");
let pages: Page[] = [];
const read = (rel: string) => readFileSync(join(DIST, rel), "utf8");
const htmlOf = (p: Page) => read(p.noindex ? "404.html" : outputFile(p.path));
const indexed = () => pages.filter((p) => !p.noindex);

beforeAll(() => {
  pages = build().pages;
}, 120_000);

describe("every page", () => {
  it("has a 30–60 character title and a 70–160 character description", () => {
    const bad = pages.flatMap((p) => [
      ...(p.title.length < 30 || p.title.length > 60 ? [`${p.path} title ${p.title.length}: ${p.title}`] : []),
      ...(p.description.length < 70 || p.description.length > 160
        ? [`${p.path} description ${p.description.length}`]
        : []),
    ]);
    expect(bad).toEqual([]);
  });

  it("has unique titles, descriptions and paths", () => {
    for (const key of ["title", "description", "path"] as const) {
      const seen = new Set<string>();
      const dupes: string[] = [];
      for (const p of pages) {
        if (seen.has(p[key])) dupes.push(`${p.path}: ${p[key]}`);
        seen.add(p[key]);
      }
      expect(dupes, key).toEqual([]);
    }
  });

  it("is prerendered: one h1, title, description, canonical, lang, and content in <main> without JS", () => {
    for (const p of pages) {
      const h = htmlOf(p);
      expect(h.match(/<h1[\s>]/g)?.length, `${p.path} h1`).toBe(1);
      expect(h).toContain(
        `<title>${p.title.replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/"/g, "&quot;")}</title>`,
      );
      expect(h).toMatch(/<meta name="description" content="[^"]{70,}">/);
      expect(h).toContain('<html lang="en">');
      if (!p.noindex)
        expect(h, p.path).toContain(
          `<link rel="canonical" href="${p.path === "/" ? `${SITE.origin}/` : `${SITE.origin}${p.path}`}">`,
        );
      const main = h.slice(h.indexOf("<main"), h.indexOf("</main>"));
      const text = main.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      expect(text.split(" ").length, `${p.path} words`).toBeGreaterThan(p.noindex ? 20 : 80);
    }
  });

  it("has valid JSON-LD with a BreadcrumbList below the home page", () => {
    for (const p of pages) {
      const blocks = [...htmlOf(p).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
      expect(blocks.length, p.path).toBeGreaterThan(0);
      const graph = blocks.flatMap((b) => JSON.parse(b[1] ?? "")["@graph"] as { "@type": string }[]);
      if (p.path !== "/" && !p.noindex)
        expect(
          graph.some((g) => g["@type"] === "BreadcrumbList"),
          p.path,
        ).toBe(true);
    }
  });

  it("never claims reviews, ratings or testimonials we don't have", () => {
    for (const p of pages) {
      const h = htmlOf(p);
      const ld = [...h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
        .map((m) => m[1])
        .join("");
      expect(
        /"@type":"(Review|AggregateRating|Rating)"|aggregateRating|ratingValue|reviewCount/.test(ld),
        `${p.path} rating schema`,
      ).toBe(false);
      const main = h.slice(h.indexOf("<main"), h.indexOf("</main>"));
      expect(/<blockquote|class="[^"]*testimonial|★/.test(main), `${p.path} testimonial markup`).toBe(false);
      expect(
        /trusted by \d|\d[\d,]* (?:teams|companies|customers) (?:use|trust|love)/i.test(main),
        `${p.path} customer-count claim`,
      ).toBe(false);
    }
  });

  it("follows the 2-line pager rule: two lines of at most 22 LCD characters", () => {
    for (const p of pages) {
      if (!p.pager) continue;
      expect(p.pager.lines.length, p.path).toBe(2);
      for (const l of p.pager.lines) expect(lcdText(l).length, `${p.path}: ${l}`).toBeLessThanOrEqual(LCD_MAX);
    }
  });

  it("keeps headings in order (no level skipped)", () => {
    for (const p of pages) {
      const levels = [...htmlOf(p).matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
      for (let i = 1; i < levels.length; i++)
        expect(
          (levels[i] ?? 0) - (levels[i - 1] ?? 0),
          `${p.path} h${levels[i - 1]}→h${levels[i]}`,
        ).toBeLessThanOrEqual(1);
    }
  });

  it("has no broken internal links", () => {
    const routes = new Set(pages.map((p) => p.path));
    const files = (href: string) => existsSync(join(DIST, href.slice(1)));
    const broken: string[] = [];
    for (const p of pages)
      for (const m of htmlOf(p).matchAll(/href="(\/[^"#?]*)/g)) {
        const href = m[1] ?? "";
        if (!routes.has(href) && !files(href)) broken.push(`${p.path} → ${href}`);
      }
    expect(broken).toEqual([]);
  });

  it('never uses link text Lighthouse calls generic ("go", "here", "learn more"…)', () => {
    const generic = new Set([
      "click here",
      "click this",
      "go",
      "here",
      "information",
      "learn more",
      "more",
      "more info",
      "more information",
      "right here",
      "read more",
      "see more",
      "start",
      "this",
      "link",
      "continue",
    ]);
    for (const p of pages)
      for (const m of htmlOf(p).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)) {
        const text = (m[1] ?? "")
          .replace(/<[^>]+>/g, "")
          .trim()
          .toLowerCase();
        expect(generic.has(text), `${p.path}: "${text}"`).toBe(false);
      }
  });

  it("has a Markdown twin and an OG card", () => {
    for (const p of indexed()) {
      expect(existsSync(join(DIST, p.path === "/" ? "index.md" : `${p.path.slice(1)}.md`)), p.path).toBe(true);
      const og = htmlOf(p).match(/property="og:image" content="https:\/\/pagerless\.dev(\/og\/[^"]+)"/)?.[1];
      expect(og && existsSync(join(DIST, og.slice(1))), p.path).toBe(true);
    }
  });

  it("links every page's CTA to signup", () => {
    for (const p of indexed()) expect(htmlOf(p), p.path).toContain(`href="${SITE.signup}"`);
  });
});

describe("machine-readable files", () => {
  it("sitemap.xml lists every indexed route, and only those", () => {
    const xml = read("sitemap.xml");
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(new Set(locs)).toEqual(
      new Set(indexed().map((p) => (p.path === "/" ? `${SITE.origin}/` : `${SITE.origin}${p.path}`))),
    );
    expect(xml).not.toContain("/404");
  });

  it("llms.txt lists every indexed page; llms-full.txt has every h1", () => {
    const llms = read("llms.txt");
    const full = read("llms-full.txt");
    for (const p of indexed()) {
      expect(llms, p.path).toContain(`(${SITE.origin}${p.path === "/" ? "/index" : p.path}.md)`);
      expect(full, p.path).toContain(`# ${p.h1}\n`);
    }
  });

  it("robots.txt allows every crawler, AI crawlers by name, and points at the sitemap", () => {
    const r = read("robots.txt");
    expect(r).not.toMatch(/Disallow:\s*\/\S*/);
    for (const c of CRAWLERS) expect(r).toContain(`User-agent: ${c}\nAllow: /`);
    expect(r).toContain(`Sitemap: ${SITE.origin}/sitemap.xml`);
  });

  it("agent discovery points at the MCP endpoint", () => {
    expect(JSON.parse(read(".well-known/mcp.json")).mcp.url).toBe("https://app.pagerless.dev/mcp");
    expect(JSON.parse(read(".well-known/ai-plugin.json")).api.url).toBe("https://app.pagerless.dev/mcp");
  });

  it("no page is shadowed by a redirect (redirects run before static files)", () => {
    const sources = read("_redirects")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ")[0] ?? "");
    const shadowed = pages.filter((p) =>
      sources.some((s) => (s.endsWith("/*") ? p.path.startsWith(s.slice(0, -1)) : p.path === s)),
    );
    expect(shadowed.map((p) => p.path)).toEqual([]);
  });

  it("app paths on the bare domain still reach the app", () => {
    const r = read("_redirects");
    expect(r).toContain("/login https://app.pagerless.dev/login 301");
    expect(r).toContain("/p/* https://app.pagerless.dev/p/:splat 301");
    expect(r).toContain("/v1/* https://app.pagerless.dev/v1/:splat 308");
  });
});
