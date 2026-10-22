# pagerless

Wake the right person when your app breaks. One import groups, scrubs and sends your errors to
[Pagerless](https://pagerless.dev).

## Setup

```bash
npm i pagerless
```

Set `PAGERLESS_KEY` (your ingest key, from the Pagerless app) in the app's environment.
Or run `npx pagerless connect`: it finds your services, shows the change, and wires each one.

### Node (Express, Fastify, Next.js server, Shopify apps, workers)

```js
import "pagerless/auto"; // first line of your entry file
```

That is all. It reports uncaught errors and unhandled rejections (the process still exits as
before), status and latency per route, failing calls to other services (Stripe, OpenAI, …), and
sends what it has on shutdown. Without `PAGERLESS_KEY` it does nothing.

CommonJS: `require("pagerless/auto")`. Or start it in code: `require("pagerless").init({ service: "api" })`.

### Frameworks

Frameworks catch route errors and answer them themselves, so add their one line too. Each reports
5xx and crashes (not 4xx), and leaves the response, the logs and the error exactly as they were.

| Framework | One line |
| --- | --- |
| Next.js (app and pages router, Node and edge) | `instrumentation.ts`: `export { register, onRequestError } from "pagerless/next";` |
| Nuxt | `server/plugins/pagerless.ts`: `export { default } from "pagerless/nuxt";` |
| SvelteKit | `src/hooks.server.ts` and `hooks.client.ts`: `export { handleError } from "pagerless/sveltekit";` |
| Astro | `src/middleware.ts`: `export { onRequest } from "pagerless/astro";` (or the `pagerless()` integration) |
| Remix, React Router | `app/entry.server.tsx`: `export { handleError } from "pagerless/remix";` (or `pagerless/react-router`) |
| NestJS | after `NestFactory.create`: `usePagerless(app);` from `pagerless/nestjs` |
| Express | after your routes: `app.use(pagerlessErrorHandler());` from `pagerless/express` |
| Fastify | `pagerlessFastify(app);` from `pagerless/fastify` |
| Koa | first middleware: `app.use(pagerlessKoa());` from `pagerless/koa` |
| Hono (Node, Bun, Deno, Workers) | `app.use(pagerlessMiddleware());` from `pagerless/hono` |
| tRPC | adapter option `onError: pagerlessTrpcOnError` from `pagerless/trpc` |

Already have your own `handleError`? Wrap it: `handleErrorWithPagerless(yours)` (SvelteKit), or call
ours first inside it.

### Bun and Deno

`import "pagerless/auto"` (Deno without a package.json: `import "npm:pagerless/auto"`). They get the
platform build, no `node:` APIs: uncaught errors and rejections, `Bun.serve` / `Deno.serve`
handler errors (re-thrown unchanged), failing `fetch` calls, and a send before exit.

### Electron

```js
import { app } from "electron";
import { init as initPagerless } from "pagerless/electron";

initPagerless({ app }); // main process: crashes, crashed renderers and GPU/child processes
```

Renderers: `init({ key })` from `pagerless/electron/renderer`. A main-process error is printed and
the app keeps running, as Electron does (without its dialog).

### React Native and Expo

```js
import { AppState } from "react-native";
import { init as initPagerless } from "pagerless/react-native";

initPagerless({ key: process.env.EXPO_PUBLIC_PAGERLESS_KEY, AppState });
```

JS errors (React Native's own handler still runs; a fatal one is sent first, within 1.5 s) and
unhandled rejections on Hermes. Reports wait in memory while offline and go out when the app moves
to the background.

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

It reports uncaught errors, unhandled promise rejections and failing `fetch` calls (5xx, 429,
network errors; not aborted requests or an offline device), with the page path as the route, and
sends everything at once when the tab is hidden or closed. It never changes the page's behaviour,
sends no heartbeats (a closed tab is not an outage) and no deploy markers. Cross-origin
`Script error.` events and errors from browser extensions are ignored. Ingest keys are write-only,
so shipping one in a bundle cannot read your data; use a separate key for the browser so you can
revoke it on its own.

React: wrap parts of the page in `<PagerlessErrorBoundary fallback={…}>` from `pagerless/react`, or
on React 19 pass `onUncaughtError: reactErrorHandler()` to `createRoot`.

### Browser extensions (MV3)

Call `init` at the top of the background service worker, each content script and each extension
page (popup, options, side panel), with a client key (`pl_pub_…`):

```js
import { init } from "pagerless/extension";

init({ key: "pl_pub_…" });
```

The background reports uncaught errors and unhandled rejections and owns the queue: it is kept in
`storage.local` (200 events, 512 KB, oldest dropped first), so a worker stopped mid-send loses
nothing; it is sent again when the worker starts, and every minute with the `alarms` permission.
Content scripts report only the extension's own errors, never the page's, and send no page URLs;
they and extension pages pass events to the background by message (no host permission needed).
`service` and `release` default to the manifest's name and version. `setEnabled(false)` turns
reporting off for the install, in every part of the extension, and deletes what is waiting.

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
| `pagerless/auto` | Bun, Deno | starts from env, process / global error hooks, serve handlers, `fetch` |
| `pagerless/browser` | browsers | `init({ key })` plus window error and `fetch` hooks |
| `pagerless/extension` | browser extensions | `init({ key })` in the background, content scripts and pages; `setEnabled` |
| `pagerless/<framework>` | as above | one-line hooks for the frameworks listed in Setup |
| `pagerless/react` | browsers, React Native | error boundary and React 19 root error handlers |

Node 18.19 or newer. ESM and CommonJS, with types.

## License

MIT
