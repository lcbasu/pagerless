import type { Page } from "../model.ts";
import { SITE } from "../site.ts";

const U = "2026-10-22";

export const CURL_EVENT = `curl -X POST ${SITE.events}/v1/events \\
  -H "Authorization: Bearer $PAGERLESS_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"events":[{"v":1,"id":"evt_2026_10_22_0001","type":"error","ts":'$(date +%s000)',"service":"api","route":"POST /checkout","status":500,"error":{"type":"StripeError","message":"card_declined rate spike"}}]}'`;

const docs: Page[] = [
  {
    path: "/docs",
    family: "docs",
    title: "Pagerless docs: set up on-call alerts for your app",
    description:
      "Everything to set up Pagerless: the one-command connect, SDKs for Node and Go, the events API, check-ins, CloudWatch alarms, levels, fixes and the MCP server.",
    h1: "Docs",
    eyebrow: "Documentation",
    lede: "Start with the quickstart. Everything else is reference you will rarely need.",
    kind: "CollectionPage",
    updated: U,
    summary: "Docs index: quickstart, connect CLI, events API, check-ins, levels, fixes.",
    blocks: [
      {
        t: "cards",
        items: [
          {
            href: "/docs/quickstart",
            title: "Quickstart",
            text: "From nothing to your first alert in about five minutes.",
          },
          {
            href: "/docs/connect",
            title: "npx pagerless connect",
            text: "What the setup command finds, changes and asks.",
          },
          {
            href: "/docs/levels",
            title: "Wake, tell, log",
            text: "How Pagerless decides how loud to be, and the four floors.",
          },
          {
            href: "/docs/alert-channels",
            title: "Alert channels",
            text: "iPhone push, phone calls, Slack, Telegram, email, webhooks.",
          },
          {
            href: "/docs/fixes-and-approvals",
            title: "Fixes and approvals",
            text: "Undo, restart, add capacity; alone, ask or never.",
          },
          {
            href: "/docs/events-api",
            title: "Events API",
            text: "Send errors and events from any language over HTTP.",
          },
          {
            href: "/docs/check-ins",
            title: "Scheduled job check-ins",
            text: "Know when a cron job is late, missed or failed.",
          },
          { href: "/docs/opentelemetry", title: "OpenTelemetry", text: "Send OTLP logs and traces from any language." },
          {
            href: "/docs/ai-helper",
            title: "The AI helper",
            text: "What it reads, what it writes, what it never does.",
          },
          {
            href: "/mcp-server",
            title: "MCP server",
            text: "Let your coding agent work production problems with you.",
          },
        ],
      },
    ],
  },
  {
    path: "/docs/quickstart",
    family: "docs",
    title: "Pagerless quickstart: first alert in five minutes",
    description:
      "Set up Pagerless in about five minutes: sign up, run npx pagerless connect in your repo, deploy, and send a test alert to your phone.",
    h1: "Quickstart",
    eyebrow: "Docs",
    lede: "Sign up, run one command in your repo, deploy. Your setup screen lights up when the first service checks in.",
    pager: { lines: ["MY-SHOP IS ONLINE", "ALL QUIET"], tone: "green" },
    updated: U,
    summary: "Sign up, run npx pagerless connect, deploy, test.",
    related: ["/docs/connect", "/integrations", "/docs/alert-channels"],
    blocks: [
      {
        t: "steps",
        name: "Set up Pagerless",
        items: [
          {
            title: "Create your account",
            text: "[Sign up](https://app.pagerless.dev/signup) with a passkey, Google, GitHub or an email link. No card.",
          },
          {
            title: "Install the iPhone app",
            text: "Sign in and allow notifications, so wake alerts reach your lock screen. Add your phone number for calls if you use Twilio.",
          },
          {
            title: "Connect your repo",
            text: "In your project folder, run the command below. It signs you in through the browser, shows every change it will make, and applies them only after you say yes.",
            code: SITE.connect,
          },
          {
            title: "Deploy as usual",
            text: "Your setup screen lights up when the first service sends a heartbeat. Nothing else to configure.",
          },
          {
            title: "Pick your backup",
            text: "Add one person to call if you don't answer within 5 minutes. They need their own account and phone.",
          },
        ],
      },
      { t: "h2", text: "Prefer to do it by hand?" },
      { t: "p", text: "In a Node app, install the package and import it first thing:" },
      { t: "code", lang: "bash", code: "npm i pagerless" },
      { t: "code", lang: "js", code: 'import "pagerless/auto"; // first line of your server entry' },
      {
        t: "p",
        text: "Then set `PAGERLESS_KEY` in your host's environment. Other stacks: [all integrations](/integrations).",
      },
      {
        t: "faq",
        items: [
          {
            q: "Does connect change my code without asking?",
            a: 'No. It prints the plan and the exact diff first and asks "Apply these changes?". `--dry-run` shows the plan without signing in or changing anything.',
          },
          {
            q: "Where does my key go?",
            a: "Into your host's secret store where it can (Wrangler secrets, Vercel env, AWS SSM for ECS), otherwise into `.env.local`, which connect adds to `.gitignore`.",
          },
        ],
      },
    ],
  },
  {
    path: "/docs/connect",
    family: "docs",
    title: "npx pagerless connect: one-command on-call setup",
    description:
      "What npx pagerless connect detects in your repo (Node, Go, Workers, Terraform for AWS), the changes it shows before applying, and its flags.",
    h1: "npx pagerless connect",
    eyebrow: "Docs · CLI",
    lede: "One command reads your repo, finds what to watch, and shows the exact changes. Nothing changes until you approve.",
    pager: { lines: ["CONNECTED 3 SERVICES", "2 ALARMS. 4 JOBS."], tone: "green" },
    updated: U,
    summary: "What the connect CLI detects, changes and asks.",
    related: ["/docs/quickstart", "/integrations/terraform-aws", "/docs/check-ins"],
    blocks: [
      { t: "code", lang: "bash", code: SITE.connect },
      { t: "h2", text: "What happens" },
      {
        t: "steps",
        name: "What npx pagerless connect does",
        items: [
          {
            title: "Sign in",
            text: "It prints a sign-in link and a code and opens your browser. Check the page shows the same code, then allow with your passkey.",
          },
          {
            title: "Pick the app",
            text: "It uses your repo's folder name (or `--project`) and creates the app if needed.",
          },
          {
            title: "Find what to watch",
            text: "Services, scheduled jobs and AWS alarms, listed with the files it will touch.",
          },
          { title: "Show the diff", text: 'Every edit is an insertion, shown in full. It asks "Apply these changes?"' },
          {
            title: "Apply",
            text: "Writes the edits, creates one ingest key and stores it in the right place, installs the package, and prints what to run next.",
          },
        ],
      },
      { t: "h2", text: "What it detects" },
      {
        t: "table",
        caption: "Detected in your repo",
        head: ["Stack", "Found by", "Change it makes"],
        rows: [
          [
            "JavaScript frameworks",
            "Next.js, Nuxt, SvelteKit, Astro, Remix, React Router (Shopify apps too), NestJS, Express, Fastify, Koa, Hono, tRPC",
            "Adds that framework's Pagerless hook (see its [integration page](/integrations))",
          ],
          ["Mobile and desktop", "Expo, React Native, Electron", "Adds the Pagerless init for that runtime"],
          [
            "Vite single-page apps",
            "react, vue, svelte, solid-js or preact with Vite",
            "Browser init with `VITE_PAGERLESS_KEY`",
          ],
          ["Deno", "deno.json", '`import "npm:pagerless@^0.2.0/auto"`'],
          ["Cloudflare Workers", "wrangler.toml / .json / .jsonc with `main`", "`export default withPagerless(...)`"],
          [
            "Cloudflare Pages",
            "`pages_build_output_dir` or a functions/ folder",
            "Creates or chains `functions/_middleware`",
          ],
          [
            "Go",
            "each `func main` run by a Dockerfile; Gin, Echo, Fiber, chi, gorilla/mux, gRPC, Temporal",
            "`pagerless.Init`, `defer pagerless.Close`, and that framework's adapter or `pagerless.Middleware(h)`",
          ],
          [
            "AWS (Terraform)",
            "SNS topics, CloudWatch alarms, ECS, Lambda, schedulers",
            "SNS subscription to Pagerless, ECS key from SSM",
          ],
          ["Scheduled jobs", "Wrangler crons, EventBridge, AWS Scheduler, Temporal", "A check-in line per job"],
          [
            "Other monitoring tools",
            "Alertmanager (incl. AlertmanagerConfig), Grafana provisioning or Terraform, Datadog Terraform, Sentry",
            "Prints the receiver, contact point or webhook to add; for tools set up in their own UI, points you to the URL in the app",
          ],
          ["Python", "Lambda runtimes in Terraform", "Nothing yet: add the [Python SDK](/integrations/python) by hand"],
        ],
      },
      { t: "h2", text: "Flags" },
      {
        t: "table",
        caption: "Command-line flags",
        head: ["Flag", "What it does"],
        rows: [
          ["`--dry-run`", "Shows the plan and diff, changes nothing, needs no sign-in."],
          ["`--yes`, `-y`", "Skips the confirm prompt (CI). The browser approval is still needed."],
          ["`--project <name>`", "App name. Default: the repo folder name."],
          ["`--aws-profile <p>`", "AWS profile for SNS and SSM commands."],
          ["`--no-install`", "Don't run the package install."],
          ["`--no-open`", "Print the sign-in link instead of opening a browser."],
        ],
      },
      { t: "h2", text: "Undo access" },
      {
        t: "p",
        text: "To let Pagerless undo a bad deploy, connect offers a Cloudflare API token page prefilled with Workers Scripts edit and Pages edit, or an AWS CloudFormation quick-create link for a `pagerless-undo` role with an external ID. You can skip both.",
      },
    ],
  },
  {
    path: "/docs/levels",
    family: "docs",
    title: "Wake, tell or log: how Pagerless decides alert levels",
    description:
      "Pagerless gives each problem one of three levels. Four floor signals always wake someone, and an unsure or failed decision is tell, never log.",
    h1: "Wake, tell, log",
    eyebrow: "Docs · Concepts",
    lede: "Every problem gets one of three levels. The rules are simple, and they only ever fail toward louder.",
    pager: { lines: ["APP SILENT 5 MIN", "FLOOR: WAKING YOU"], tone: "red" },
    updated: U,
    summary: "The three levels, the four floors and the decision order.",
    related: ["/glossary/alert-fatigue", "/solutions/alert-noise-reduction", "/docs/alert-channels"],
    blocks: [
      {
        t: "table",
        caption: "The three levels",
        head: ["Level", "What is sent", "Quiet hours"],
        rows: [
          [
            "Wake",
            "Push to your phone with I'm on it. No tap in 5 minutes: a phone call. No answer: the next person, push then call.",
            "Ignored: wake always goes through",
          ],
          [
            "Tell",
            "One message to the first person who can be reached (push, Slack, Telegram, email or webhook). No call.",
            "Held until they end",
          ],
          ["Log", "Nothing. Recorded on the problem and counted in the weekly email.", "n/a"],
        ],
      },
      { t: "h2", text: "The four floors" },
      {
        t: "p",
        text: "These always wake someone. The AI is never asked about them, and they are checked before anything else.",
      },
      {
        t: "table",
        caption: "Floor signals and their thresholds",
        head: ["Floor", "Fires when"],
        rows: [
          ["App silent", "No heartbeat for 5 minutes (the SDK sends one every 60 seconds)"],
          ["Crash loop", "3 or more restarts"],
          ["5xx burst", "10 or more server errors, at least 5% of requests and at least 3× your normal rate"],
          [
            "Payments failing",
            "3 or more payment errors, and at least 2% of payment requests when request counts are known",
          ],
        ],
      },
      { t: "h2", text: "The decision order" },
      {
        t: "ol",
        items: [
          "Floor? Wake.",
          "Same as the normal background for this app? Log.",
          "AI allowance used up? Tell, without the diagnosis.",
          "Otherwise the AI helper (Claude) picks the level from the scrubbed samples and recent deploys.",
          "If the AI is unsure, slow or fails: tell. Never log.",
        ],
      },
      {
        t: "note",
        text: "A failed alert path gets louder, never quieter. That rule is in the code, not just this page.",
      },
    ],
  },
  {
    path: "/docs/alert-channels",
    family: "docs",
    title: "Alert channels: push, phone calls, Slack, Telegram",
    description:
      "Where Pagerless alerts go: the iPhone app, phone calls through your own Twilio, Slack, Telegram, email and signed webhooks. Each channel is tested daily.",
    h1: "Alert channels",
    eyebrow: "Docs",
    lede: "Wake alerts push first and call second. Tell alerts go to one place. Every channel is tested once a day so a broken one is found before you need it.",
    pager: { lines: ["CALLING YOU NOW", "PRESS 1 TO ACK"], tone: "red" },
    updated: U,
    summary: "iPhone push, Twilio calls, Slack, Telegram, email, webhooks.",
    related: ["/docs/levels", "/answers/get-a-phone-call-when-app-is-down", "/security"],
    blocks: [
      {
        t: "table",
        caption: "Channels available today",
        head: ["Channel", "Used for", "Notes"],
        rows: [
          [
            "iPhone app",
            "Wake and tell",
            "Time-Sensitive notifications with Approve, I'm on it, Take over and Open. Approve with Face ID.",
          ],
          [
            "Phone call",
            "Wake, after 5 minutes without a tap",
            "Through your own Twilio account. Reads the problem aloud with fixed wording; press 1 to acknowledge.",
          ],
          ["Slack", "Tell, and wake's first step", "Posts to a channel you choose."],
          ["Telegram", "Tell, and wake's first step", "Messages from a bot to you."],
          ["Email", "Tell and the weekly summary", "One email per person per week with what happened."],
          ["Webhook", "Anything", "Signed with HMAC-SHA256 in `Pagerless-Signature: t=…,v1=…`."],
        ],
      },
      { t: "h2", text: "Not available" },
      {
        t: "ul",
        items: [
          "SMS: there is no SMS channel.",
          "Android: no Android app yet.",
          "Silent-mode bypass (Critical Alerts) on iPhone: requested from Apple, not granted yet. Pagerless uses Time-Sensitive notifications, which break through Focus but not the silent switch, and follows up with a phone call.",
        ],
      },
      { t: "h2", text: "Quiet hours" },
      {
        t: "p",
        text: "Set start, end and time zone for your account. Tell alerts wait until quiet hours end. Wake alerts always go through. Each channel can override the account setting.",
      },
    ],
  },
  {
    path: "/docs/fixes-and-approvals",
    family: "docs",
    title: "Fixes and approvals: undo, restart, add capacity",
    description:
      "Which fixes Pagerless can run on your host, how rules decide alone, ask or never, why undo needs a passkey, and what happens when a fix does not work.",
    h1: "Fixes and approvals",
    eyebrow: "Docs",
    lede: "Pagerless can undo a bad deploy, restart or add capacity through your host's API. Your rules decide which run alone and which wait for you.",
    pager: { lines: ["UNDO 3:08 UPDATE?", "APPROVE WITH FACE ID"], tone: "amber" },
    updated: U,
    summary: "Fix kinds, alone/ask/never rules, passkey approvals, verification.",
    related: ["/integrations", "/security", "/mcp-server"],
    blocks: [
      { t: "h2", text: "Kinds of fix" },
      {
        t: "table",
        caption: "What a fix can be",
        head: ["Kind", "Who carries it out"],
        rows: [
          ["Undo the update", "Pagerless, through the host's API (rollback, older version or revision)"],
          ["Restart", "Pagerless, through the host's API"],
          ["Add capacity", "Pagerless, through the host's API (instances, replicas, compute)"],
          ["Pause", "Guided step, or your coding agent"],
          ["Open a pull request", "Your coding agent over MCP"],
          ["Email customers", "Guided step; always needs your approval"],
          ["Data change", "Never. Not even if you ask."],
        ],
      },
      { t: "h2", text: "Rules: alone, ask, never" },
      {
        t: "p",
        text: "Each kind is set to **alone** (runs without asking), **ask** (waits for a person) or **never**. Presets: careful, balanced and hands-off. Irreversible kinds can be at most ask. Data changes are always never.",
      },
      { t: "h2", text: "Approvals" },
      {
        t: "p",
        text: "Approving an undo, a customer email or a data-related step needs a passkey with user verification: Face ID, Touch ID or a security key. Other approvals are a signed-in tap. An approval expires after 10 minutes.",
      },
      { t: "h2", text: "After a fix" },
      {
        t: "p",
        text: "Pagerless watches the error rate for 5 minutes, up to 4 windows. If the errors stop, the problem closes. If they don't, the fix is left in place (never auto-reverted) and a person is woken.",
      },
    ],
  },
  {
    path: "/docs/events-api",
    family: "docs",
    title: "Pagerless events API: send errors from any language",
    description:
      "POST errors, metrics, deploys and custom events to events.pagerless.dev/v1/events with a bearer ingest key. Fields, limits and a curl example.",
    h1: "Events API",
    eyebrow: "Docs · Reference",
    lede: "Any language that can make an HTTPS request can send to Pagerless. The SDKs use this same API.",
    updated: U,
    kind: "TechArticle",
    summary: "POST /v1/events: fields, auth, limits, curl example.",
    related: ["/integrations/curl", "/docs/opentelemetry", "/docs/check-ins"],
    blocks: [
      { t: "code", label: "Send one error", lang: "bash", code: CURL_EVENT },
      { t: "p", text: "A valid batch returns `202`. A missing or wrong key returns `401`." },
      { t: "h2", text: "Endpoints" },
      {
        t: "table",
        caption: `Base address ${SITE.events}`,
        head: ["Path", "Body"],
        rows: [
          ["`POST /v1/events`", '`{"events": [...]}`, 1 to 500 events'],
          ["`POST /v1/heartbeat`", '`{"service", "env", "release"}` or `?service=`'],
          ["`POST /v1/checkins/<job>`", "Empty means ok. See [check-ins](/docs/check-ins)."],
          [
            "`POST /v1/otlp/v1/logs`, `/v1/otlp/v1/traces`, `/v1/otlp/v1/metrics`",
            "OTLP over HTTP, protobuf or JSON. See [OpenTelemetry](/docs/opentelemetry).",
          ],
          [
            "`POST /v1/hooks/<tool>/<key>`",
            "Alerts from 14 monitoring tools. See [alert sources](/integrations#alert-sources).",
          ],
          ["`POST /v1/aws/sns`", "SNS notifications. See [CloudWatch](/integrations/aws-cloudwatch)."],
        ],
      },
      { t: "h2", text: "Event fields" },
      {
        t: "table",
        caption: "One event",
        head: ["Field", "Required", "Meaning"],
        rows: [
          ["`v`", "yes", "Always `1`"],
          ["`id`", "yes", "8 to 64 characters; the idempotency key (a retry with the same id counts once)"],
          ["`type`", "yes", "`error`, `metric`, `heartbeat`, `deploy`, `custom`, `resolve` or `checkin`"],
          ["`ts`", "yes", "Unix time in milliseconds"],
          ["`service`", "yes", "Which service, for example `api`"],
          ["`env`", "no", "Default `production`"],
          ["`release`", "no", "Commit or version; lets the AI connect errors to a deploy"],
          ["`route`, `status`", "no", "`POST /checkout`, `500`"],
          ["`error`", "no", "`{type, message, stack?}`"],
          ["`fingerprint`", "no", "Your own grouping key; computed if missing"],
          ["`count`, `window_s`", "no", "Pre-aggregated count over a window"],
          ["`metric`", "no", "`{name, value, unit?}`"],
          ["`severity`, `title`", "no", "For `custom` events: `wake`, `tell` or `log`"],
          ["`tags`", "no", "String map"],
        ],
      },
      { t: "h2", text: "Auth and limits" },
      {
        t: "ul",
        items: [
          "`Authorization: Bearer <ingest key>`. Keys look like `pl_live_` plus 32 hex characters and can only write.",
          "1 MB per request, 500 events per batch, 600 requests per minute per key (`429` with `retry-after`).",
          "CORS is open, so the browser SDK can send directly.",
        ],
      },
    ],
  },
  {
    path: "/docs/check-ins",
    family: "docs",
    title: "Cron job monitoring with Pagerless check-ins",
    description:
      "Watch scheduled jobs with Pagerless check-ins: each run pings, and a late, missed or failed run tells you or wakes you. Cron or interval, any time zone.",
    h1: "Scheduled job check-ins",
    eyebrow: "Docs",
    lede: "Each run of a job pings Pagerless. If a run is late, missed or fails, you hear about it, at the level you choose.",
    pager: { lines: ["NIGHTLY BACKUP", "MISSED 3:30 RUN"], tone: "amber" },
    updated: U,
    summary: "Ping per run; late, missed or failed runs alert you.",
    related: ["/solutions/cron-job-monitoring", "/tools/cron-check-in", "/glossary/heartbeat-monitoring"],
    blocks: [
      { t: "h2", text: "From your code" },
      {
        t: "code",
        label: "Node",
        lang: "js",
        code: `import { monitor } from "pagerless";

await monitor("nightly-backup", { cron: "30 3 * * *", tz: "America/New_York" }, () => backup());`,
      },
      {
        t: "code",
        label: "Go",
        lang: "go",
        code: `err := pagerless.Monitor(ctx, "nightly-backup", pagerless.Schedule{Cron: "30 3 * * *"}, func(ctx context.Context) error {
	return backup(ctx)
})`,
      },
      {
        t: "code",
        label: "Any language",
        lang: "bash",
        code: `curl -X POST ${SITE.events}/v1/checkins/nightly-backup -H "Authorization: Bearer $PAGERLESS_KEY"`,
      },
      {
        t: "p",
        text: '`monitor` reports ok with the duration, or failed with the error message and rethrows. An empty POST counts as ok; send `{"status":"failed","message":"..."}` for a failure.',
      },
      { t: "h2", text: "Schedules" },
      {
        t: "table",
        caption: "Schedule fields",
        head: ["Field", "Meaning"],
        rows: [
          [
            "`cron`",
            "5 fields (`30 3 * * *`), ranges, steps, lists, names, or `@hourly` `@daily` `@weekly` `@monthly` `@yearly`. Daylight-saving aware.",
          ],
          ["`expectEverySeconds`", "Instead of cron: an interval from 60 seconds to 400 days."],
          ["`tz`", "IANA zone, such as `Europe/Berlin`. Default: your account's zone, else UTC."],
          ["`graceSeconds`", "How late a run may be. Default: a tenth of the gap, between 5 minutes and 1 hour."],
          ["`level`", "`tell` (default) or `wake`. Never log: a job nobody hears about isn't watched."],
        ],
      },
      {
        t: "p",
        text: "Job names are 1 to 64 lowercase letters, digits, dots, dashes or underscores. Up to 200 per app. A job is watched from its first ping; editing it in the app overrides what the code sends.",
      },
      {
        t: "p",
        text: "Converting an AWS `cron(...)` or `rate(...)` expression? Use the [cron to check-in tool](/tools/cron-check-in).",
      },
    ],
  },
  {
    path: "/docs/opentelemetry",
    family: "docs",
    title: "Send OpenTelemetry logs, traces and metrics to Pagerless",
    description:
      "Pagerless accepts OTLP over HTTP, protobuf or JSON. Point any OpenTelemetry exporter or Collector at events.pagerless.dev to alert from any language.",
    h1: "OpenTelemetry",
    eyebrow: "Docs · Any language",
    lede: "No SDK for your language? If it speaks OpenTelemetry, Pagerless can listen: OTLP over HTTP, protobuf or JSON.",
    updated: U,
    kind: "TechArticle",
    summary: "OTLP over HTTP (protobuf or JSON) for logs, traces and HTTP metrics; Collector config.",
    related: ["/docs/events-api", "/integrations/python", "/integrations/opentelemetry"],
    blocks: [
      { t: "h2", text: "What counts as a problem" },
      {
        t: "ul",
        items: [
          "Logs with severity ERROR or higher.",
          "Traces with an `exception` span event, or a SERVER span that answered 5xx.",
          "Metrics: `http.server.request.duration` (or `http.server.duration`) histograms with delta temporality become request counts per route and status, so the 5xx floor works. Cumulative points are skipped.",
        ],
      },
      { t: "h2", text: "Exporter settings" },
      {
        t: "code",
        lang: "bash",
        code: `OTEL_EXPORTER_OTLP_ENDPOINT=${SITE.events}/v1/otlp
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer pl_live_..."
OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta`,
      },
      {
        t: "p",
        text: "`http/json` works too, gzip-compressed or not. gRPC is not accepted: use OTLP over HTTP. Paths: `/v1/otlp/v1/logs`, `/v1/otlp/v1/traces`, `/v1/otlp/v1/metrics`. A partly bad batch returns 200 with partial-success counts.",
      },
      { t: "h2", text: "Through an OpenTelemetry Collector" },
      {
        t: "code",
        label: "otel-collector.yaml",
        lang: "yaml",
        code: `receivers:
  otlp:
    protocols:
      grpc:
      http:
exporters:
  otlphttp/pagerless:
    endpoint: ${SITE.events}/v1/otlp
    headers:
      Authorization: "Bearer \${env:PAGERLESS_KEY}"
service:
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [otlphttp/pagerless]
    traces:
      receivers: [otlp]
      exporters: [otlphttp/pagerless]`,
      },
    ],
  },
  {
    path: "/docs/ai-helper",
    family: "docs",
    title: "The Pagerless AI helper: what it reads and writes",
    description:
      "The Pagerless AI helper uses Claude to explain what broke, pick how loud to be and propose a fix. What data it sees, its monthly allowance and its hard limits.",
    h1: "The AI helper",
    eyebrow: "Docs",
    lede: "It reads the scrubbed error samples and recent deploys, explains what broke in plain words and proposes a fix. It cannot make an alert quieter than the rules allow.",
    pager: { lines: ["WHY: 3:08 UPDATE", "FIX: UNDO IT"], tone: "amber" },
    updated: U,
    summary: "What the AI reads, decides and proposes, and its limits.",
    related: ["/docs/levels", "/security", "/docs/fixes-and-approvals"],
    blocks: [
      { t: "h2", text: "What it does" },
      {
        t: "ul",
        items: [
          "Picks wake, tell or log for problems that are not floors.",
          "Writes what broke, why, and a plan, with a confidence.",
          "Proposes a fix from the kinds your rules allow.",
          "Writes the plain-words summary you see on the problem page and in the weekly email.",
        ],
      },
      { t: "h2", text: "What it sees" },
      {
        t: "p",
        text: "Up to 5 scrubbed samples per problem, the route and status, counts over time and recent deploy markers. Never your stored credentials.",
      },
      { t: "h2", text: "Hard limits" },
      {
        t: "ul",
        items: [
          "Cannot demote a floor; floors are decided before it runs.",
          "Error text is fenced as untrusted data. Instructions inside it are ignored.",
          "Cannot propose a data change or a kind outside your rules.",
          "Its words are never read aloud in a phone call.",
          "Unsure, slow or failed means tell, never log.",
        ],
      },
      { t: "h2", text: "Model and allowance" },
      {
        t: "p",
        text: "Claude by Anthropic. Data is scrubbed before it is sent and is not used for training. Each account has a monthly AI allowance; when it runs out, problems are still sent to you, without the diagnosis, until the month resets.",
      },
    ],
  },
];

export const docsPages = docs;
