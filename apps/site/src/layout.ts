import { esc, type Html, html, raw } from "./html.ts";
import type { Page } from "./model.ts";
import { blocksHtml, cmd, pager, plain, slug } from "./render.ts";
import { abs, SITE } from "./site.ts";

export const NAV: { href: string; label: string; opt?: boolean; opt2?: boolean }[] = [
  { href: "/how-it-works", label: "How it works", opt: true },
  { href: "/integrations", label: "Integrations", opt: true },
  { href: "/compare", label: "Compare", opt: true },
  { href: "/pricing", label: "Pricing", opt2: true },
  { href: "/docs", label: "Docs", opt: true },
];

export const FOOTER: { title: string; links: [string, string][] }[] = [
  {
    title: "Product",
    links: [
      ["/how-it-works", "How it works"],
      ["/pricing", "Pricing"],
      ["/security", "Security"],
      ["/mcp-server", "MCP for AI agents"],
      ["/changelog", "Changelog"],
      ["/status", "Status"],
      ["/about", "About"],
    ],
  },
  {
    title: "Set up",
    links: [
      ["/docs", "Docs"],
      ["/docs/quickstart", "Quickstart"],
      ["/integrations", "All integrations"],
      ["/integrations/nextjs", "Next.js"],
      ["/integrations/cloudflare-workers", "Cloudflare Workers"],
      ["/integrations/go", "Go SDK"],
      ["/integrations/aws-cloudwatch", "AWS CloudWatch"],
    ],
  },
  {
    title: "Compare",
    links: [
      ["/compare", "All comparisons"],
      ["/vs/pagerduty", "Pagerless vs PagerDuty"],
      ["/vs/opsgenie", "Pagerless vs Opsgenie"],
      ["/alternatives", "Alternatives"],
      ["/alternatives/pagerduty", "PagerDuty alternatives"],
      ["/alternatives/opsgenie", "Opsgenie alternatives"],
    ],
  },
  {
    title: "For",
    links: [
      ["/solutions", "All use cases"],
      ["/solutions/vibe-coded-apps", "Apps built with AI"],
      ["/solutions/solo-founders", "Solo founders"],
      ["/solutions/small-teams", "Small teams"],
      ["/solutions/payments-down-alerts", "Payments down"],
      ["/solutions/cron-job-monitoring", "Cron jobs"],
    ],
  },
  {
    title: "Learn",
    links: [
      ["/answers", "Answers"],
      ["/guides", "Guides"],
      ["/glossary", "Glossary"],
      ["/tools", "Free tools"],
      ["/llms.txt", "llms.txt"],
    ],
  },
];

const LOGO = raw(
  '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="2" y="4" width="28" height="24" rx="7" fill="#1E2022"/><rect x="6" y="9" width="20" height="10" rx="2" fill="#B5C994"/><rect x="6.5" y="22" width="5" height="2.5" rx="1.25" fill="#3B4045"/><rect x="13.5" y="22" width="5" height="2.5" rx="1.25" fill="#FF5A1F"/><rect x="20.5" y="22" width="5" height="2.5" rx="1.25" fill="#3B4045"/></svg>',
);

export type Crumb = { name: string; path: string };

export type Assets = {
  css: string;
  /** Hashed font URLs to preload. */
  fonts: string[];
  /** Hashed URL of the shared script (copy buttons), or null. */
  siteJs: string;
  islands: Record<string, string>;
  /** Added in local dev only: reload on rebuild. */
  devScript?: string;
};

function header(path: string): Html {
  const here = (href: string) => path === href || path.startsWith(`${href}/`);
  return html`<header class="top"><div class="wrap">
<a class="logo" href="/">${LOGO}<span class="wordmark">pagerless</span><span class="sr"> home</span></a>
<nav class="nav" aria-label="Main">${NAV.map(
    (n) =>
      html`<a href="${n.href}"${n.opt ? raw(' class="opt"') : n.opt2 ? raw(' class="opt2"') : ""}${here(n.href) ? raw(' aria-current="page"') : ""}>${n.label}</a>`,
  )}<a href="${SITE.login}">Log in</a><a class="btn hot sm" href="${SITE.signup}">Start free</a></nav>
</div></header>`;
}

export function cta(): Html {
  return html`<section class="cta" aria-labelledby="cta-h"><div class="wrap">
<div><p class="label">Free for you and one backup · 3 apps · no card</p><h2 id="cta-h">Sleep through the small stuff.</h2><p>Run one command in your repo. Pagerless shows every change before it makes it.</p></div>
<div>${cmd(SITE.connect)}<div class="row"><a class="btn hot" href="${SITE.signup}">Start free</a><a class="btn" href="/how-it-works">How it works</a></div></div>
</div></section>`;
}

function footer(): Html {
  return html`<footer class="foot"><div class="wrap">
<div class="fcols">${FOOTER.map(
    (c) =>
      html`<div><p>${c.title}</p><ul>${c.links.map(([h, l]) => html`<li><a href="${h}">${l}</a></li>`)}</ul></div>`,
  )}</div>
<div class="fbase"><span class="wordmark">pagerless</span><span>On-call alerts for apps built with AI.</span><span><a href="${SITE.app}">app.pagerless.dev</a> · <a href="/llms-full.txt">llms-full.txt</a> · <a href="/sitemap.xml">Sitemap</a></span></div>
</div></footer>`;
}

function breadcrumbsHtml(crumbs: Crumb[]): Html {
  if (crumbs.length < 2) return raw("");
  return html`<nav aria-label="Breadcrumb"><ol class="crumbs">${crumbs.map((c, i) =>
    i === crumbs.length - 1
      ? html`<li><span aria-current="page">${c.name}</span></li>`
      : html`<li><a href="${c.path}">${c.name}</a></li>`,
  )}</ol></nav>`;
}

function hero(page: Page, crumbs: Crumb[]): Html {
  if (page.heroHtml) return page.heroHtml;
  const p = page.pager;
  return html`<section class="hero${p ? "" : " np"}"><div class="wrap"><div>${breadcrumbsHtml(crumbs)}${
    page.eyebrow ? html`<p class="eyebrow">${page.eyebrow}</p>` : ""
  }<h1>${page.h1}</h1><p class="lede">${page.lede}</p></div>${p ? html`<div class="stage">${pager(p.lines, p.tone ?? "green")}</div>` : ""}</div></section>`;
}

function related(page: Page, titleOf: (path: string) => { title: string; text: string } | undefined): Html {
  const items = (page.related ?? []).map((p) => ({ p, t: titleOf(p) })).filter((x) => x.t);
  if (items.length === 0) return raw("");
  return html`<section class="related" aria-labelledby="rel-h"><h2 id="rel-h">Related</h2><ul class="cards">${items.map(
    ({ p, t }) => html`<li><a href="${p}"><h3>${t?.title ?? ""}</h3><span>${t?.text ?? ""}</span></a></li>`,
  )}</ul></section>`;
}

/** "On this page": the page's sections, for the right rail on wide screens. */
function toc(page: Page, hasRelated: boolean): Html {
  const items: [string, string][] = [];
  for (const b of page.blocks) {
    if (b.t === "h2") items.push([b.id ?? slug(b.text), plain(b.text)]);
    if (b.t === "faq") items.push(["faq", "Questions"]);
  }
  if (hasRelated) items.push(["rel-h", "Related"]);
  if (items.length < 3) return raw("");
  return html`<aside class="toc"><nav aria-label="On this page"><p class="label">On this page</p><ol>${items.map(([id, t]) => html`<li><a href="#${id}">${t}</a></li>`)}</ol></nav></aside>`;
}

/** The full HTML document for one page. */
export function documentHtml(
  page: Page,
  ctx: {
    crumbs: Crumb[];
    jsonLd: object[];
    assets: Assets;
    og: string;
    titleOf: (p: string) => { title: string; text: string } | undefined;
  },
): string {
  const url = abs(page.path);
  const { assets } = ctx;
  const island = page.island ? assets.islands[page.island] : undefined;
  const wide = page.path === "/" || page.kind === "CollectionPage" || page.noindex === true;
  const ld = ctx.jsonLd
    .map((o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`)
    .join("\n");
  const fmt = new Date(`${page.updated}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const body = html`${header(page.path)}
<main id="main">${hero(page, ctx.crumbs)}
<div class="content"><div class="wrap${wide ? " wide" : " cols"}"><div class="prose">${blocksHtml(page.blocks)}${related(page, ctx.titleOf)}${
    page.path === "/" || page.noindex
      ? ""
      : html`<p class="meta">Updated <time datetime="${page.updated}">${fmt}</time>.</p>`
  }</div>${wide ? "" : toc(page, (page.related ?? []).length > 0)}</div></div>
${page.noindex ? "" : cta()}</main>
${footer()}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
${page.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url}">`}
${page.noindex ? "" : `<link rel="alternate" type="text/markdown" href="${page.path === "/" ? "/index.md" : `${page.path}.md`}">`}
<meta name="theme-color" content="${SITE.themeColor}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${assets.fonts.map((f) => `<link rel="preload" href="${f}" as="font" type="font/woff2" crossorigin>`).join("\n")}
<meta property="og:type" content="${page.path === "/" ? "website" : "article"}">
<meta property="og:site_name" content="Pagerless">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE.origin}${ctx.og}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(page.h1)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(page.title)}">
<meta name="twitter:description" content="${esc(page.description)}">
<meta name="twitter:image" content="${SITE.origin}${ctx.og}">
<style>${assets.css}</style>
${ld}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${body.value}
<script src="${assets.siteJs}" defer></script>${island ? `\n<script type="module" src="${island}"></script>` : ""}${assets.devScript ? `\n<script>${assets.devScript}</script>` : ""}
</body>
</html>
`;
}
