# pagerless

Wake the right person when your app breaks. One import groups, scrubs and sends your errors to
[Pagerless](https://pagerless.dev).

## Setup

```bash
npm i pagerless
```

Set `PAGERLESS_KEY` (your ingest key, from the Pagerless app) in the app's environment.

### Node (Express, Fastify, Next.js server, Shopify apps, workers)

```js
import "pagerless/auto"; // first line of your entry file
```

That is all. It reports uncaught errors and unhandled rejections (the process still exits as
before), status and latency per route, failing calls to other services (Stripe, OpenAI, …), and
sends what it has on shutdown. Without `PAGERLESS_KEY` it does nothing.

CommonJS: `require("pagerless/auto")`. Or start it in code: `require("pagerless").init({ service: "api" })`.

### Cloudflare Workers and Pages Functions

Workers have no process-wide error hook, so wrap the handler. The key comes from the Worker's env
(`wrangler secret put PAGERLESS_KEY`).

```js
import { withPagerless } from "pagerless";

export default withPagerless({
  async fetch(request, env, ctx) {
    return new Response("ok");
  },
});
```

Pages Functions (`functions/_middleware.js`):

```js
import { withPagerless } from "pagerless";

export const onRequest = withPagerless((context) => context.next());
```

Errors are reported and re-thrown unchanged; the send runs in `waitUntil`. Vercel Edge and Next.js
route handlers work the same way: `export const GET = withPagerless(handler)`.

### Browser (React dashboards, single-page apps)

Opt-in, because a page has no environment variables:

```js
import { init } from "pagerless/browser";

init({ key: import.meta.env.VITE_PAGERLESS_KEY, service: "dashboard" });
```

It reports uncaught errors and unhandled promise rejections from `window`, with the page path as
the route, and sends what it has when the tab is hidden. It never changes the page's behaviour,
sends no heartbeats (a closed tab is not an outage) and no deploy markers. Cross-origin
`Script error.` events and errors from browser extensions are ignored. Ingest keys are write-only,
so shipping one in a bundle cannot read your data; use a separate key for the browser so you can
revoke it on its own.

## Report things yourself

```js
import { capture, event } from "pagerless";

try {
  await chargeCard(order);
} catch (err) {
  capture(err, { route: "POST /checkout", tags: { plan: "pro" } });
  throw err;
}

event({ title: "Refund queue backed up", severity: "wake" }); // "wake" | "tell" | "log"
```

`capture` and `event` never throw. Repeats of the same problem are counted in-process, not re-sent.

## Settings

| Variable | Option | Default |
| --- | --- | --- |
| `PAGERLESS_KEY` | `key` | none: the SDK stays off |
| `PAGERLESS_SERVICE` | `service` | host's service name, npm package name, `app` |
| `PAGERLESS_ENV` | `environment` | `VERCEL_ENV`, `NODE_ENV`, `production` |
| `PAGERLESS_RELEASE` | `release` | the host's commit id (Vercel, Railway, Render, Cloudflare Pages, GitHub Actions, …) |
| `PAGERLESS_ENDPOINT` | `endpoint` | `https://events.pagerless.dev/v1/events` |
| `PAGERLESS_DISABLED=1` | `enabled: false` | on |
| `PAGERLESS_DEBUG=1` | `debug` | off |

Secrets and personal data (tokens, card numbers, emails, …) are scrubbed before anything leaves the
process. Add your own with `scrubPatterns`, keep values with `allow`, or edit each event in
`beforeSend`.

## Entry points

| Import | Runtime | What it does |
| --- | --- | --- |
| `pagerless` | any | `init`, `capture`, `event`, `flush`, `close`, `withPagerless` |
| `pagerless/auto` | Node | starts from env and installs every Node hook |
| `pagerless/auto` | Workers, Vercel Edge | starts from env when visible, reports failing outbound `fetch` |
| `pagerless/browser` | browsers | `init({ key })` plus window error hooks |

Node 18.19 or newer. ESM and CommonJS, with types.

## License

MIT
