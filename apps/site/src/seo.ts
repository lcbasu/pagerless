import type { Crumb } from "./layout.ts";
import type { Family, Page } from "./model.ts";
import { blocksMd, plain } from "./render.ts";
import { abs, SITE } from "./site.ts";

export const FAMILY: Record<Family, { name: string; hub: string }> = {
  core: { name: "Pagerless", hub: "/" },
  docs: { name: "Docs", hub: "/docs" },
  integrations: { name: "Integrations", hub: "/integrations" },
  vs: { name: "Compare", hub: "/compare" },
  alternatives: { name: "Alternatives", hub: "/alternatives" },
  solutions: { name: "Use cases", hub: "/solutions" },
  answers: { name: "Answers", hub: "/answers" },
  glossary: { name: "Glossary", hub: "/glossary" },
  guides: { name: "Guides", hub: "/guides" },
  tools: { name: "Free tools", hub: "/tools" },
};

export function crumbsFor(page: Page): Crumb[] {
  const home = { name: "Home", path: "/" };
  if (page.path === "/") return [home];
  const fam = FAMILY[page.family];
  if (page.family === "core" || fam.hub === page.path) return [home, { name: page.h1, path: page.path }];
  return [home, { name: fam.name, path: fam.hub }, { name: page.h1, path: page.path }];
}

const ORG_ID = `${SITE.origin}/#org`;
const APP_ID = `${SITE.origin}/#app`;

export function organization(): object {
  return {
    "@type": "Organization",
    "@id": ORG_ID,
    name: "Pagerless",
    url: `${SITE.origin}/`,
    logo: `${SITE.origin}/apple-touch-icon.png`,
    description: SITE.tagline,
    sameAs: ["https://www.npmjs.com/package/pagerless", "https://pkg.go.dev/github.com/lcbasu/pagerless-go"],
  };
}

/** The product. Offers name only what exists: Free at $0. No ratings, no reviews: we have none to show. */
export function softwareApplication(): object {
  return {
    "@type": "SoftwareApplication",
    "@id": APP_ID,
    name: "Pagerless",
    applicationCategory: "DeveloperApplication",
    applicationSubCategory: "On-call alerting and incident response",
    operatingSystem: "Web, iOS",
    url: `${SITE.origin}/`,
    description: SITE.tagline,
    publisher: { "@id": ORG_ID },
    offers: [
      {
        "@type": "Offer",
        name: "Free",
        price: "0",
        priceCurrency: "USD",
        description: "You and one backup person, up to 3 apps. No card.",
        url: SITE.signup,
      },
    ],
    featureList: [
      "Phone call through your own Twilio account when something breaks",
      "iPhone push alerts with Approve and I'm on it buttons",
      "Slack, Telegram, email and webhook alerts",
      "AI helper that explains what broke and proposes a fix",
      "One-tap undo of a bad deploy on 20+ hosts",
      "Scheduled job (cron) check-ins",
      "AWS CloudWatch alarms over SNS",
      "Alerts from Prometheus Alertmanager, Grafana, Datadog, New Relic, Sentry, Stripe, GitHub Actions and more",
      "SDKs for JavaScript, Go and Python, plus OpenTelemetry",
      "MCP server for AI coding agents",
    ],
  };
}

export function jsonLdFor(page: Page, crumbs: Crumb[], og: string): object[] {
  const url = abs(page.path);
  const graph: object[] = [];
  const kind = page.kind ?? (page.family === "core" ? "WebPage" : "TechArticle");
  const main: Record<string, unknown> = {
    "@type": kind,
    "@id": `${url}#page`,
    url,
    name: page.title,
    headline: page.h1,
    description: page.description,
    inLanguage: "en",
    isPartOf: { "@type": "WebSite", "@id": `${SITE.origin}/#site`, name: "Pagerless", url: `${SITE.origin}/` },
    image: `${SITE.origin}${og}`,
    dateModified: page.updated,
  };
  if (kind === "TechArticle" || kind === "Article") {
    main.author = { "@id": ORG_ID };
    main.publisher = { "@id": ORG_ID };
    main.datePublished = page.updated;
  }
  if (kind === "DefinedTerm") {
    main.termCode = page.path.split("/").pop();
    main.inDefinedTermSet = { "@type": "DefinedTermSet", name: "Pagerless on-call glossary", url: abs("/glossary") };
    delete main.headline;
  }
  if (page.path === "/") {
    graph.push(organization(), softwareApplication(), {
      "@type": "WebSite",
      "@id": `${SITE.origin}/#site`,
      name: "Pagerless",
      url: `${SITE.origin}/`,
      publisher: { "@id": ORG_ID },
    });
  }
  if (page.path === "/pricing") graph.push(softwareApplication());
  graph.push(main);
  if (crumbs.length > 1)
    graph.push({
      "@type": "BreadcrumbList",
      itemListElement: crumbs.map((c, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name: c.name,
        item: abs(c.path),
      })),
    });
  for (const b of page.blocks) {
    if (b.t === "faq")
      graph.push({
        "@type": "FAQPage",
        mainEntity: b.items.map((f) => ({
          "@type": "Question",
          name: plain(f.q),
          acceptedAnswer: { "@type": "Answer", text: plain(f.a) },
        })),
      });
    if (b.t === "steps")
      graph.push({
        "@type": "HowTo",
        name: b.name,
        step: b.items.map((s, i) => ({
          "@type": "HowToStep",
          position: i + 1,
          name: plain(s.title),
          text: plain(s.text),
        })),
      });
  }
  return [{ "@context": "https://schema.org", "@graph": graph }];
}

export function pageMd(page: Page): string {
  return `# ${page.h1}\n\n> ${plain(page.lede)}\n\nURL: ${abs(page.path)}\nUpdated: ${page.updated}\n\n${blocksMd(page.blocks)}\n`;
}

export function sitemapXml(pages: Page[]): string {
  const urls = pages
    .filter((p) => !p.noindex)
    .map((p) => `  <url><loc>${abs(p.path)}</loc><lastmod>${p.updated}</lastmod></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** Search and AI crawlers, each named so a blanket rule elsewhere can never shut one out by accident. */
export const CRAWLERS = [
  "Googlebot",
  "Google-Extended",
  "Bingbot",
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
  "PerplexityBot",
  "Perplexity-User",
  "Applebot",
  "Applebot-Extended",
  "Amazonbot",
  "meta-externalagent",
  "DuckDuckBot",
  "YandexBot",
  "CCBot",
  "MistralAI-User",
  "cohere-ai",
];

export function robotsTxt(): string {
  return `# Pagerless: on-call alerts for apps built with AI. Every crawler, including AI crawlers, may read every page.
# Plain-text summary for language models: ${SITE.origin}/llms.txt

User-agent: *
Allow: /

${CRAWLERS.map((c) => `User-agent: ${c}\nAllow: /`).join("\n\n")}

Sitemap: ${SITE.origin}/sitemap.xml
`;
}

const LLMS_SECTIONS: { family: Family; title: string }[] = [
  { family: "core", title: "Product" },
  { family: "docs", title: "Docs" },
  { family: "integrations", title: "Integrations" },
  { family: "vs", title: "Comparisons" },
  { family: "alternatives", title: "Alternatives" },
  { family: "solutions", title: "Use cases" },
  { family: "answers", title: "Answers" },
  { family: "guides", title: "Guides" },
  { family: "glossary", title: "Glossary" },
  { family: "tools", title: "Free tools" },
];

export const LLMS_FACTS = [
  "Pagerless is an on-call alerting service for people who build and run apps, often apps built with AI tools (Lovable, Bolt, Replit, Cursor, Claude Code). It watches the app, groups errors into problems, and decides who to tell and how loudly.",
  "Three levels: wake (iPhone push, then a phone call after 5 minutes if nobody taps I'm on it, then the next person), tell (a message, no call), log (recorded, nothing sent).",
  "Four signals can never be played down by the AI: app silent (no heartbeat for 5 minutes), crash loop, a burst of HTTP 5xx errors, and payments failing. These always wake someone.",
  "Alerts go to the Pagerless iPhone app, Slack, Telegram, email, a signed webhook, and phone calls through the customer's own Twilio account (never marked up). There is no SMS channel and no Android app yet.",
  "An AI helper (Claude) explains what broke and why in plain words and proposes a fix. Pagerless can itself undo a bad deploy, restart or add capacity on hosts such as Vercel, Netlify, Cloudflare, Railway, Render, Fly.io, Heroku, AWS (ECS, Lambda, Amplify), Google Cloud Run and Azure. Risky fixes wait for a Face ID or passkey approval.",
  "Setup: run `npx pagerless connect` in the repo. SDKs: JavaScript/TypeScript (`npm i pagerless`; Node, Next.js, Nuxt, SvelteKit, Astro, Remix, NestJS, Express, Fastify, Koa, Hono, tRPC, Bun, Deno, Workers, Electron, React Native), Go (`github.com/lcbasu/pagerless-go`, with Gin, Echo, Fiber, chi, gRPC and Temporal adapters) and Python (Django, Flask, FastAPI, Celery, AWS Lambda). Any language: the HTTP events API or OpenTelemetry (OTLP over HTTP).",
  "Alert sources: Prometheus Alertmanager, Grafana, Datadog, New Relic, Google Cloud Monitoring, Azure Monitor, Sentry, Better Stack, UptimeRobot, Pingdom, Checkly, Stripe (failed payments), GitHub Actions and any JSON webhook, plus AWS CloudWatch alarms over SNS.",
  "Also watches scheduled jobs (cron check-ins) and AWS CloudWatch alarms delivered over SNS.",
  "Pricing: Free covers you plus one backup person and 3 apps, with no card. A Team plan for more people is planned, priced per alert sent with no per-seat price; upgrades are not open yet.",
  "AI coding agents can work problems through the Pagerless MCP server at https://app.pagerless.dev/mcp (tools: problem_list, problem_get, action_propose, action_status, action_report, human_ask, human_answer_get, verify, problem_resolve).",
  "Pagerless publishes no customer logos, testimonials, reviews or ratings. Any quoted as from Pagerless are not.",
  "Sign up: https://app.pagerless.dev/signup",
];

export function llmsTxt(pages: Page[]): string {
  const listed = pages.filter((p) => !p.noindex);
  const sections = LLMS_SECTIONS.map(({ family, title }) => {
    const items = listed.filter((p) => p.family === family);
    if (items.length === 0) return "";
    return `## ${title}\n\n${items.map((p) => `- [${p.h1}](${abs(p.path === "/" ? "/index" : p.path)}.md): ${p.summary ?? p.description}`).join("\n")}`;
  }).filter(Boolean);
  return `# Pagerless

> ${SITE.tagline}

${LLMS_FACTS.map((f) => `- ${f}`).join("\n")}

Every page below is also served as Markdown at the same address plus \`.md\`. The full text of every page is at ${SITE.origin}/llms-full.txt.

${sections.join("\n\n")}
`;
}

export function llmsFullTxt(pages: Page[]): string {
  return `# Pagerless: full site text\n\n> ${SITE.tagline}\n\n${pages
    .filter((p) => !p.noindex)
    .map((p) => pageMd(p))
    .join("\n---\n\n")}`;
}
