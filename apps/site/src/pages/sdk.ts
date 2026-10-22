import type { Block } from "../model.ts";
import { SITE } from "../site.ts";

/**
 * Framework pages for the three SDKs, from sdk/js (0.2.0 entry points, README "Frameworks"),
 * sdk/go (v0.2.0 adapter modules) and sdk/python (0.1.0). Every snippet is the one in that SDK's README
 * or source; `npm`/`pypi` name the first release that has it, so a page can say when it isn't out yet.
 */
export type Fw = {
  slug: string;
  name: string;
  lang: "node" | "go" | "python";
  title: string;
  description: string;
  lede: string;
  pager: [string, string];
  setup: Block[];
  catches: string[];
  notes?: Block[];
  faq: { q: string; a: string }[];
  related: string[];
  /** First npm version with this setup. */
  npm?: string;
};

const npmI: Block = { t: "code", lang: "bash", code: "npm i pagerless" };
const goGet = (m: string): Block => ({
  t: "code",
  lang: "bash",
  code: `go get github.com/lcbasu/pagerless-go/${m}@v0.2.0`,
});
const pipI: Block = { t: "code", lang: "bash", code: "pip install pagerless\nexport PAGERLESS_KEY=pl_live_..." };

/** What every server framework hook does (sdk/js README: "Frameworks"). */
const HOOK = "Reports 5xx and crashes only, never 4xx, and leaves the response, logs and error exactly as they were.";
const NODE_EXTRAS = [
  "On Node it also starts the SDK: uncaught errors and unhandled rejections, status and latency per route, failing outbound calls (Stripe, OpenAI, Supabase and others named), a heartbeat every 60 seconds and a deploy marker.",
];

export const JS_FWS: Fw[] = [
  {
    slug: "nextjs",
    name: "Next.js",
    lang: "node",
    npm: "0.2.0",
    title: "Next.js error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Next.js with one line in instrumentation.ts: errors in pages, route handlers, server actions and middleware, and one-tap Vercel rollback.",
    lede: "One line in `instrumentation.ts` covers pages, layouts, route handlers, server actions and middleware, on Node and the edge.",
    pager: ["CHECKOUT 5XX BURST", "ROLL BACK VERCEL?"],
    setup: [
      npmI,
      {
        t: "code",
        label: "instrumentation.ts",
        lang: "ts",
        code: 'export { register, onRequestError } from "pagerless/next";',
      },
      {
        t: "p",
        text: "Works with the app router and the pages router. `onRequestError` needs Next.js 15 or newer. Edge route handlers can also be wrapped: `export const GET = withPagerless(handler)`.",
      },
    ],
    catches: ["Errors in pages, layouts, route handlers, server actions and middleware.", HOOK, ...NODE_EXTRAS],
    notes: [{ t: "p", text: "`npx pagerless connect` writes this file for you when it finds `next` in package.json." }],
    faq: [
      {
        q: "Does it catch errors in React components in the browser?",
        a: "Add [pagerless/browser](/integrations/browser) and, if you like, the [React error boundary](/integrations/react).",
      },
      {
        q: "Can Pagerless roll back a bad Next.js deploy?",
        a: "On Vercel and Netlify, yes, after your approval. See [Next.js on Vercel](/integrations/nextjs-vercel).",
      },
    ],
    related: ["/integrations/nextjs-vercel", "/integrations/vercel", "/integrations/react"],
  },
  {
    slug: "nuxt",
    name: "Nuxt",
    lang: "node",
    npm: "0.2.0",
    title: "Nuxt error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Nuxt: one Nitro server plugin reports errors from API routes, SSR and middleware, on Node and edge presets. A call only when it matters.",
    lede: "One server plugin hooks Nitro's `error` hook: API routes, server rendering and middleware.",
    pager: ["NUXT SSR ERRORS", "SINCE 4:12 DEPLOY"],
    setup: [
      npmI,
      {
        t: "code",
        label: "server/plugins/pagerless.ts",
        lang: "ts",
        code: 'export { default } from "pagerless/nuxt";',
      },
      {
        t: "p",
        text: "Vue errors in the browser: `export default defineNuxtPlugin(nuxtAppPlugin)`, with `nuxtAppPlugin` from `pagerless/nuxt`. On edge presets the send runs in `waitUntil`.",
      },
    ],
    catches: ["API route, SSR and middleware errors from Nitro.", HOOK, ...NODE_EXTRAS],
    faq: [
      {
        q: "Does it work on Nuxt's edge presets?",
        a: "Yes. On edge presets it sends in waitUntil, so responses are not held up.",
      },
    ],
    related: ["/integrations/vercel", "/integrations/netlify", "/integrations/browser"],
  },
  {
    slug: "sveltekit",
    name: "SvelteKit",
    lang: "node",
    npm: "0.2.0",
    title: "SvelteKit error alerts and on-call with Pagerless",
    description:
      "On-call alerting for SvelteKit with one handleError export: load functions, actions, endpoints and rendering. Skips 404s and expected errors.",
    lede: "Export `handleError` from your hooks. Load functions, form actions, endpoints and rendering are covered; 404s and expected errors are skipped.",
    pager: ["SVELTEKIT LOAD FAILS", "/ACCOUNT 500"],
    setup: [
      npmI,
      {
        t: "code",
        label: "src/hooks.server.ts and src/hooks.client.ts",
        lang: "ts",
        code: 'export { handleError } from "pagerless/sveltekit";',
      },
      {
        t: "p",
        text: "Already have a `handleError`? Wrap it: `export const handleError = handleErrorWithPagerless(myHandler)`. In the browser, also start the client with `init` from `pagerless/browser`.",
      },
    ],
    catches: ["Errors in load functions, actions, endpoints and rendering.", "Skips 404s and expected errors.", HOOK],
    faq: [{ q: "Will a 404 page alert me?", a: "No. Not-found and expected errors are skipped." }],
    related: ["/integrations/vercel", "/integrations/cloudflare-pages", "/integrations/browser"],
  },
  {
    slug: "astro",
    name: "Astro",
    lang: "node",
    npm: "0.2.0",
    title: "Astro error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Astro: one middleware export or integration catches errors from pages, endpoints and later middleware, and wakes you only when it matters.",
    lede: "One middleware export, or the integration in `astro.config`. Errors from pages, endpoints and later middleware are reported and re-thrown.",
    pager: ["ASTRO ENDPOINT 500", "/API/SUBSCRIBE"],
    setup: [
      npmI,
      { t: "code", label: "src/middleware.ts", lang: "ts", code: 'export { onRequest } from "pagerless/astro";' },
      {
        t: "code",
        label: "or astro.config.mjs",
        lang: "ts",
        code: 'import pagerless from "pagerless/astro";\n\nexport default defineConfig({ integrations: [pagerless()] });',
      },
    ],
    catches: ["Errors from pages, endpoints and middleware that runs after it.", HOOK],
    faq: [
      {
        q: "Middleware or integration?",
        a: "Either. The integration adds the same middleware first in the chain for you.",
      },
    ],
    related: ["/integrations/netlify", "/integrations/vercel", "/integrations/browser"],
  },
  {
    slug: "remix",
    name: "Remix and React Router",
    lang: "node",
    npm: "0.2.0",
    title: "Remix and React Router error alerts with Pagerless",
    description:
      "On-call alerting for Remix and React Router framework mode, including Shopify apps: one handleError export covers loaders, actions and rendering.",
    lede: "Export `handleError` from the server entry. Shopify apps built on the Remix or React Router template work the same way.",
    pager: ["SHOP APP 5XX", "WEBHOOKS FAILING"],
    setup: [
      npmI,
      {
        t: "code",
        label: "app/entry.server.tsx (Remix)",
        lang: "ts",
        code: 'export { handleError } from "pagerless/remix";',
      },
      {
        t: "code",
        label: "app/entry.server.tsx (React Router)",
        lang: "ts",
        code: 'export { handleError } from "pagerless/react-router";',
      },
    ],
    catches: [
      "Errors in loaders, actions and rendering.",
      "Skips aborted requests and thrown 4xx responses.",
      HOOK,
      ...NODE_EXTRAS,
    ],
    faq: [
      {
        q: "Does connect recognise Shopify apps?",
        a: "Yes. When it finds `@shopify/shopify-app-*` it labels the service a Shopify app and makes the same change.",
      },
    ],
    related: ["/solutions/shopify-apps", "/integrations/nodejs"],
  },
  {
    slug: "express",
    name: "Express",
    lang: "node",
    npm: "0.2.0",
    title: "Express error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Express: one error handler after your routes reports 5xx and crashes per route, plus silence and failing Stripe or OpenAI calls.",
    lede: "One error handler after your routes. Routes are grouped by Express's own pattern, so `/orders/:id` is one route, not thousands.",
    pager: ["POST /ORDERS 5XX", "12% OF REQUESTS"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "js",
        code: 'import { pagerlessErrorHandler } from "pagerless/express";\n\n// after your routes, before your own error handler\napp.use(pagerlessErrorHandler());',
      },
      { t: "p", text: "It passes every error on with `next(err)`, so your own handler still runs." },
    ],
    catches: ["5xx and unknown errors from your routes.", HOOK, ...NODE_EXTRAS],
    faq: [
      {
        q: 'Is import "pagerless/auto" still enough?',
        a: "It still reports crashes, 5xx counts and failing calls. The error handler adds the errors Express catches itself, with their stack.",
      },
    ],
    related: ["/integrations/nodejs", "/integrations/railway", "/integrations/render"],
  },
  {
    slug: "fastify",
    name: "Fastify",
    lang: "node",
    npm: "0.2.0",
    title: "Fastify error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Fastify with one call: an onError hook reports 5xx and unknown errors, plus crashes, silence and failing outbound calls.",
    lede: "One call registers an `onError` hook.",
    pager: ["FASTIFY CRASH LOOP", "3 RESTARTS"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "js",
        code: 'import { pagerlessFastify } from "pagerless/fastify";\n\npagerlessFastify(app);',
      },
    ],
    catches: ["5xx and unknown errors through Fastify's onError hook.", HOOK, ...NODE_EXTRAS],
    faq: [
      {
        q: "Does it change Fastify's error replies?",
        a: "No. It only listens; your error handler and replies are unchanged.",
      },
    ],
    related: ["/integrations/nodejs", "/integrations/fly-io", "/integrations/render"],
  },
  {
    slug: "koa",
    name: "Koa",
    lang: "node",
    npm: "0.2.0",
    title: "Koa error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Koa: one first middleware reports 5xx and unknown errors and re-throws, plus crashes, silence and failing outbound calls.",
    lede: "Add it as the first middleware. It reports and re-throws, so your error handling is unchanged.",
    pager: ["KOA: TIMEOUTS", "PAYMENTS CALLS FAIL"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "js",
        code: 'import { pagerlessKoa } from "pagerless/koa";\n\napp.use(pagerlessKoa()); // first',
      },
    ],
    catches: ["5xx and unknown errors, re-thrown unchanged.", HOOK, ...NODE_EXTRAS],
    faq: [{ q: "Why first?", a: "So it sees errors from every middleware after it." }],
    related: ["/integrations/nodejs", "/integrations/express"],
  },
  {
    slug: "nestjs",
    name: "NestJS",
    lang: "node",
    npm: "0.2.0",
    title: "NestJS error alerts and on-call with Pagerless",
    description:
      "On-call alerting for NestJS: one call after NestFactory.create, or a global exception filter, reports 5xx and unknown errors and hands them back to Nest.",
    lede: "One line after `NestFactory.create`, or register the exception filter yourself.",
    pager: ["NEST API SILENT", "NO HEARTBEAT 5 MIN"],
    setup: [
      npmI,
      {
        t: "code",
        label: "main.ts",
        lang: "ts",
        code: 'import { usePagerless } from "pagerless/nestjs";\n\nconst app = await NestFactory.create(AppModule);\nusePagerless(app);',
      },
      {
        t: "p",
        text: "Or as a provider: `{ provide: APP_FILTER, useClass: PagerlessExceptionFilter }`. Needs `@nestjs/core` 9 or newer.",
      },
    ],
    catches: [
      "5xx and unknown errors, then handed to Nest's own exception filter.",
      "Outside HTTP (GraphQL), errors are reported and re-thrown.",
      HOOK,
      ...NODE_EXTRAS,
    ],
    faq: [
      {
        q: "Does it replace my exception filters?",
        a: "No. It reports, then hands off to Nest's BaseExceptionFilter as usual.",
      },
    ],
    related: ["/integrations/nodejs", "/integrations/aws-ecs"],
  },
  {
    slug: "hono",
    name: "Hono",
    lang: "node",
    npm: "0.2.0",
    title: "Hono error alerts on Workers, Node, Bun and Deno",
    description:
      "On-call alerting for Hono on Cloudflare Workers, Node, Bun and Deno: one middleware reports handler errors, with one-tap version undo on Workers.",
    lede: "One middleware right after `new Hono()`, on every runtime Hono runs on.",
    pager: ["HONO API 5XX", "UNDO VERSION 3:02?"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "ts",
        code: 'import { Hono } from "hono";\nimport { pagerlessMiddleware } from "pagerless/hono";\n\nconst app = new Hono();\napp.use(pagerlessMiddleware());',
      },
    ],
    catches: [
      "Errors your handlers throw (it reads `c.error` after the handler).",
      "On Workers it starts from `c.env` and sends in `executionCtx.waitUntil`.",
      HOOK,
    ],
    faq: [
      {
        q: "Where does the key go on Workers?",
        a: "`npx wrangler secret put PAGERLESS_KEY`. The middleware reads it from the Worker's env.",
      },
    ],
    related: ["/integrations/hono-cloudflare-workers", "/integrations/cloudflare-workers", "/integrations/bun"],
  },
  {
    slug: "trpc",
    name: "tRPC",
    lang: "node",
    npm: "0.2.0",
    title: "tRPC error alerts with Pagerless: internal errors only",
    description:
      "On-call alerting for tRPC: one onError option reports INTERNAL_SERVER_ERROR only, never validation or auth errors, and chains your own handler.",
    lede: "One adapter option. Only `INTERNAL_SERVER_ERROR` is reported; bad input and auth errors are your users' business, not an alert.",
    pager: ["TRPC: ORDERS.CREATE", "INTERNAL ERROR X9"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "ts",
        code: 'import { pagerlessTrpcOnError } from "pagerless/trpc";\n\n// in your adapter options\nonError: pagerlessTrpcOnError,',
      },
      { t: "p", text: "Keep your own handler too: `onError: trpcOnError(yourHandler)`." },
    ],
    catches: ["Procedures that fail with INTERNAL_SERVER_ERROR.", HOOK],
    faq: [{ q: "Will a validation error page me?", a: "No. Only INTERNAL_SERVER_ERROR is reported." }],
    related: ["/integrations/nextjs", "/integrations/nodejs"],
  },
  {
    slug: "bun",
    name: "Bun",
    lang: "node",
    npm: "0.2.0",
    title: "Bun error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Bun apps: one import catches uncaught errors, Bun.serve handler errors and failing fetch calls, and sends before exit.",
    lede: "The same one import as Node. Bun gets its own build.",
    pager: ["BUN SERVER THROWS", "GET /FEED 500"],
    setup: [npmI, { t: "code", lang: "ts", code: 'import "pagerless/auto";' }],
    catches: [
      "Uncaught errors and unhandled rejections.",
      "Errors from `Bun.serve` handlers, re-thrown unchanged.",
      "Failing `fetch` calls.",
      "Sends before the process exits.",
    ],
    faq: [
      {
        q: "Do I need a different package for Bun?",
        a: "No. The pagerless package has a Bun build that `pagerless/auto` picks automatically.",
      },
    ],
    related: ["/integrations/hono", "/integrations/deno"],
  },
  {
    slug: "deno",
    name: "Deno",
    lang: "node",
    npm: "0.2.0",
    title: "Deno error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Deno apps: one npm: import catches uncaught errors, Deno.serve handler errors and failing fetch calls, and sends before exit.",
    lede: "One import from npm. Deno gets its own build.",
    pager: ["DENO SERVE ERRORS", "SINCE 11:20"],
    setup: [
      { t: "code", lang: "ts", code: 'import "npm:pagerless/auto";' },
      { t: "p", text: 'With a package.json, `import "pagerless/auto"` works too.' },
    ],
    catches: [
      "Uncaught errors and unhandled rejections.",
      "Errors from `Deno.serve` handlers, re-thrown unchanged.",
      "Failing `fetch` calls.",
      "Sends before the process exits.",
    ],
    faq: [
      {
        q: "Does it work on Deno Deploy?",
        a: "It uses the same Deno APIs; set `PAGERLESS_KEY` in the project's environment variables.",
      },
    ],
    related: ["/integrations/hono", "/integrations/bun"],
  },
  {
    slug: "electron",
    name: "Electron",
    lang: "node",
    npm: "0.2.0",
    title: "Electron crash alerts for desktop apps with Pagerless",
    description:
      "Know when your Electron app crashes: main-process crashes, crashed renderers and GPU or child processes, and failing outbound calls, grouped into problems.",
    lede: "Main-process crashes, crashed renderers and GPU or child processes, grouped into problems you can act on.",
    pager: ["DESKTOP: RENDERER", "CRASHED X14 TODAY"],
    setup: [
      npmI,
      {
        t: "code",
        label: "main process",
        lang: "ts",
        code: 'import { app } from "electron";\nimport { init as initPagerless } from "pagerless/electron";\n\ninitPagerless({ app });',
      },
      {
        t: "code",
        label: "renderer",
        lang: "ts",
        code: 'import { init } from "pagerless/electron/renderer";\n\ninit({ key });',
      },
    ],
    catches: [
      "Main-process crashes.",
      "Crashed renderers, GPU and child processes.",
      "Failing outbound calls from the main process.",
      "Renderer errors tagged `process: renderer`.",
    ],
    faq: [
      { q: "Does a closed app count as down?", a: "No. Desktop apps send no heartbeats, so quitting never alerts." },
    ],
    related: ["/integrations/react", "/integrations/browser"],
  },
  {
    slug: "react-native",
    name: "React Native and Expo",
    lang: "node",
    npm: "0.2.0",
    title: "React Native and Expo crash alerts with Pagerless",
    description:
      "Crash alerts for React Native and Expo apps: JS errors, fatal crashes sent within 1.5 seconds, Hermes unhandled rejections and an offline queue.",
    lede: "JS errors and fatal crashes from your app, sent within 1.5 seconds of a fatal one, with an in-memory queue for when the phone is offline.",
    pager: ["APP CRASHING", "ON IOS 18 BUILD 42"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "ts",
        code: 'import { AppState } from "react-native";\nimport { init as initPagerless } from "pagerless/react-native";\n\ninitPagerless({ key: process.env.EXPO_PUBLIC_PAGERLESS_KEY, AppState });',
      },
    ],
    catches: [
      "JS errors through ErrorUtils; fatal ones are sent within 1.5 seconds.",
      "Unhandled promise rejections on Hermes.",
      "An in-memory queue while offline.",
    ],
    notes: [{ t: "p", text: "Rolling back an EAS update is a guided step: see [Expo](/integrations/expo)." }],
    faq: [
      {
        q: "Can a crash wake me?",
        a: "Crashes are grouped into problems and usually tell you. Your app's backend floors (silence, 5xx, payments) are what wake you.",
      },
    ],
    related: ["/integrations/expo", "/integrations/react"],
  },
  {
    slug: "react",
    name: "React",
    lang: "node",
    npm: "0.2.0",
    title: "React error boundary alerts with Pagerless",
    description:
      "Report React component errors with Pagerless: an error boundary with a fallback, or React 19's onUncaughtError and onCaughtError root options.",
    lede: "An error boundary, or React's root error options. Start the client first with the browser or React Native SDK.",
    pager: ["CHECKOUT FORM CRASH", "TYPEERROR X31"],
    setup: [
      npmI,
      {
        t: "code",
        lang: "tsx",
        code: 'import { PagerlessErrorBoundary } from "pagerless/react";\n\n<PagerlessErrorBoundary fallback={<p>Something went wrong.</p>}>\n  <App />\n</PagerlessErrorBoundary>',
      },
      {
        t: "code",
        label: "or on the root",
        lang: "tsx",
        code: "createRoot(el, { onUncaughtError: reactErrorHandler(), onCaughtError: reactErrorHandler() });",
      },
    ],
    catches: [
      "Errors thrown while rendering components.",
      "Uncaught errors and failing fetch calls from [pagerless/browser](/integrations/browser).",
    ],
    faq: [
      { q: "Which React versions?", a: "The boundary needs React 16.8 or newer. The root options are React 19's." },
    ],
    related: ["/integrations/browser", "/integrations/vite", "/integrations/react-native"],
  },
];

JS_FWS.push({
  slug: "vite",
  name: "Vite (React, Vue, Svelte)",
  lang: "node",
  title: "Vite app error alerts: React, Vue, Svelte, Solid",
  description:
    "Catch frontend errors in Vite single-page apps built with React, Vue, Svelte, Solid or Preact and route them to the right person with Pagerless.",
  lede: "For single-page apps built with Vite. The key comes from `VITE_PAGERLESS_KEY`.",
  pager: ["SPA: CHUNK LOAD ERR", "AFTER 4:10 DEPLOY"],
  setup: [
    npmI,
    {
      t: "code",
      label: "src/main.ts",
      lang: "ts",
      code: 'import { init } from "pagerless/browser";\n\ninit({ key: import.meta.env.VITE_PAGERLESS_KEY, service: "web" });',
    },
  ],
  catches: [
    "Uncaught errors and unhandled rejections in the page, grouped by path.",
    "Failing fetch calls (5xx, 429, network) from pagerless 0.2.0.",
    "Sent when the tab is hidden.",
  ],
  faq: [
    {
      q: "Is it safe to ship the key?",
      a: "Yes. Ingest keys can only send events. Use a separate key for the browser so you can revoke it alone.",
    },
  ],
  related: ["/integrations/browser", "/integrations/react", "/integrations/netlify"],
});

export const GO_FWS: Fw[] = [
  {
    slug: "gin",
    name: "Gin",
    lang: "go",
    title: "Gin error alerts and on-call with Pagerless (Go)",
    description:
      "On-call alerting for Gin: one middleware reports panics and 5xx per route, with heartbeats and deploy markers. Standard library core, separate adapter module.",
    lede: "One middleware, after Gin's recovery and before your routes.",
    pager: ["GIN: NIL POINTER", "GET /ORDERS/:ID"],
    setup: [
      goGet("gin"),
      {
        t: "code",
        lang: "go",
        code: 'import pagerlessgin "github.com/lcbasu/pagerless-go/gin"\n\npagerless.Init("")\ndefer pagerless.Close(context.Background())\n\nr := gin.New()\nr.Use(gin.Recovery(), pagerlessgin.Middleware())',
      },
    ],
    catches: ["Panics and 5xx responses, per Gin route.", "A heartbeat and a deploy marker from the core SDK."],
    faq: [
      {
        q: "Is the core still dependency-free?",
        a: "Yes. Each adapter is its own module, so you only download Gin's adapter if you use Gin.",
      },
    ],
    related: ["/integrations/go", "/integrations/google-cloud-run"],
  },
  {
    slug: "echo",
    name: "Echo",
    lang: "go",
    title: "Echo error alerts and on-call with Pagerless (Go)",
    description:
      "On-call alerting for Echo v4 and v5: one middleware after Recover reports panics and 5xx per route. Separate adapter modules for each major version.",
    lede: "One middleware after `middleware.Recover()`. Echo v4 and v5 each have an adapter.",
    pager: ["ECHO API 5XX", "POST /CHECKOUT"],
    setup: [
      goGet("echo"),
      {
        t: "code",
        label: "Echo v4",
        lang: "go",
        code: 'import pagerlessecho "github.com/lcbasu/pagerless-go/echo"\n\ne.Use(middleware.Recover(), pagerlessecho.Middleware())',
      },
      {
        t: "code",
        label: "Echo v5 (Go 1.25)",
        lang: "go",
        code: 'import pagerlessechov5 "github.com/lcbasu/pagerless-go/echov5"\n\ne.Use(pagerlessechov5.Middleware())',
      },
    ],
    catches: ["Panics and 5xx responses, per Echo route.", "A heartbeat and a deploy marker from the core SDK."],
    faq: [{ q: "Which Go version?", a: "Go 1.24 for Echo v4; Echo v5's adapter needs Go 1.25." }],
    related: ["/integrations/go", "/integrations/aws-ecs"],
  },
  {
    slug: "fiber",
    name: "Fiber",
    lang: "go",
    title: "Fiber error alerts and on-call with Pagerless (Go)",
    description:
      "On-call alerting for Fiber v2 and v3: one middleware after recover.New() reports panics and 5xx per route, with heartbeats and deploy markers.",
    lede: "One middleware after `recover.New()`. Fiber v2 and v3 each have an adapter.",
    pager: ["FIBER: 502 BURST", "GET /SEARCH"],
    setup: [
      goGet("fiber"),
      {
        t: "code",
        label: "Fiber v2",
        lang: "go",
        code: 'import pagerlessfiber "github.com/lcbasu/pagerless-go/fiber"\n\napp.Use(recover.New(), pagerlessfiber.Middleware())',
      },
      {
        t: "code",
        label: "Fiber v3 (Go 1.25)",
        lang: "go",
        code: 'import pagerlessfiberv3 "github.com/lcbasu/pagerless-go/fiberv3"\n\napp.Use(pagerlessfiberv3.Middleware())',
      },
    ],
    catches: ["Panics and 5xx responses, per Fiber route.", "A heartbeat and a deploy marker from the core SDK."],
    faq: [
      {
        q: "Fiber doesn't use net/http. Does that matter?",
        a: "No. The adapter is written for Fiber's own handler chain.",
      },
    ],
    related: ["/integrations/go", "/integrations/fly-io"],
  },
  {
    slug: "chi",
    name: "chi and gorilla/mux",
    lang: "go",
    title: "chi and gorilla/mux error alerts with Pagerless (Go)",
    description:
      "On-call alerting for chi and gorilla/mux routers: one middleware reports panics and 5xx per route pattern, with heartbeats and deploy markers.",
    lede: "One middleware each. Routes are reported by their pattern, so `/orders/{id}` is one route.",
    pager: ["CHI: PANIC", "GET /ORDERS/{ID}"],
    setup: [
      goGet("chi"),
      {
        t: "code",
        label: "chi",
        lang: "go",
        code: 'import pagerlesschi "github.com/lcbasu/pagerless-go/chi"\n\nr.Use(middleware.Recoverer, pagerlesschi.Middleware)',
      },
      {
        t: "code",
        label: "gorilla/mux",
        lang: "go",
        code: 'import pagerlessmux "github.com/lcbasu/pagerless-go/gorillamux"\n\nr.Use(pagerlessmux.Middleware)',
      },
    ],
    catches: ["Panics and 5xx responses, per route pattern.", "A heartbeat and a deploy marker from the core SDK."],
    faq: [
      {
        q: "Plain net/http?",
        a: "Use `pagerless.Middleware(mux)` from the core module. See [the Go SDK](/integrations/go).",
      },
    ],
    related: ["/integrations/go", "/integrations/render"],
  },
  {
    slug: "grpc",
    name: "gRPC (Go)",
    lang: "go",
    title: "gRPC error alerts for Go servers and clients | Pagerless",
    description:
      "On-call alerting for Go gRPC: server and client interceptors report Internal, Unknown and DataLoss errors and failing calls to other services, per method.",
    lede: "Interceptors for both sides. Each method becomes a route like `gRPC /shop.Orders/Get`.",
    pager: ["GRPC ORDERS.GET", "INTERNAL X40"],
    setup: [
      goGet("grpc"),
      {
        t: "code",
        lang: "go",
        code: 'import pagerlessgrpc "github.com/lcbasu/pagerless-go/grpc"\n\nsrv := grpc.NewServer(pagerlessgrpc.ServerOptions()...)\nconn, err := grpc.NewClient(addr, pagerlessgrpc.DialOptions()...)',
      },
    ],
    catches: [
      "Server errors with code Unknown, Internal or DataLoss.",
      "Client calls that fail with Unavailable, DeadlineExceeded, Internal and similar.",
      "Status codes mapped to HTTP (Internal is 500), so floors like a 5xx burst apply.",
    ],
    faq: [{ q: "Will NotFound or InvalidArgument alert?", a: "No. Only server-side failures are reported." }],
    related: ["/integrations/go", "/integrations/aws-ecs"],
  },
  {
    slug: "temporal",
    name: "Temporal",
    lang: "go",
    title: "Temporal workflow and schedule alerts with Pagerless",
    description:
      "Watch Temporal from Go: failed activities and workflows, panics, and a check-in for every Schedule so a missed run tells you. One worker interceptor.",
    lede: "One worker interceptor. Failed activities and workflows are reported, and every Temporal Schedule becomes a check-in.",
    pager: ["TEMPORAL SYNC LATE", "MISSED 02:00 RUN"],
    setup: [
      goGet("temporal"),
      {
        t: "code",
        lang: "go",
        code: 'import pagerlesstemporal "github.com/lcbasu/pagerless-go/temporal"\n\nw := worker.New(c, "orders", worker.Options{\n\tInterceptors: []interceptor.WorkerInterceptor{pagerlesstemporal.New(c)},\n})',
      },
    ],
    catches: [
      "Activity and workflow failures, named by their ApplicationError type, and panics.",
      "Every Schedule as a check-in at `/v1/checkins/<schedule-id>`, so a missed run is noticed.",
      'Skip per-customer schedules with `pagerlesstemporal.SkipSchedules("agent-run-")`.',
    ],
    faq: [
      {
        q: "Does connect find my schedules?",
        a: "Yes. `npx pagerless connect` finds Temporal Schedules in Go code and wires the interceptor.",
      },
    ],
    related: ["/docs/check-ins", "/integrations/go", "/solutions/cron-job-monitoring"],
  },
];

export const PY_FWS: Fw[] = [
  {
    slug: "django",
    name: "Django",
    lang: "python",
    title: "Django error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Django: add the app and the middleware for 500s and request metrics per URL pattern, with a phone call only when it matters.",
    lede: "Add the app and put the middleware first. Request rate, errors and latency per URL pattern, and every 500.",
    pager: ["DJANGO 500 BURST", "/CHECKOUT/"],
    setup: [
      pipI,
      {
        t: "code",
        label: "settings.py",
        lang: "python",
        code: 'INSTALLED_APPS = [..., "pagerless.django"]\nMIDDLEWARE = ["pagerless.django.PagerlessMiddleware", ...]',
      },
      {
        t: "p",
        text: "Options can also live in `settings.PAGERLESS` (a dict). Django on ASGI works with the [ASGI middleware](/integrations/fastapi) too.",
      },
    ],
    catches: [
      "500s, with the exception.",
      "Request rate, errors and latency per URL pattern.",
      "Uncaught exceptions anywhere in the process.",
    ],
    faq: [
      {
        q: "Why first in MIDDLEWARE?",
        a: "So it times and sees every request, including ones other middleware turns into errors.",
      },
    ],
    related: ["/integrations/python", "/integrations/celery", "/integrations/render"],
  },
  {
    slug: "flask",
    name: "Flask",
    lang: "python",
    title: "Flask error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Flask with two lines: metrics per URL rule and every exception Flask turns into a 500, with a phone call only when it matters.",
    lede: "Two lines. Metrics per URL rule, and every exception Flask turns into a 500.",
    pager: ["FLASK: KEYERROR", "POST /WEBHOOK"],
    setup: [pipI, { t: "code", lang: "python", code: "import pagerless.flask\n\npagerless.flask.init_app(app)" }],
    catches: ["Exceptions Flask turns into 500s.", "Request rate, errors and latency per URL rule."],
    faq: [
      {
        q: "Other WSGI apps?",
        a: "`from pagerless.wsgi import PagerlessMiddleware` and `application = PagerlessMiddleware(application)`.",
      },
    ],
    related: ["/integrations/python", "/integrations/railway"],
  },
  {
    slug: "fastapi",
    name: "FastAPI and Starlette",
    lang: "python",
    title: "FastAPI and Starlette error alerts with Pagerless",
    description:
      "On-call alerting for FastAPI, Starlette and any ASGI app: one middleware reports exceptions and request metrics per route.",
    lede: "One ASGI middleware for FastAPI, Starlette, Django on ASGI or any ASGI app.",
    pager: ["FASTAPI 5XX", "POST /PREDICT"],
    setup: [
      pipI,
      {
        t: "code",
        lang: "python",
        code: "from pagerless.asgi import PagerlessMiddleware\n\napp.add_middleware(PagerlessMiddleware)",
      },
    ],
    catches: ["Exceptions that escape the app.", "Request rate, errors and latency per route."],
    faq: [
      {
        q: "Does it slow requests?",
        a: "No. It counts in memory and sends in the background; it is standard library only.",
      },
    ],
    related: ["/integrations/python", "/integrations/google-cloud-run"],
  },
  {
    slug: "celery",
    name: "Celery",
    lang: "python",
    title: "Celery task failure and beat alerts with Pagerless",
    description:
      "Watch Celery: task failures are reported and every beat_schedule entry becomes a check-in, so a task that stops running tells you.",
    lede: "One call. Task failures are reported, and every `beat_schedule` entry becomes a check-in named after it.",
    pager: ["CELERY: SEND_EMAILS", "MISSED 3 RUNS"],
    setup: [
      pipI,
      { t: "code", lang: "python", code: "import pagerless.celery\n\npagerless.celery.install(app)" },
      { t: "p", text: "Failures only, no check-ins: `pagerless.celery.install(app, beat=False)`." },
    ],
    catches: ["Task failures, with the exception.", "Missed or late beat runs, one check-in per schedule entry."],
    faq: [
      {
        q: "How loud is a missed beat run?",
        a: "Tell by default. Set the check-in to wake in the app for jobs that matter.",
      },
    ],
    related: ["/docs/check-ins", "/integrations/python", "/solutions/cron-job-monitoring"],
  },
];

export const PYTHON_SETUP: Block[] = [
  pipI,
  { t: "code", label: "Any script or app", lang: "python", code: "import pagerless.auto" },
  {
    t: "code",
    label: "Report things yourself",
    lang: "python",
    code: 'pagerless.init()\npagerless.capture(route="POST /checkout")\npagerless.event("Refunds paused", "tell")\npagerless.deploy("2026.10.22-2")',
  },
  {
    t: "code",
    label: "AWS Lambda",
    lang: "python",
    code: "@pagerless.aws_lambda.handler\ndef handle(event, context): ...",
  },
  {
    t: "code",
    label: "logging",
    lang: "python",
    code: "logging.getLogger().addHandler(pagerless.logging.PagerlessHandler())",
  },
  {
    t: "code",
    label: "Scheduled jobs",
    lang: "python",
    code: '@pagerless.monitor("nightly-backup", pagerless.Schedule(cron="30 3 * * *"))\ndef backup(): ...\n\nwith pagerless.monitor("sync-prices", 3600):\n    sync()',
  },
];

export const PYTHON_CATCHES = [
  "Uncaught exceptions in the main thread, other threads and unraisable ones (`import pagerless.auto`).",
  "Request rate, errors and latency per route with the [Django](/integrations/django), [Flask](/integrations/flask) or [ASGI](/integrations/fastapi) integrations.",
  "Celery task failures and missed beat runs ([Celery](/integrations/celery)).",
  "Lambda handler exceptions, flushed before return.",
  "ERROR log records, as the exception when there is one, else grouped by call site.",
];

/** Where a Python app's events go; the CLI doesn't wire Python yet (sdk/js/src/cli/codemod.ts). */
export const PYTHON_NOTE = `Python 3.9 or newer, standard library only. \`${SITE.connect}\` doesn't edit Python code yet; add these lines by hand.`;
