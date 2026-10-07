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
