# Pagerless

Add one package, get alerted when it matters. Nothing else.

Pagerless groups your app's errors into problems, decides which ones need a
human, and wakes the right person (app push, Slack, a call on your own
Twilio). Agents can watch and fix through MCP; risky fixes wait for a
passkey approval.

Hosted at [pagerless.dev](https://pagerless.dev), or run it yourself on
Cloudflare: see [Self-hosting](docs/artifacts/self-host.html).

## Use it in your app

```bash
npx pagerless connect
```

It finds your services, shows the change and wires each one. Or by hand:
`npm i pagerless`, then `import "pagerless/auto"` first in your entry file.
Details: [sdk/js](sdk/js/README.md). Go, Python, Dart, Swift and Android SDKs
are under [sdk/](sdk/).

## Work on it

```bash
pnpm install
make dev     # the whole stack locally, no cloud account needed
make ci      # secret scan, lint, typecheck, tests
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. The product and build plan:
[docs/artifacts/pagerless.html](docs/artifacts/pagerless.html). Decisions:
[docs/DECISIONS.md](docs/DECISIONS.md).

## Layout

```
packages/schema  Wire schemas, service interfaces, the policy engine
cloud/           Cloudflare Workers: ingest, core, flows, decide, deliver, api, mcp, watchdog
apps/web         Dashboard (React)
apps/site        pagerless.dev marketing site
apps/ios         iOS app (Swift): Critical Alerts, approve from the phone
sdk/             js, go, python, dart, swift, android
dev/             Local fakes (host, Twilio, push), sample shop, seed, end-to-end tests
infra/           Deploy scripts and Terraform for Cloudflare
```

## License

[AGPL-3.0](LICENSE). The SDKs under `sdk/` are MIT, so using them in your
app puts no obligation on your code. Security reports: [SECURITY.md](SECURITY.md).

## AWS CloudWatch alarms (SNS)

Point an SNS topic at Pagerless and every CloudWatch alarm on it becomes one
problem, closed by itself when the alarm goes back to OK.

```bash
aws sns subscribe \
  --topic-arn arn:aws:sns:us-east-1:123456789012:my-alarms \
  --protocol https \
  --notification-endpoint 'https://pagerless:<INGEST_KEY>@events.pagerless.dev/v1/aws/sns'
```

Pagerless confirms the subscription itself. Leave raw message delivery off.

- **Key**: the ingest key from Settings, Ingest keys, as the password in the
  URL (SNS sends it as basic auth). `?key=<INGEST_KEY>` also works.
- **How loud**: add query parameters. `level=wake` (or `page`), `tell`
  (default) or `log` for the whole topic; `wake=`, `tell=`, `log=` take
  comma-separated alarm names, `*` matches anything. The loudest match wins.
  `service=` and `env=` override what Pagerless reads from the alarm.

  `…/v1/aws/sns?level=tell&wake=*-5xx,payments-*`
- **What arrives**: ALARM opens or adds to the alarm's problem; OK closes it;
  INSUFFICIENT_DATA is ignored. EventBridge events sent through SNS work too
  (alarm state changes join the same problem). Other messages are grouped by
  topic and subject.
- **Safety**: every message's AWS signature is checked; unsigned or altered
  messages get 403. Alarm text is shown as plain text and never followed as
  instructions.
