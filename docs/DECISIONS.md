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
| 8 | Timing | Dogfood on Rivane, driffle and 2500 first; public launch after Neo is live. |
| 9 | Name | "Pagerless" is a codename. Final name before launch, with the .com free and a clean trademark search. |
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
