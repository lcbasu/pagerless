# Pagerless

Add one package, get alerted when it matters. Nothing else.

Codename. Final brand decided before public launch.

The product doc: [docs/artifacts/pagerless.html](docs/artifacts/pagerless.html).
Decisions so far: [docs/DECISIONS.md](docs/DECISIONS.md).

## Layout

```
cloud/          Cloudflare Workers: ingest, decide, escalate, deliver (TypeScript)
sdk/
  js/           pagerless/auto: thin OpenTelemetry wrapper for JS/TS (edge-ready)
  go/           Go wrapper
apps/
  ios/          Native iOS app (Swift): Critical Alerts, ack
  android/      Native Android app (Kotlin): DND-override channel, ack
infra/          Terraform: Cloudflare resources
docs/           DECISIONS, ADRs, artifacts/ (rich HTML docs)
```

## Status

Planning. No code yet: work starts with step 1 of the roadmap (ingest and
heartbeat on Cloudflare) once its build plan is approved.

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
