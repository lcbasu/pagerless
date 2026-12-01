# Decisions

Locked on 7 October 2026. A change to any of these updates this file and
`docs/artifacts/pagerless.html` in the same commit.

| # | Area | Decision |
|---|------|----------|
| 1 | First user | Solo devs and AI-built apps: JS/TS on Vercel, Railway, Cloudflare. Bar: first real alert in under 5 minutes. |
| 2 | Ingest | OpenTelemetry endpoint (any language, zero install) plus `pagerless/auto`, a thin wrapper that adds in-app grouping, heartbeat, scrubbing and edge-runtime support. |
| 3 | Hosting | Cloudflare, multi-region native. Never runs on the cloud it watches. |
| 4 | Pricing | Free for solo use; paid per alert delivered. No seats. |
| 5 | Phone | Native app plus Slack at launch. Apply for Apple Critical Alerts on day one; until granted, Time-Sensitive push with a call fallback. |
| 6 | Jev | Live from day one, inside the hard floor. Unsure or slow means Tell, never Log. Every demotion is auditable; calibration tracked live, drift drops Jev to Tell-only. |
| 7 | Calls / SMS | Only on the customer's own Twilio (or Vonage, Plivo, Exotel). Free channels: app, Slack, Telegram, webhook. |
| 8 | Timing | Dogfood on our own apps first; public launch after that. |
| 9 | Name | "Pagerless" is the public name from open-sourcing on (O-5): repo, npm, pagerless.dev. A trademark search is still due before launch. |
| 10 | Data | Scrub in the SDK. Keep fingerprints plus at most 5 scrubbed samples per pattern for 30 days. Jev and Claude: no training, zero retention where offered. |
| 11 | SLO | 99.99%, p99 under 30 s, measured from event in to first delivery attempt. Per-channel delivery success on the public status page. |
| 12 | Mobile | Swift and Kotlin, fully native. |

Hard floor (AI can never silence): app silent, crash loop, 5xx above
threshold, payments failing.

## Agent loop (answered 22 October 2026)

| # | Area | Decision |
|---|------|----------|
| D-1 | Agents | Both: our built-in helper plus MCP (and REST, signed webhooks) for the customer's own agent. |
| D-2 | Approval | Passkey (Face ID / fingerprint) for every risky fix. |
| D-3 | Who acts | Built-in safe fixes (undo an update, restart, add capacity) through host APIs; everything else goes to the customer's agent. |
| D-4 | State | One Durable Object per customer, after a load test. |
| D-5 | Watchdog | Same Cloudflare account, separate region. Accepted risk: a Cloudflare-wide outage silences both. |
| D-6 | Look | "Pager": warm paper, charcoal, LCD green, signal orange, hairline borders. |
| D-7 | Helper AI | Claude Opus 5.5, effort tuned per step; Jev stays the cheap first filter. |
| D-8 | Free AI | Free plan includes a monthly helper allowance; after it, the helper pauses to "tell me". Size open. |
| D-9 | Hosts | Top 25 hosts on launch day; list and API checks in docs/artifacts/pagerless.html#hosts. |

D-9 correction (22 Oct 2026, after API checks): alerts on all 25 hosts on day one; built-in fixes at each host's verified level. Lovable, Replit and Bolt have no undo/restart API (guided fix + agent hand-off). Deno Deploy is shutting down (~Apr 2027) and is replaced by Hugging Face Spaces.

## Prod (answered 22 October 2026)

| # | Area | Decision |
|---|------|----------|
| P-1 | Owner | Personal accounts for now; move to a company later. Risk: Critical Alerts and app ownership tie to the Apple account. |
| P-2 | Cloudflare | Existing shared account; every resource prefixed `pl-`, separate scoped tokens per environment, Terraform only. |
| P-2b | Cloudflare (22 Oct 2026) | Supersedes "Terraform only" for now: prod is created and deployed by `make deploy-prod` (infra/scripts/deploy.mjs) with the operator's own `wrangler login`, so no long-lived API token, Terraform state credential or secrets file exists. Third-party keys are typed into `wrangler secret put` prompts (`make prod-secrets`); generated platform secrets are backed up in the macOS Keychain. The Terraform roots in infra/ stay for when a custom domain and scoped CI tokens are wanted. |
| P-3 | Data | Global by default; EU customers can be pinned with Durable Object jurisdiction "eu". |
| P-4 | Durable work | Cloudflare Workflows plus an outbox in each AccountDO. Recorded exception to the "async on Temporal" rule. |
| P-5 | CI | Local only: `make ci` before every merge, enforced by a pre-push hook. Amended by O-6. |
| P-6 | Email | Resend in prod; shared Mailpit locally. |
| P-1b | Apple | Personal account; transfer to a company later (Critical Alerts carry-over unverified). |
| D-12 | Free plan | You + one backup (2 people); calls on your own Twilio (22 Oct 2026). |
| D-11 | Platforms | Web and iOS for now; Android deferred (22 Oct 2026). |
| D-10 | Build | Parallel agents per milestone, one PR each, review at milestone end. |

## Open source (answered 1 December 2026)

Plan: `docs/artifacts/open-source.html`.

| # | Area | Decision |
|---|------|----------|
| O-1 | License | AGPL-3.0-only for the repo; the SDKs (`sdk/*`) stay MIT so apps using them carry no copyleft duty. |
| O-2 | History | Publish the full git history. No secret may be in it: `make secrets` (gitleaks) runs first in `make ci`; reviewed non-secrets are listed in `.gitleaksignore`. |
| O-3 | Contributions | Developer Certificate of Origin: every commit signed off (`git commit -s`). No CLA. |
| O-4 | Community files | CONTRIBUTING, SECURITY and CODE_OF_CONDUCT are Markdown, the one exception to "docs are HTML", because GitHub only recognises them as .md. |
| O-5 | Name | Go public as Pagerless; no rename first. |
| O-6 | CI | Amends P-5: GitHub Actions runs `make ci` on every pull request (free for public repos, no secrets needed). The local pre-push hook stays. |
