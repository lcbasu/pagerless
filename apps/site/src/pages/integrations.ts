import type { Block, Page, Tone } from "../model.ts";
import { SITE } from "../site.ts";
import { CURL_EVENT } from "./docs.ts";

/**
 * One page per language, framework, host and alert source Pagerless supports. Every setup line is the
 * real one from sdk/js, sdk/go, the connect CLI (sdk/js/src/cli) or cloud/ingest; every undo/restart/scale
 * cell comes from the host's connector capabilities in cloud/connectors/src/hosts.
 */
const U = "2026-10-22";

const NODE_AUTO = 'import "pagerless/auto"; // first line of your server entry';
const NODE_CATCHES = [
  "Uncaught exceptions and unhandled promise rejections (your process still exits as before; Pagerless flushes for up to 2 seconds first).",
  "Status and latency for every route of any `node:http` server, using the route pattern when your framework provides one.",
  "Failing calls to other services: 5xx, 429 and network errors from fetch, axios, got and the Stripe SDK. Stripe, PayPal, OpenAI, Anthropic, Supabase, Neon, Resend, Twilio and others are tagged by name.",
  "A heartbeat every 60 seconds, so a silent app wakes you after 5 minutes.",
  "A deploy marker when the release is known (Vercel, Railway, Render, Heroku, Fly, Cloudflare and GitHub commit variables are read automatically).",
];
const EDGE_CATCHES = [
  "Errors thrown from `fetch`, `scheduled`, `queue`, `email` and `tail` handlers, reported and re-thrown unchanged.",
  "Status and latency per route, sent in `waitUntil` so responses are never slowed.",
  "Failing outbound calls when you also import `pagerless/auto`.",
];

type Lang = {
  slug: string;
  name: string;
  title: string;
  description: string;
  lede: string;
  pager: [string, string];
  setup: Block[];
  catches: string[];
  extra?: Block[];
  faq: { q: string; a: string }[];
  related: string[];
  eyebrow: string;
};

const install: Block = { t: "code", lang: "bash", code: "npm i pagerless" };
const keyLine = (how: string): Block => ({
  t: "p",
  text: `Set \`PAGERLESS_KEY\` (your ingest key from the Pagerless app) ${how}. Without it the SDK does nothing, so local dev stays quiet.`,
});

const LANGS: Lang[] = [
  {
    slug: "nodejs",
    name: "Node.js",
    eyebrow: "Integrations · Language",
    title: "Node.js error alerts and on-call with Pagerless",
    description:
      "Add on-call alerting to any Node.js app with one import: crashes, 5xx, failing Stripe or OpenAI calls and silence, with a phone call when it matters.",
    lede: "One import at the top of your entry file. Works with Express, Fastify, Koa, Hono on Node, NestJS and plain node:http.",
    pager: ["API: 5XX BURST", "CAUSE: 2:51 DEPLOY"],
    setup: [
      install,
      { t: "code", lang: "js", code: NODE_AUTO },
      keyLine("in your host's environment"),
      {
        t: "p",
        text: 'CommonJS: `require("pagerless/auto")`. Or start it in code: `require("pagerless").init({ service: "api" })`.',
      },
    ],
    catches: NODE_CATCHES,
    extra: [
      { t: "h2", text: "Report things yourself" },
      {
        t: "code",
        lang: "js",
        code: `import { capture, event } from "pagerless";

try {
  await chargeCard(order);
} catch (err) {
  capture(err, { route: "POST /checkout", tags: { plan: "pro" } });
  throw err;
}

event({ title: "Refund queue backed up", severity: "tell" });`,
      },
      { t: "h2", text: "Settings" },
      {
        t: "table",
        caption: "Environment variables",
        head: ["Variable", "Default"],
        rows: [
          ["`PAGERLESS_KEY`", "Required. Without it the SDK is off."],
          ["`PAGERLESS_SERVICE`", "Your host's service name, else package.json name, else `app`"],
          ["`PAGERLESS_ENV`", "`VERCEL_ENV`, `RAILWAY_ENVIRONMENT_NAME` or `NODE_ENV`, else `production`"],
          ["`PAGERLESS_RELEASE`", "The commit from your host's variables"],
          ["`PAGERLESS_DISABLED=1`", "Turns it off"],
        ],
      },
    ],
    faq: [
      { q: "Which Node versions?", a: "Node 18.19 or newer, ESM or CommonJS." },
      {
        q: "Will it slow my app?",
        a: "Events are counted and grouped in memory and sent in batches in the background. Requests are never held up waiting for Pagerless.",
      },
    ],
    related: ["/integrations/nextjs", "/integrations/express", "/docs/events-api"],
  },
  {
    slug: "go",
    name: "Go",
    eyebrow: "Integrations · Language",
    title: "Go error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Go services: standard library only, net/http middleware, panics, heartbeats, deploy markers and cron check-ins. Phone call when it matters.",
    lede: "Standard library only. Init, defer Close, wrap your handler.",
    pager: ["ORDERS: PANIC", "GET /ORDERS/{ID}"],
    setup: [
      { t: "code", lang: "bash", code: "go get github.com/lcbasu/pagerless-go@v0.1.0" },
      {
        t: "code",
        lang: "go",
        code: `import (
	"context"
	"net/http"

	pagerless "github.com/lcbasu/pagerless-go"
)

func main() {
	pagerless.Init("") // reads PAGERLESS_KEY; without it every call is a no-op
	defer pagerless.Close(context.Background())

	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", getOrder)
	http.ListenAndServe(":8080", pagerless.Middleware(mux))
}`,
      },
    ],
    catches: [
      "Panics in handlers, reported and re-panicked so your own recovery still runs.",
      "Status and latency per route, using the Go 1.22+ pattern (`GET /orders/{id}`).",
      "A heartbeat, and a deploy marker from your VCS build info.",
      'Errors you report with `pagerless.Capture(err, pagerless.Route("job sync-orders"))`.',
    ],
    extra: [
      { t: "h2", text: "Scheduled jobs" },
      {
        t: "code",
        lang: "go",
        code: `err := pagerless.Monitor(ctx, "nightly-backup", pagerless.Schedule{Cron: "30 3 * * *"}, backup)`,
      },
      {
        t: "p",
        text: "Go 1.24 or newer. `npx pagerless connect` can add all of this to each `func main` your Dockerfiles run. Using Gin, Echo or Chi? See [Gin](/integrations/gin).",
      },
    ],
    faq: [
      {
        q: "Does it use OpenTelemetry?",
        a: "No. It is standard library only, with no dependencies. If you already export OpenTelemetry, you can also send that: see [OpenTelemetry](/docs/opentelemetry).",
      },
      {
        q: "Where is the source?",
        a: "[pkg.go.dev/github.com/lcbasu/pagerless-go](https://pkg.go.dev/github.com/lcbasu/pagerless-go), MIT licensed.",
      },
    ],
    related: ["/integrations/gin", "/integrations/aws-ecs", "/docs/check-ins"],
  },
  {
    slug: "python",
    name: "Python",
    eyebrow: "Integrations · Language",
    title: "Python app alerts with Pagerless (HTTP or OpenTelemetry)",
    description:
      "No Python SDK yet: send errors from Django, Flask or FastAPI to Pagerless with a small HTTP call or an OpenTelemetry Collector, and get called when it breaks.",
    lede: "No Python SDK yet. Two honest ways in today: a ten-line HTTP reporter, or OpenTelemetry through a Collector.",
    pager: ["WORKER: KEYERROR", "12 IN 5 MIN"],
    setup: [
      {
        t: "code",
        label: "report.py",
        lang: "python",
        code: `import os, time, uuid, traceback, requests

def report(exc: BaseException, service="api", route=None):
    requests.post(
        "${SITE.events}/v1/events",
        headers={"Authorization": f"Bearer {os.environ['PAGERLESS_KEY']}"},
        json={"events": [{
            "v": 1, "id": uuid.uuid4().hex, "type": "error",
            "ts": int(time.time() * 1000), "service": service, "route": route,
            "error": {"type": type(exc).__name__, "message": str(exc),
                      "stack": "".join(traceback.format_exception(exc))},
        }]},
        timeout=3,
    )`,
      },
      {
        t: "p",
        text: "Call `report(e)` from your framework's error handler (Django middleware, Flask `errorhandler`, FastAPI exception handler). Send a heartbeat from a timer with `POST /v1/heartbeat?service=api` so a dead app wakes you.",
      },
    ],
    catches: [
      "Whatever you report: exceptions with type, message and stack, grouped into problems by Pagerless.",
      "App silence, if you send heartbeats.",
      "AWS Lambda errors through [CloudWatch alarms](/integrations/aws-cloudwatch), with no code at all.",
    ],
    extra: [
      { t: "h2", text: "Or use OpenTelemetry" },
      {
        t: "p",
        text: "The Python OpenTelemetry exporter sends protobuf, and Pagerless accepts OTLP as JSON today, so run an [OpenTelemetry Collector](/docs/opentelemetry) with the `otlphttp` exporter set to `encoding: json`.",
      },
    ],
    faq: [
      {
        q: "Is a Python SDK coming?",
        a: "It is being built. Until it ships, the HTTP reporter above is the supported way and keeps working afterwards.",
      },
    ],
    related: ["/docs/events-api", "/docs/opentelemetry", "/integrations/aws-lambda"],
  },
  {
    slug: "curl",
    name: "HTTP and curl",
    eyebrow: "Integrations · Any language",
    title: "Send alerts to Pagerless with curl or any HTTP client",
    description:
      "Send errors, heartbeats and job check-ins to Pagerless from any language or shell script with a single HTTPS POST and a bearer key.",
    lede: "If it can make an HTTPS request, it can page you. The SDKs use the same API.",
    pager: ["BACKUP.SH FAILED", "EXIT CODE 2"],
    setup: [
      { t: "code", label: "An error", lang: "bash", code: CURL_EVENT },
      {
        t: "code",
        label: "A heartbeat (send every minute)",
        lang: "bash",
        code: `curl -X POST "${SITE.events}/v1/heartbeat?service=worker" -H "Authorization: Bearer $PAGERLESS_KEY"`,
      },
      {
        t: "code",
        label: "A job run",
        lang: "bash",
        code: `./backup.sh && curl -X POST ${SITE.events}/v1/checkins/nightly-backup -H "Authorization: Bearer $PAGERLESS_KEY"`,
      },
    ],
    catches: [
      "Errors you send, grouped into problems.",
      "Silence, when heartbeats stop for 5 minutes.",
      "Late, missed or failed scheduled jobs.",
    ],
    faq: [
      {
        q: "How do I make a custom event wake me?",
        a: 'Send `"type":"custom"` with `"severity":"wake"` and a `"title"`. Use `tell` for a message without a call.',
      },
    ],
    related: ["/docs/events-api", "/docs/check-ins", "/integrations/python"],
  },
  {
    slug: "opentelemetry",
    name: "OpenTelemetry",
    eyebrow: "Integrations · Standard",
    title: "OpenTelemetry alerting: OTLP logs and traces to Pagerless",
    description:
      "Turn OpenTelemetry logs and traces into on-call alerts. Pagerless accepts OTLP/HTTP JSON directly or through an OpenTelemetry Collector.",
    lede: "Errors in your OTLP logs and traces become Pagerless problems: grouped, explained and routed to the right person.",
    pager: ["SPAN EXCEPTION", "CHECKOUT-SVC"],
    setup: [
      {
        t: "code",
        lang: "bash",
        code: `OTEL_EXPORTER_OTLP_ENDPOINT=${SITE.events}/v1/otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/json
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer pl_live_..."`,
      },
      {
        t: "p",
        text: "Exporters that only speak protobuf: put a Collector in between. [Collector config](/docs/opentelemetry).",
      },
    ],
    catches: [
      "Log records with severity ERROR or higher.",
      "Spans with an `exception` event.",
      "SERVER spans that answered 5xx.",
    ],
    faq: [
      {
        q: "Does Pagerless store my traces?",
        a: "No. It reads them for errors and keeps at most 5 scrubbed samples per problem for 30 days.",
      },
    ],
    related: ["/docs/opentelemetry", "/integrations/python", "/docs/events-api"],
  },
  {
    slug: "browser",
    name: "Browser apps",
    eyebrow: "Integrations · Frontend",
    title: "Frontend error alerts for React, Vue and Svelte apps",
    description:
      "Catch uncaught errors and promise rejections in single-page apps built with React, Vue, Svelte, Solid or Preact, and get told when users hit them.",
    lede: "For dashboards and single-page apps: uncaught errors and promise rejections from the page, grouped by path.",
    pager: ["DASHBOARD: TYPEERROR", "/SETTINGS 40 USERS"],
    setup: [
      install,
      {
        t: "code",
        lang: "js",
        code: `import { init } from "pagerless/browser";

init({ key: import.meta.env.VITE_PAGERLESS_KEY, service: "dashboard" });`,
      },
    ],
    catches: [
      "Uncaught errors and unhandled promise rejections from `window`, with the page path as the route.",
      "Sent when the tab is hidden, so nothing is lost on close.",
      'Cross-origin "Script error." and browser-extension errors are ignored.',
    ],
    extra: [
      {
        t: "p",
        text: "No heartbeats (a closed tab is not an outage) and no deploy markers. Ingest keys are write-only, so a key in your bundle cannot read anything; use a separate key for the browser so you can revoke it on its own.",
      },
    ],
    faq: [
      {
        q: "Will a frontend error wake me at night?",
        a: "Not by itself. Browser errors are rarely floor signals, so they are usually tell or log. Server-side floors are what wake you.",
      },
    ],
    related: ["/integrations/vite", "/integrations/nextjs", "/docs/levels"],
  },
];

type Fw = {
  slug: string;
  name: string;
  lang: "node" | "go";
  title: string;
  description: string;
  lede: string;
  pager: [string, string];
  setup: Block[];
  catches: string[];
  notes?: Block[];
  faq: { q: string; a: string }[];
  related: string[];
};

const FWS: Fw[] = [
  {
    slug: "nextjs",
    name: "Next.js",
    lang: "node",
    title: "Next.js error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Next.js with one instrumentation file: server errors, 5xx bursts, failing Stripe calls and silence, plus one-tap rollback on Vercel.",
    lede: "One instrumentation file for the Node runtime, one wrapper for Edge route handlers.",
    pager: ["CHECKOUT 5XX BURST", "ROLL BACK VERCEL?"],
    setup: [
      install,
      {
        t: "code",
        label: "instrumentation.ts",
        lang: "ts",
        code: `export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("pagerless/auto");
}`,
      },
      { t: "p", text: "Edge runtime route handlers: wrap them." },
      {
        t: "code",
        label: "app/api/hello/route.ts",
        lang: "ts",
        code: `import { withPagerless } from "pagerless";

export const runtime = "edge";
export const GET = withPagerless(async () => Response.json({ ok: true }));`,
      },
      keyLine("in Vercel (`vercel env add PAGERLESS_KEY production`) or your host"),
    ],
    catches: NODE_CATCHES,
    notes: [
      {
        t: "p",
        text: "`npx pagerless connect` writes the instrumentation file for you when it finds `next` in package.json.",
      },
    ],
    faq: [
      {
        q: "Does it catch errors in React components?",
        a: "Server-side errors, yes. For errors in the browser, add [pagerless/browser](/integrations/browser) to a client component.",
      },
      {
        q: "Can Pagerless roll back a bad Next.js deploy?",
        a: "On Vercel and Netlify, yes: it rolls back to the previous deployment after your approval. See [Next.js on Vercel](/integrations/nextjs-vercel).",
      },
    ],
    related: ["/integrations/nextjs-vercel", "/integrations/vercel", "/integrations/browser"],
  },
  {
    slug: "express",
    name: "Express",
    lang: "node",
    title: "Express error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Express apps with one import: crashes, 5xx per route, failing payment and AI API calls, and a phone call when the app goes silent.",
    lede: "One import, first line. Routes are grouped by Express's own route pattern, so `/orders/:id` is one route, not thousands.",
    pager: ["POST /ORDERS 5XX", "12% OF REQUESTS"],
    setup: [
      install,
      {
        t: "code",
        lang: "js",
        code: `import "pagerless/auto"; // before express is imported
import express from "express";

const app = express();`,
      },
      keyLine("in your host's environment"),
    ],
    catches: NODE_CATCHES,
    faq: [
      {
        q: "Do I need error middleware?",
        a: "No. Errors that reach Express's default handler show up as 5xx for that route. Use `capture(err)` to add context to an error you handle yourself.",
      },
    ],
    related: ["/integrations/nodejs", "/integrations/railway", "/integrations/render"],
  },
  {
    slug: "fastify",
    name: "Fastify",
    lang: "node",
    title: "Fastify error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Fastify servers: one import catches crashes, 5xx per route and failing outbound calls, and wakes you when it matters.",
    lede: "One import before Fastify starts. Status and latency come from Node's HTTP diagnostics, so no plugin is needed.",
    pager: ["FASTIFY CRASH LOOP", "3 RESTARTS"],
    setup: [
      install,
      {
        t: "code",
        lang: "js",
        code: `import "pagerless/auto";
import Fastify from "fastify";`,
      },
      keyLine("in your host's environment"),
    ],
    catches: NODE_CATCHES,
    faq: [
      {
        q: "Is there a Fastify plugin?",
        a: "No plugin is needed: the SDK listens to Node's own HTTP diagnostics channels, which Fastify uses.",
      },
    ],
    related: ["/integrations/nodejs", "/integrations/fly-io", "/integrations/render"],
  },
  {
    slug: "hono",
    name: "Hono",
    lang: "node",
    title: "Hono error alerts on Node and Cloudflare Workers",
    description:
      "On-call alerting for Hono apps: wrap the app on Cloudflare Workers, or import pagerless/auto on Node. Errors, 5xx and silence, with rollback on Workers.",
    lede: "On Workers, wrap the app's fetch. On Node (@hono/node-server), one import.",
    pager: ["HONO API 5XX", "UNDO VERSION 3:02?"],
    setup: [
      install,
      {
        t: "code",
        label: "Cloudflare Workers",
        lang: "ts",
        code: `import { Hono } from "hono";
import { withPagerless } from "pagerless";

const app = new Hono();
app.get("/", (c) => c.text("ok"));

export default withPagerless({ fetch: app.fetch });`,
      },
      {
        t: "code",
        label: "Node",
        lang: "ts",
        code: `import "pagerless/auto";
import { serve } from "@hono/node-server";`,
      },
    ],
    catches: EDGE_CATCHES,
    faq: [
      {
        q: "Where does the key go on Workers?",
        a: "`npx wrangler secret put PAGERLESS_KEY`. The SDK reads it from the Worker's env.",
      },
    ],
    related: ["/integrations/cloudflare-workers", "/integrations/nodejs"],
  },
  {
    slug: "koa",
    name: "Koa",
    lang: "node",
    title: "Koa error alerts and on-call with Pagerless",
    description:
      "On-call alerting for Koa apps: one import catches crashes, 5xx per route, failing outbound calls and silence. Phone call only when it matters.",
    lede: "One import before Koa is loaded.",
    pager: ["KOA: TIMEOUTS", "PAYMENTS CALLS FAIL"],
    setup: [
      install,
      {
        t: "code",
        lang: "js",
        code: `import "pagerless/auto";
import Koa from "koa";`,
      },
      keyLine("in your host's environment"),
    ],
    catches: NODE_CATCHES,
    faq: [
      {
        q: "Are routes grouped?",
        a: 'By path as Node sees it. Report a pattern yourself with `capture(err, { route: "GET /users/:id" })` for finer grouping.',
      },
    ],
    related: ["/integrations/nodejs", "/integrations/express"],
  },
  {
    slug: "nestjs",
    name: "NestJS",
    lang: "node",
    title: "NestJS error alerts and on-call with Pagerless",
    description:
      "Add on-call alerting to a NestJS app with one import in main.ts: crashes, 5xx, failing outbound calls and silence, with a call when it matters.",
    lede: "One import at the top of `main.ts`.",
    pager: ["NEST API SILENT", "NO HEARTBEAT 5 MIN"],
    setup: [
      install,
      {
        t: "code",
        label: "main.ts",
        lang: "ts",
        code: `import "pagerless/auto";
import { NestFactory } from "@nestjs/core";`,
      },
      keyLine("in your host's environment"),
    ],
    catches: NODE_CATCHES,
    faq: [
      {
        q: "Exceptions caught by Nest filters?",
        a: "They become 5xx responses, which Pagerless counts per route. Call `capture(err)` inside a filter to keep the stack.",
      },
    ],
    related: ["/integrations/nodejs", "/integrations/aws-ecs"],
  },
  {
    slug: "remix",
    name: "Remix and React Router",
    lang: "node",
    title: "Remix and React Router error alerts with Pagerless",
    description:
      "On-call alerting for Remix and React Router apps, including Shopify apps: one import in the server entry catches errors, 5xx and failing calls.",
    lede: "One import in the server entry. Shopify apps built on the Remix or React Router template work the same way.",
    pager: ["SHOP APP 5XX", "WEBHOOKS FAILING"],
    setup: [
      install,
      { t: "code", label: "app/entry.server.tsx", lang: "ts", code: `import "pagerless/auto";` },
      keyLine("in your host's environment"),
    ],
    catches: NODE_CATCHES,
    faq: [
      {
        q: "Does connect recognise Shopify apps?",
        a: "Yes. When it finds `@shopify/shopify-app-*` it labels the service a Shopify app and makes the same change.",
      },
    ],
    related: ["/solutions/shopify-apps", "/integrations/nodejs"],
  },
  {
    slug: "vite",
    name: "Vite (React, Vue, Svelte)",
    lang: "node",
    title: "Vite app error alerts: React, Vue, Svelte, Solid",
    description:
      "Catch frontend errors in Vite single-page apps built with React, Vue, Svelte, Solid or Preact and route them to the right person with Pagerless.",
    lede: "For single-page apps built with Vite. The key comes from `VITE_PAGERLESS_KEY`.",
    pager: ["SPA: CHUNK LOAD ERR", "AFTER 4:10 DEPLOY"],
    setup: [
      install,
      {
        t: "code",
        label: "src/main.ts",
        lang: "ts",
        code: `import { init } from "pagerless/browser";

init({ key: import.meta.env.VITE_PAGERLESS_KEY, service: "web" });`,
      },
    ],
    catches: ["Uncaught errors and unhandled rejections in the page, grouped by path.", "Sent when the tab is hidden."],
    faq: [
      {
        q: "Is it safe to ship the key?",
        a: "Yes. Ingest keys can only send events. Use a separate key for the browser so you can revoke it alone.",
      },
    ],
    related: ["/integrations/browser", "/integrations/netlify", "/integrations/cloudflare-pages"],
  },
  {
    slug: "gin",
    name: "Gin, Echo and Chi",
    lang: "go",
    title: "Gin, Echo and Chi error alerts with Pagerless (Go)",
    description:
      "On-call alerting for Go web frameworks: report panics from Gin, Echo or Chi recovery hooks and wrap the router for status and latency.",
    lede: "Framework recoverers catch panics before net/http middleware sees them, so report from their hook and wrap the router.",
    pager: ["GIN: NIL POINTER", "GET /ORDERS/:ID"],
    setup: [
      {
        t: "code",
        label: "Gin",
        lang: "go",
        code: `r := gin.New()
r.Use(gin.Logger(), gin.CustomRecovery(func(c *gin.Context, v any) {
	pagerless.Recovered(v, c.Request, c.FullPath())
	c.AbortWithStatus(http.StatusInternalServerError)
}))
r.GET("/orders/:id", getOrder)
http.ListenAndServe(":8080", pagerless.Middleware(r))`,
      },
    ],
    catches: [
      "Panics with the stack starting at the panic, so the same panic groups as one problem.",
      "Status and latency per request.",
      "Heartbeat and deploy marker.",
    ],
    notes: [
      { t: "p", text: "Echo and Chi: call `pagerless.Recovered(v, r, route)` from their recovery hook the same way." },
    ],
    faq: [
      { q: "Is there a Fiber adapter?", a: "No. Fiber does not use net/http; report errors with `pagerless.Capture`." },
    ],
    related: ["/integrations/go", "/integrations/google-cloud-run"],
  },
];

type Host = {
  slug: string;
  name: string;
  kind: "host" | "data" | "builder";
  undo?: string;
  restart?: string;
  scale?: string;
  /** Pagerless hears about deploys from the host. */
  events?: boolean;
  access: string;
  keyHow: string;
  runtime: string;
  guided?: string[];
  extra?: Block[];
  pager: [string, string];
  tone?: Tone;
};

const HOSTS: Host[] = [
  {
    slug: "vercel",
    name: "Vercel",
    kind: "host",
    undo: "Rolls back to the previous deployment",
    restart: "Redeploys the live deployment",
    events: true,
    access: "a Vercel access token",
    keyHow: "`vercel env add PAGERLESS_KEY production`",
    runtime: "Next.js and Node functions use `pagerless/auto`; Edge functions use `withPagerless`.",
    pager: ["VERCEL: 5XX AT 3:08", "ROLL BACK? [YES]"],
    tone: "red",
  },
  {
    slug: "netlify",
    name: "Netlify",
    kind: "host",
    undo: "Restores the previous deploy",
    restart: "Rebuilds",
    events: true,
    access: "a Netlify personal access token",
    keyHow: "`netlify env:set PAGERLESS_KEY pl_live_...`",
    runtime:
      'Netlify Functions run Node: `import "pagerless/auto"`. Static sites: [pagerless/browser](/integrations/browser).',
    pager: ["NETLIFY DEPLOY BAD", "RESTORE 2:40 DEPLOY?"],
  },
  {
    slug: "cloudflare-workers",
    name: "Cloudflare Workers",
    kind: "host",
    undo: "Deploys the previous Worker version",
    access: "a Cloudflare API token with Workers Scripts edit (connect opens the token page prefilled)",
    keyHow: "`npx wrangler secret put PAGERLESS_KEY`",
    runtime: "Wrap the default export with `withPagerless`; cron triggers become job check-ins.",
    pager: ["WORKER THROWING", "UNDO VERSION 3:02?"],
    tone: "red",
    extra: [
      {
        t: "code",
        lang: "js",
        code: `import { withPagerless } from "pagerless";

export default withPagerless({
  async fetch(request, env, ctx) {
    return new Response("ok");
  },
  async scheduled(event, env, ctx) {
    await nightly(env);
  },
});`,
      },
    ],
  },
  {
    slug: "cloudflare-pages",
    name: "Cloudflare Pages",
    kind: "host",
    undo: "Rolls back to the previous Pages deployment",
    access: "a Cloudflare API token with Pages edit",
    keyHow: "`npx wrangler pages secret put PAGERLESS_KEY`",
    runtime: "Pages Functions: one middleware file.",
    pager: ["PAGES FUNCTION 500", "ROLL BACK DEPLOY?"],
    extra: [
      {
        t: "code",
        label: "functions/_middleware.js",
        lang: "js",
        code: `import { withPagerless } from "pagerless";

export const onRequest = withPagerless((context) => context.next());`,
      },
    ],
  },
  {
    slug: "railway",
    name: "Railway",
    kind: "host",
    undo: "Rolls back to the previous deployment",
    restart: "Restarts the deployment",
    scale: "Adds replicas",
    events: true,
    access: "a Railway API token",
    keyHow: '`railway variables --set "PAGERLESS_KEY=pl_live_..."`',
    runtime:
      'Node: `import "pagerless/auto"`. Go: `pagerless.Middleware`. The service name and release are read from Railway\'s variables.',
    pager: ["RAILWAY API DOWN", "RESTART? [YES]"],
    tone: "red",
  },
  {
    slug: "render",
    name: "Render",
    kind: "host",
    undo: "Rolls back to the previous deploy",
    restart: "Restarts the service",
    scale: "Changes instance count or autoscaling",
    events: true,
    access: "a Render API key",
    keyHow: "the service's Environment tab",
    runtime:
      'Node: `import "pagerless/auto"`. Go: `pagerless.Middleware`. `RENDER_SERVICE_NAME` and `RENDER_GIT_COMMIT` are read automatically.',
    pager: ["RENDER: OOM RESTARTS", "ADD 1 INSTANCE?"],
    tone: "amber",
  },
  {
    slug: "fly-io",
    name: "Fly.io",
    kind: "host",
    undo: "Moves Machines back to the previous image",
    restart: "Restarts Machines",
    scale: "Clones or stops Machines",
    access: "a Fly deploy token",
    keyHow: "`fly secrets set PAGERLESS_KEY=pl_live_...`",
    runtime: "Node or Go SDK. `FLY_APP_NAME` and `FLY_IMAGE_REF` are read automatically.",
    pager: ["FLY: CRASH LOOP", "UNDO 1:15 IMAGE?"],
    tone: "red",
  },
  {
    slug: "heroku",
    name: "Heroku",
    kind: "host",
    undo: "Rolls back to the previous release",
    restart: "Restarts dynos",
    scale: "Changes the dyno formation",
    events: true,
    access: "a Heroku API key",
    keyHow: "`heroku config:set PAGERLESS_KEY=pl_live_...`",
    runtime: "Node or Go SDK. The app name and release come from Heroku's dyno metadata.",
    pager: ["HEROKU H12 TIMEOUTS", "ADD 1 DYNO?"],
    tone: "amber",
  },
  {
    slug: "digitalocean",
    name: "DigitalOcean App Platform",
    kind: "host",
    undo: "Rolls back to the previous deployment (pins the app)",
    restart: "Restarts the app",
    scale: "Changes instance count",
    access: "a DigitalOcean API token",
    keyHow: "the app's environment variables in the control panel",
    runtime: "Node or Go SDK.",
    pager: ["DO APP 5XX BURST", "ROLL BACK? [YES]"],
  },
  {
    slug: "koyeb",
    name: "Koyeb",
    kind: "host",
    undo: "Redeploys the previous commit or definition",
    restart: "Redeploys",
    scale: "Changes scaling",
    access: "a Koyeb API token",
    keyHow: "the service's environment settings",
    runtime: "Node or Go SDK.",
    pager: ["KOYEB SERVICE 502", "REDEPLOY PREVIOUS?"],
  },
  {
    slug: "northflank",
    name: "Northflank",
    kind: "host",
    undo: "Rolls back the service",
    restart: "Restarts",
    scale: "Changes instances",
    events: true,
    access: "a Northflank API token",
    keyHow: "the service's runtime variables",
    runtime: "Node or Go SDK.",
    pager: ["NORTHFLANK 5XX", "ROLL BACK? [YES]"],
  },
  {
    slug: "coolify",
    name: "Coolify",
    kind: "host",
    undo: "Rolls back to the previous image (Coolify v4.3 or newer)",
    restart: "Restarts",
    events: true,
    access: "a team API token and your Coolify URL",
    keyHow: "the application's environment variables",
    runtime: "Node or Go SDK.",
    pager: ["COOLIFY APP DOWN", "RESTART? [YES]"],
    tone: "red",
  },
  {
    slug: "aws-ecs",
    name: "AWS ECS",
    kind: "host",
    undo: "Deploys the previous task definition",
    restart: "Forces a new deployment",
    scale: "Changes desired count",
    events: true,
    access: "an IAM role you create with a CloudFormation link, with an external ID",
    keyHow: "SSM Parameter Store: connect writes `pagerless.tf` so ECS reads `/pagerless/<app>/key`",
    runtime: "Node or Go SDK in the container.",
    pager: ["ECS: TASKS FAILING", "UNDO TASK DEF 41?"],
    tone: "red",
  },
  {
    slug: "aws-lambda",
    name: "AWS Lambda",
    kind: "host",
    undo: "Points the alias at the previous version",
    scale: "Changes reserved concurrency",
    events: true,
    access: "an IAM role with an external ID",
    keyHow: "the function's environment variables",
    runtime:
      'Node functions: `import "pagerless/auto"`. Any runtime, including Python: [CloudWatch alarms over SNS](/integrations/aws-cloudwatch).',
    pager: ["LAMBDA ERRORS ALARM", "UNDO ALIAS TO V12?"],
    tone: "red",
  },
  {
    slug: "aws-amplify",
    name: "AWS Amplify",
    kind: "host",
    undo: "Re-runs the last good build",
    events: true,
    access: "an IAM role with an external ID",
    keyHow: "Amplify environment variables",
    runtime: "Node SSR: `pagerless/auto`. Static: `pagerless/browser`.",
    pager: ["AMPLIFY BUILD BAD", "RE-RUN LAST GOOD?"],
  },
  {
    slug: "google-cloud-run",
    name: "Google Cloud Run",
    kind: "host",
    undo: "Sends traffic to the previous revision",
    restart: "Creates a new revision",
    scale: "Changes max instances",
    events: true,
    access: "Google OAuth or an IAM service account",
    keyHow: "`gcloud run services update SERVICE --update-env-vars PAGERLESS_KEY=pl_live_...`",
    runtime: "Node or Go SDK. `K_SERVICE` and `K_REVISION` are read automatically.",
    pager: ["CLOUD RUN 5XX", "TRAFFIC TO REV 17?"],
    tone: "red",
  },
  {
    slug: "firebase-hosting",
    name: "Firebase Hosting",
    kind: "host",
    undo: "Releases the previous version",
    events: true,
    access: "Google OAuth or an IAM service account",
    keyHow: "your functions' environment",
    runtime: "Static sites: `pagerless/browser`. Cloud Functions on Node: `pagerless/auto`.",
    pager: ["FIREBASE SITE BROKEN", "RELEASE PREVIOUS?"],
  },
  {
    slug: "azure-app-service",
    name: "Azure App Service",
    kind: "host",
    undo: "Swaps deployment slots back",
    restart: "Restarts the app",
    scale: "Changes plan capacity",
    events: true,
    access: "an Entra app with an RBAC role",
    keyHow: "`az webapp config appsettings set --name APP --resource-group RG --settings PAGERLESS_KEY=pl_live_...`",
    runtime: "Node or Go SDK.",
    pager: ["AZURE APP 5XX", "SWAP SLOT BACK?"],
    tone: "red",
  },
  {
    slug: "azure-container-apps",
    name: "Azure Container Apps",
    kind: "host",
    undo: "Moves to the previous revision",
    restart: "Restarts revisions",
    scale: "Changes min and max replicas",
    events: true,
    access: "an Entra app with an RBAC role",
    keyHow: "`az containerapp update -n APP -g RG --set-env-vars PAGERLESS_KEY=pl_live_...`",
    runtime: "Node or Go SDK.",
    pager: ["CONTAINER APP DOWN", "PREVIOUS REVISION?"],
    tone: "red",
  },
  {
    slug: "hugging-face-spaces",
    name: "Hugging Face Spaces",
    kind: "host",
    restart: "Restarts the Space",
    scale: "Moves to larger hardware",
    events: true,
    access: "a Hugging Face token",
    keyHow: "the Space's secrets",
    runtime: "Node Spaces: `pagerless/auto`. Others: the [events API](/docs/events-api).",
    pager: ["SPACE OUT OF MEMORY", "UPGRADE HARDWARE?"],
    tone: "amber",
  },
  {
    slug: "appwrite",
    name: "Appwrite",
    kind: "host",
    undo: "Activates the previous deployment",
    restart: "Redeploys",
    scale: "Moves to a larger spec",
    events: true,
    access: "an Appwrite API key with functions and sites scopes",
    keyHow: "the function's variables",
    runtime: "Node functions: `pagerless/auto`.",
    pager: ["APPWRITE FN FAILING", "PREVIOUS DEPLOY?"],
  },
  {
    slug: "supabase",
    name: "Supabase",
    kind: "data",
    restart: "Restarts the project",
    scale: "Adds compute (a billed add-on, so it always asks)",
    access: "a Supabase access token",
    keyHow: "where your app runs",
    runtime:
      "Your app's calls to Supabase are tagged by name, so a failing database shows up as Supabase failing, not as a mystery 500.",
    extra: [
      {
        t: "p",
        text: "Pagerless never undoes anything on a database host: going back in time on live data is not a safe one-tap action.",
      },
    ],
    pager: ["SUPABASE TIMEOUTS", "RESTART PROJECT?"],
    tone: "amber",
  },
  {
    slug: "neon",
    name: "Neon",
    kind: "data",
    undo: "Restores a branch to a snapshot or a point in time",
    restart: "Restarts the compute endpoint",
    scale: "Raises autoscaling compute",
    access: "a Neon API key",
    keyHow: "where your app runs",
    runtime: "Calls to Neon are tagged by name in the Node SDK.",
    extra: [{ t: "p", text: "A point-in-time restore changes data, so it always waits for your passkey approval." }],
    pager: ["NEON: CONN ERRORS", "RESTART ENDPOINT?"],
    tone: "amber",
  },
  {
    slug: "convex",
    name: "Convex",
    kind: "data",
    events: true,
    access: "Convex OAuth",
    keyHow: "where your frontend or server runs",
    runtime: "Pagerless can pause and unpause a Convex deployment as a kill switch when something is running away.",
    pager: ["CONVEX FN STORM", "PAUSE DEPLOYMENT?"],
    tone: "amber",
  },
  {
    slug: "lovable",
    name: "Lovable",
    kind: "builder",
    access: "Lovable OAuth (publish only)",
    keyHow: "your project's secrets, or the browser key for the frontend",
    runtime:
      'Ask Lovable to "add Pagerless" and paste the setup line, or use [pagerless/browser](/integrations/browser).',
    guided: [
      "Open History in your project.",
      "Find the version from just before the problem and click Revert.",
      "Publish, then Update, so the live site gets it.",
      "Pagerless checks that the errors stop.",
    ],
    extra: [{ t: "p", text: "Revert brings back code only; your database data stays as it is." }],
    pager: ["LOVABLE SITE ERRORS", "REVERT IN HISTORY"],
    tone: "amber",
  },
  {
    slug: "replit",
    name: "Replit",
    kind: "builder",
    access: "none (guided steps)",
    keyHow: "Replit Secrets",
    runtime: 'Node: `import "pagerless/auto"`. Python: the [HTTP reporter](/integrations/python).',
    guided: [
      "Open the Deployments tab.",
      "Pick the deployment from before the problem and roll back to it.",
      "Pagerless checks that the errors stop.",
    ],
    pager: ["REPLIT APP DOWN", "ROLL BACK DEPLOY"],
    tone: "red",
  },
  {
    slug: "bolt",
    name: "Bolt",
    kind: "builder",
    access: "none (guided steps)",
    keyHow: "your host's environment (Bolt apps usually deploy to Netlify)",
    runtime: "Ask Bolt to add Pagerless, or add [pagerless/browser](/integrations/browser).",
    guided: [
      "Open View history in your Bolt project.",
      "Restore the version from before the problem.",
      "Deploy again.",
      "Pagerless checks that the errors stop.",
    ],
    pager: ["BOLT APP ERRORS", "RESTORE VERSION"],
    tone: "amber",
  },
  {
    slug: "expo",
    name: "Expo (EAS Update)",
    kind: "builder",
    access: "an Expo token (guided fix only)",
    keyHow: "your server's environment",
    runtime: "Watch the API your app calls with the Node or Go SDK.",
    guided: [
      "Run `eas update:rollback`.",
      "Choose the earlier update, or the build's embedded update.",
      "Pagerless checks that the errors stop.",
    ],
    pager: ["APP API FAILING", "EAS ROLLBACK?"],
    tone: "amber",
  },
];

type Source = {
  slug: string;
  name: string;
  title: string;
  description: string;
  lede: string;
  pager: [string, string];
  blocks: Block[];
  related: string[];
};

const SOURCES: Source[] = [
  {
    slug: "aws-cloudwatch",
    name: "AWS CloudWatch alarms",
    title: "AWS CloudWatch alarms to phone calls with Pagerless",
    description:
      "Send CloudWatch alarms to Pagerless through SNS: ALARM opens a problem and can wake you, OK closes it. Choose loudness per alarm name with simple globs.",
    lede: "Subscribe your SNS topic to Pagerless. ALARM opens a problem, OK closes it, and alarm-name rules decide who gets woken.",
    pager: ["RDS CPU ALARM", "ORDERS-DB 98%"],
    related: ["/integrations/aws-eventbridge", "/integrations/terraform-aws", "/solutions/aws"],
    blocks: [
      { t: "h2", text: "Set up" },
      {
        t: "code",
        label: "Subscribe a topic",
        lang: "bash",
        code: `aws sns subscribe \\
  --topic-arn arn:aws:sns:us-east-1:123456789012:alarms \\
  --protocol https \\
  --notification-endpoint "https://pagerless:$PAGERLESS_KEY@events.pagerless.dev/v1/aws/sns?wake=prod-*&log=*-dev"`,
      },
      {
        t: "p",
        text: "Pagerless confirms the subscription itself. Leave raw message delivery off. Every message's AWS signature is checked; unsigned or altered ones are refused.",
      },
      { t: "h2", text: "Loudness rules" },
      {
        t: "table",
        caption: "Query parameters on the subscription URL",
        head: ["Parameter", "Meaning"],
        rows: [
          ["`level=`", "Default for every alarm: `wake`, `tell` (default) or `log`. `page` means wake."],
          [
            "`wake=`, `tell=`, `log=`",
            "Comma-separated alarm-name globs (`*` matches anything, case-insensitive). The loudest match wins.",
          ],
          ["`service=`, `env=`", "Override the service and environment Pagerless shows."],
        ],
      },
      { t: "h2", text: "What maps to what" },
      {
        t: "ul",
        items: [
          "`ALARM` opens a problem at the matched level.",
          "`OK` closes it.",
          "`INSUFFICIENT_DATA` is ignored.",
          "The same alarm always groups as the same problem, whether it arrives as an SNS alarm action or an EventBridge state change.",
        ],
      },
      {
        t: "p",
        text: "Using Terraform? `npx pagerless connect` writes the `aws_sns_topic_subscription` for each topic. See [Terraform on AWS](/integrations/terraform-aws).",
      },
    ],
  },
  {
    slug: "aws-eventbridge",
    name: "AWS EventBridge",
    title: "AWS EventBridge events to Pagerless alerts",
    description:
      "Route EventBridge events, including CloudWatch alarm state changes, to Pagerless through SNS, grouped by detail type and source.",
    lede: "Send EventBridge events through an SNS topic subscribed to Pagerless. Alarm state changes group with the same alarm's SNS actions.",
    pager: ["ECS TASK STOPPED", "ESSENTIAL EXITED"],
    related: ["/integrations/aws-cloudwatch", "/integrations/aws-ecs"],
    blocks: [
      {
        t: "steps",
        name: "Send EventBridge events to Pagerless",
        items: [
          {
            title: "Subscribe a topic",
            text: "Subscribe an SNS topic to Pagerless as in [CloudWatch alarms](/integrations/aws-cloudwatch).",
          },
          {
            title: "Add a rule",
            text: "Create an EventBridge rule for the events you care about with that topic as the target.",
          },
          { title: "Set loudness", text: "Use `level=` and the name globs on the subscription URL." },
        ],
      },
      {
        t: "p",
        text: '"CloudWatch Alarm State Change" events are treated exactly like alarm actions. Other events are grouped by detail type and source.',
      },
    ],
  },
  {
    slug: "terraform-aws",
    name: "Terraform on AWS",
    title: "Terraform on AWS: Pagerless setup with one command",
    description:
      "npx pagerless connect reads your Terraform (SNS topics, CloudWatch alarms, ECS, Lambda, schedulers) and writes pagerless.tf with the subscriptions and keys.",
    lede: "If your AWS lives in Terraform, connect reads it and writes one file, `pagerless.tf`, for you to apply.",
    pager: ["PAGERLESS.TF READY", "TERRAFORM APPLY"],
    related: ["/docs/connect", "/integrations/aws-cloudwatch", "/integrations/aws-ecs"],
    blocks: [
      { t: "h2", text: "What it reads" },
      {
        t: "ul",
        items: [
          "`aws_sns_topic` and `aws_cloudwatch_metric_alarm` (counting `count` and `for_each`)",
          "`aws_scheduler_schedule` and `aws_cloudwatch_event_rule` with a `schedule_expression`",
          "`aws_ecs_task_definition` and `aws_ecs_service`",
          "`aws_lambda_function`, including Python runtimes",
        ],
      },
      { t: "h2", text: "What it writes" },
      {
        t: "ul",
        items: [
          "An `aws_sns_topic_subscription` per topic, pointed at Pagerless.",
          'A `data "aws_ssm_parameter"` for `/pagerless/<app>/key`, the ECS container secret, and an IAM policy allowing `ssm:GetParameters` on it.',
          "A check-in line for each scheduled job.",
        ],
      },
      {
        t: "code",
        lang: "bash",
        code: `npx pagerless connect
terraform apply`,
      },
    ],
  },
  {
    slug: "temporal",
    name: "Temporal schedules",
    title: "Monitor Temporal schedules with Pagerless check-ins",
    description:
      "Know when a Temporal schedule misses a run or a workflow fails: add a Pagerless check-in to the workflow with the Go SDK.",
    lede: "connect finds `ScheduleOptions` with cron expressions or intervals and suggests one check-in line per schedule.",
    pager: ["TEMPORAL SYNC LATE", "MISSED 02:00 RUN"],
    related: ["/docs/check-ins", "/integrations/go"],
    blocks: [
      {
        t: "code",
        lang: "go",
        code: `pagerless.CheckIn(ctx, "nightly-sync", pagerless.WithSchedule(pagerless.Schedule{Cron: "0 2 * * *"}))`,
      },
      {
        t: "p",
        text: "Intervals (`Every:`) become `expectEverySeconds`. A failed run: `pagerless.CheckIn(ctx, slug, pagerless.Failed(err))`.",
      },
    ],
  },
];

/** Framework × host pages, only where the setup really differs from the parts. */
const COMBOS: Page[] = [
  {
    path: "/integrations/nextjs-vercel",
    family: "integrations",
    title: "Next.js on Vercel: alerts and one-tap rollback",
    description:
      "Pagerless for Next.js on Vercel: the instrumentation file, Edge route handlers, the key in Vercel env, and rolling back a bad deployment with one tap.",
    h1: "Next.js on Vercel",
    eyebrow: "Integrations · Framework × host",
    lede: "The most common stack for apps built with AI, and the one where Pagerless can do the most: catch it, explain it, roll it back.",
    pager: { lines: ["CHECKOUT 5XX BURST", "ROLL BACK VERCEL?"], tone: "red" },
    updated: U,
    related: ["/integrations/nextjs", "/integrations/vercel", "/solutions/saas-on-vercel-supabase"],
    blocks: [
      {
        t: "steps",
        name: "Add Pagerless to Next.js on Vercel",
        items: [
          { title: "Install", text: "In your Next.js project:", code: "npm i pagerless" },
          {
            title: "Add the instrumentation file",
            text: "Node runtime code is covered by this one file.",
            code: `// instrumentation.ts
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("pagerless/auto");
}`,
          },
          {
            title: "Wrap Edge route handlers",
            text: 'Only routes with `export const runtime = "edge"` need it.',
            code: "export const GET = withPagerless(handler);",
          },
          {
            title: "Add the key",
            text: "Set it for production only, so previews stay quiet.",
            code: "vercel env add PAGERLESS_KEY production",
          },
          {
            title: "Allow rollback",
            text: "In the Pagerless app, connect Vercel with an access token. Rolling back then takes one approval.",
          },
        ],
      },
      { t: "p", text: "Or run `npx pagerless connect` and it does steps 1, 2 and 4." },
      { t: "h2", text: "What Pagerless reads from Vercel" },
      {
        t: "p",
        text: "`VERCEL_ENV` and `VERCEL_GIT_COMMIT_SHA` become the environment and release, so a spike right after a deploy is tied to that deploy. Vercel's deploy webhooks, signed with your secret, are accepted too.",
      },
    ],
  },
  {
    path: "/integrations/hono-cloudflare-workers",
    family: "integrations",
    title: "Hono on Cloudflare Workers: alerts and version undo",
    description:
      "Pagerless for Hono on Cloudflare Workers: wrap app.fetch with withPagerless, store the key with wrangler, and undo a bad Worker version with one tap.",
    h1: "Hono on Cloudflare Workers",
    eyebrow: "Integrations · Framework × host",
    lede: "Hono runs on Workers through `app.fetch`, so wrap that. Cron triggers become job check-ins.",
    pager: { lines: ["HONO WORKER THROWS", "UNDO VERSION 3:02?"], tone: "red" },
    updated: U,
    related: ["/integrations/hono", "/integrations/cloudflare-workers"],
    blocks: [
      {
        t: "code",
        label: "src/index.ts",
        lang: "ts",
        code: `import { Hono } from "hono";
import { withPagerless } from "pagerless";

const app = new Hono();
app.get("/", (c) => c.text("ok"));

export default withPagerless({ fetch: app.fetch });`,
      },
      { t: "code", lang: "bash", code: "npx wrangler secret put PAGERLESS_KEY" },
      {
        t: "p",
        text: "To allow undo, create a Cloudflare API token with Workers Scripts edit and paste it into Pagerless. Undo deploys the previous Worker version.",
      },
    ],
  },
];

function capabilityTable(h: Host): Block {
  return {
    t: "table",
    caption: `What Pagerless can do on ${h.name}`,
    head: ["Fix", `On ${h.name}`],
    rows: [
      ["Undo the update", h.undo ?? (h.guided ? "Guided steps (below)" : "Not available")],
      ["Restart", h.restart ?? (h.guided ? "Guided steps" : "Not available")],
      ["Add capacity", h.scale ?? "Not available"],
      ["Deploy events", h.events ? "Yes: errors right after a deploy are tied to it" : "From the SDK's deploy marker"],
      ["Access it needs", h.access],
    ],
  };
}

function hostPage(h: Host): Page {
  const fixes = [h.undo && "undo", h.restart && "restart", h.scale && "add capacity"].filter(Boolean) as string[];
  const what = h.guided ? "step-by-step undo" : fixes.length ? `one-tap ${fixes.join(" or ")}` : "alerts";
  const kindWord = { host: "Host", data: "Database", builder: "AI app builder" }[h.kind];
  const blocks: Block[] = [
    { t: "h2", text: "Set up" },
    { t: "p", text: h.runtime },
    ...(h.extra?.filter((b) => b.t === "code") ?? []),
    {
      t: "p",
      text: `Store the key with ${h.keyHow}. Or run \`${SITE.connect}\` and it finds your services and places the key for you.`,
    },
    { t: "h2", text: `Fixes on ${h.name}` },
    capabilityTable(h),
    ...(h.extra?.filter((b) => b.t !== "code") ?? []),
  ];
  if (h.guided)
    blocks.push(
      { t: "h2", text: "Guided undo" },
      {
        t: "p",
        text: `${h.name} has no API to undo a release, so the problem page shows these steps, plus a prompt you can paste into the AI tool you built with:`,
      },
      { t: "ol", items: h.guided },
    );
  blocks.push({
    t: "faq",
    items: [
      {
        q: `Can Pagerless roll back ${h.name} automatically?`,
        a: h.undo
          ? `Yes, if your rules set undo to alone. By default it asks first, and approving an undo needs your passkey (Face ID or Touch ID). It then ${h.undo.charAt(0).toLowerCase()}${h.undo.slice(1)}.`
          : h.guided
            ? `No. ${h.name} has no API for it, so Pagerless shows the exact steps and checks that the errors stop after you follow them.`
            : `Not on ${h.name}. It alerts you and, where available, restarts or adds capacity.`,
      },
      {
        q: `Does Pagerless need admin access to ${h.name}?`,
        a: `It needs ${h.access}. It is stored encrypted and used only for the fixes listed above. You can skip it: alerts work without it.`,
      },
    ],
  });
  return {
    path: `/integrations/${h.slug}`,
    family: "integrations",
    title: clampTitle(
      `${h.name} alerts and one-tap ${h.undo ? "rollback" : h.restart ? "restart" : "fixes"} | Pagerless`,
      `${h.name} on-call alerts | Pagerless`,
    ),
    description: clampDesc(
      `On-call alerts for apps on ${h.name}: Pagerless catches errors and silence, explains what broke and offers ${what} on ${h.name}.`,
    ),
    h1: `Pagerless for ${h.name}`,
    eyebrow: `Integrations · ${kindWord}`,
    lede: h.undo
      ? `Woken only when it matters, and one tap undoes a bad ${h.kind === "data" ? "change" : "deploy"}: Pagerless ${h.undo.charAt(0).toLowerCase()}${h.undo.slice(1)}.`
      : h.guided
        ? `Know the moment your ${h.name} app breaks, with the exact steps to put it back.`
        : `Know when ${h.name} is the problem, and ${fixes.length ? fixes.join(" or ") : "act"} with one tap.`,
    pager: { lines: h.pager, tone: h.tone ?? "red" },
    updated: U,
    summary: `${h.name}: ${what}.`,
    related:
      h.kind === "builder"
        ? ["/solutions/vibe-coded-apps", "/integrations/browser", "/docs/quickstart"]
        : ["/docs/fixes-and-approvals", "/integrations/nodejs", "/integrations/go"],
    blocks,
  };
}

function clampTitle(t: string, fallback: string): string {
  return t.length <= 60 ? t : fallback.length <= 60 ? fallback : fallback.slice(0, 60);
}
function clampDesc(d: string): string {
  return d.length <= 160 ? d : `${d.slice(0, 157).replace(/\s+\S*$/, "")}…`;
}

function langPage(l: Lang): Page {
  return {
    path: `/integrations/${l.slug}`,
    family: "integrations",
    title: l.title,
    description: l.description,
    h1: `Pagerless for ${l.name}`,
    eyebrow: l.eyebrow,
    lede: l.lede,
    pager: { lines: l.pager, tone: "red" },
    updated: U,
    summary: l.lede,
    related: l.related,
    blocks: [
      { t: "h2", text: "Set up" },
      ...l.setup,
      { t: "h2", text: "What it catches" },
      { t: "ul", items: l.catches },
      ...(l.extra ?? []),
      { t: "faq", items: l.faq },
    ],
  };
}

function fwPage(f: Fw): Page {
  return {
    path: `/integrations/${f.slug}`,
    family: "integrations",
    title: f.title,
    description: f.description,
    h1: `Pagerless for ${f.name}`,
    eyebrow: `Integrations · ${f.lang === "go" ? "Go framework" : "Framework"}`,
    lede: f.lede,
    pager: { lines: f.pager, tone: "red" },
    updated: U,
    summary: f.lede,
    related: f.related,
    blocks: [
      { t: "h2", text: "Set up" },
      ...f.setup,
      ...(f.notes ?? []),
      { t: "h2", text: "What it catches" },
      { t: "ul", items: f.catches },
      { t: "faq", items: f.faq },
    ],
  };
}

function sourcePage(s: Source): Page {
  return {
    path: `/integrations/${s.slug}`,
    family: "integrations",
    title: s.title,
    description: s.description,
    h1: s.name,
    eyebrow: "Integrations · Alert source",
    lede: s.lede,
    pager: { lines: s.pager, tone: "amber" },
    updated: U,
    summary: s.lede,
    related: s.related,
    blocks: s.blocks,
  };
}

const CHANNELS: Page[] = [
  {
    path: "/integrations/twilio",
    family: "integrations",
    title: "Twilio phone call alerts for your app with Pagerless",
    description:
      "Pagerless places on-call phone calls through your own Twilio account, at Twilio's price with no markup. Press 1 to acknowledge.",
    h1: "Phone calls through your Twilio",
    eyebrow: "Integrations · Alert channel",
    lede: "Wake alerts call you after 5 minutes without a tap. Calls go through your Twilio account, so you pay Twilio and nothing more.",
    pager: { lines: ["CALLING +1 *** 0142", "PRESS 1 TO ACK"], tone: "red" },
    updated: U,
    related: ["/docs/alert-channels", "/answers/get-a-phone-call-when-app-is-down", "/pricing"],
    blocks: [
      {
        t: "steps",
        name: "Set up phone calls",
        items: [
          { title: "Get a Twilio number", text: "Any voice-capable number in your Twilio account." },
          {
            title: "Add it to Pagerless",
            text: "Paste your Account SID, auth token and the number in Alerts. They are stored encrypted.",
          },
          { title: "Add your phone", text: "Each person adds their own number. Pagerless sends a test call." },
        ],
      },
      {
        t: "p",
        text: "The call reads a fixed sentence about the problem (never AI-written text) and asks you to press 1. Pressing 1 acknowledges, like tapping I'm on it.",
      },
      {
        t: "faq",
        items: [
          {
            q: "Why not include calls in the price?",
            a: "Call prices vary a lot by country. Using your own account means you see the exact cost and we never add a margin.",
          },
        ],
      },
    ],
  },
  {
    path: "/integrations/slack",
    family: "integrations",
    title: "Slack alerts for app errors with Pagerless",
    description:
      "Send Pagerless tell alerts and the first step of wake alerts to a Slack channel: what broke, why and the fix, in plain words.",
    h1: "Slack",
    eyebrow: "Integrations · Alert channel",
    lede: "One message per problem in the channel you pick, with what broke and the fix waiting for approval.",
    pager: { lines: ["#ALERTS: NEW PROBLEM", "SIGNUP EMAILS FAIL"], tone: "amber" },
    updated: U,
    related: ["/docs/alert-channels", "/integrations/telegram", "/solutions/small-teams"],
    blocks: [
      {
        t: "p",
        text: "In the app's Alerts screen, paste a Slack incoming-webhook URL, or a bot token and a channel. Messages carry Approve and Open buttons that link to the problem. Tell alerts go there; wake alerts post there as well as pushing and calling. Slack is never the only path for a wake alert, because a muted channel cannot wake anyone.",
      },
    ],
  },
  {
    path: "/integrations/telegram",
    family: "integrations",
    title: "Telegram alerts for app errors with Pagerless",
    description:
      "Get Pagerless alerts as Telegram messages from your own bot: what broke, why and what to do, in plain words, on any phone including Android.",
    h1: "Telegram",
    eyebrow: "Integrations · Alert channel",
    lede: "Alerts as messages from your own Telegram bot, on any phone, including Android.",
    pager: { lines: ["TELEGRAM: PROBLEM", "LOGIN ERRORS UP"], tone: "amber" },
    updated: U,
    related: ["/docs/alert-channels", "/integrations/slack"],
    blocks: [
      {
        t: "p",
        text: "Create a bot with @BotFather, then paste its token and your chat id in the app's Alerts screen. Messages carry link buttons to the problem. Tell alerts arrive as messages; wake alerts message you too, then call through Twilio if you don't respond.",
      },
    ],
  },
  {
    path: "/integrations/webhooks",
    family: "integrations",
    title: "Signed webhooks for Pagerless alerts and problems",
    description:
      "Send Pagerless alerts to any URL as JSON, signed with HMAC-SHA256 in the Pagerless-Signature header, so you can route them anywhere.",
    h1: "Webhooks",
    eyebrow: "Integrations · Alert channel",
    lede: "Every alert as signed JSON to a URL you choose.",
    pager: { lines: ["POST /HOOKS/PAGER", "SIGNED. 200 OK"], tone: "green" },
    updated: U,
    related: ["/docs/alert-channels", "/docs/events-api"],
    blocks: [
      {
        t: "p",
        text: 'Each request carries `Pagerless-Signature: t=<unix time>,v1=<HMAC-SHA256>`. Compute the HMAC of `t + "." + body` with your webhook secret and compare it in constant time; reject old timestamps.',
      },
      {
        t: "code",
        lang: "js",
        code: `import { createHmac, timingSafeEqual } from "node:crypto";

function verify(header, body, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const mac = createHmac("sha256", secret).update(\`\${t}.\${body}\`).digest("hex");
  return Math.abs(Date.now() / 1000 - Number(t)) < 300 && timingSafeEqual(Buffer.from(mac), Buffer.from(v1));
}`,
      },
    ],
  },
];

export const integrationPages: Page[] = [
  ...LANGS.map(langPage),
  ...FWS.map(fwPage),
  ...COMBOS,
  ...HOSTS.map(hostPage),
  ...SOURCES.map(sourcePage),
  ...CHANNELS,
];

export const integrationsHub: Page = {
  path: "/integrations",
  family: "integrations",
  title: "Pagerless integrations: languages, hosts, alert sources",
  description:
    "Pagerless for Node.js, Next.js, Go, Cloudflare Workers, Vercel, Railway, Render, Fly.io, AWS and 40+ more, each with the real setup line and one-tap fixes.",
  h1: "Integrations",
  eyebrow: "Works with what you run",
  lede: "Pick your language, framework or host. Every page has the real setup line and exactly what Pagerless can fix there.",
  kind: "CollectionPage",
  updated: U,
  summary: "Every language, framework, host and alert source Pagerless supports.",
  blocks: [
    { t: "h2", text: "Languages" },
    { t: "cards", items: LANGS.map((l) => ({ href: `/integrations/${l.slug}`, title: l.name, text: l.lede })) },
    { t: "h2", text: "Frameworks" },
    {
      t: "cards",
      items: [
        ...FWS.map((f) => ({ href: `/integrations/${f.slug}`, title: f.name, text: f.lede })),
        ...COMBOS.map((c) => ({ href: c.path, title: c.h1, text: c.lede })),
      ],
    },
    { t: "h2", text: "Hosts and clouds" },
    {
      t: "cards",
      items: HOSTS.filter((h) => h.kind === "host").map((h) => ({
        href: `/integrations/${h.slug}`,
        title: h.name,
        text: [h.undo && "Undo", h.restart && "Restart", h.scale && "Scale"].filter(Boolean).join(" · ") || "Alerts",
      })),
    },
    { t: "h2", text: "Databases and backends" },
    {
      t: "cards",
      items: HOSTS.filter((h) => h.kind === "data").map((h) => ({
        href: `/integrations/${h.slug}`,
        title: h.name,
        text:
          [h.undo && "Undo", h.restart && "Restart", h.scale && "Scale"].filter(Boolean).join(" · ") ||
          "Pause / unpause",
      })),
    },
    { t: "h2", text: "AI app builders" },
    {
      t: "cards",
      items: HOSTS.filter((h) => h.kind === "builder").map((h) => ({
        href: `/integrations/${h.slug}`,
        title: h.name,
        text: "Alerts plus guided undo steps",
      })),
    },
    { t: "h2", text: "Alert sources" },
    { t: "cards", items: SOURCES.map((s) => ({ href: `/integrations/${s.slug}`, title: s.name, text: s.lede })) },
    { t: "h2", text: "Alert channels" },
    { t: "cards", items: CHANNELS.map((c) => ({ href: c.path, title: c.h1, text: c.lede })) },
    {
      t: "note",
      text: "Not listed: Sentry, Datadog and uptime-checker webhooks are not accepted as sources today. Anything that can POST JSON can use the [events API](/docs/events-api).",
    },
  ],
};
