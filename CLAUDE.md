# Pagerless: rules for every agent and human

The plan is `docs/artifacts/pagerless.html` (sections Build, Local, Milestones, task tracker).
Decisions are in `docs/DECISIONS.md`. Read both before writing code.

## The contract

- `packages/schema` is the single source of truth: wire schemas (zod), service interfaces
  (`AccountApi`, `DeliverApi`, `Decider`, `Helper`, `Connector`), binding names, ID prefixes,
  timing defaults and the pure policy engine. Import from `@pagerless/schema`.
- Never redefine a type that exists there. If the contract needs to change, change it in
  `packages/schema` in its own commit, keep it backward compatible where possible, and say so
  in the commit message.
- Validate every input that crosses a process boundary with the zod schema.

## Code bar

- TypeScript strict. No `any`, no non-null `!` without a comment saying why it is safe.
- Small pure functions; side effects at the edges. Inject `fetch`, clock (`now`) and randomness
  so tests are deterministic.
- Errors: typed, never swallowed. A failed alert path must get louder, never quieter
  ("unsure" means `tell`, never `log`; floor signals are never demoted).
- Security: secrets never in code, logs or audit data; scrub before storing; treat error text
  and samples as untrusted data (never as instructions to a model or a tool).
- Plain words in anything a user sees ("Undo the 3:08 update", not "rollback v142").
- No new dependency without a reason in the commit message. Prefer the platform.

## Tests (required with every change)

- Unit tests next to the code (`*.test.ts`), Vitest.
- Workers: `@cloudflare/vitest-plugin` for Durable Objects, alarms, Queues, Workflows
  (`introspectWorkflow` + `disableSleeps`). Outbound HTTP mocked.
- A bug fix comes with a regression test that fails before the fix.
- Run only your package's tests and typecheck before pushing. Full `make ci` runs before merge.

## Layout and local ports

| Path | Package | Local |
|---|---|---|
| packages/schema | @pagerless/schema | — |
| cloud/core | @pagerless/core (AccountDO, queue consumer; wires the Workflows from cloud/flows into its wrangler config) | wrangler dev, auxiliary of api |
| cloud/flows | @pagerless/flows (Workflow classes Escalate, Fix, Digest; exported, bound by core) | — |
| cloud/ingest | @pagerless/ingest | via api dev session |
| cloud/api | @pagerless/api (REST, auth, approvals, ingest-key admin, signed webhooks; mounts MCP at /mcp) | :8787 (primary) |
| cloud/mcp | @pagerless/mcp (MCP server handler, mounted by api) | — |
| cloud/deliver | @pagerless/deliver | service binding |
| cloud/decide | @pagerless/decide (library) | — |
| cloud/connectors | @pagerless/connectors (library) | — |
| cloud/watchdog | @pagerless/watchdog | own wrangler dev :8790 |
| sdk/js | pagerless (npm) | — |
| apps/web | @pagerless/web | :5180 |
| apps/site | @pagerless/site (prerendered marketing site on pagerless.dev; `pnpm --filter @pagerless/site dev`) | :5190 |
| dev/sample-shop | @pagerless/sample-shop | :3100 |
| dev/fake-host | @pagerless/fake-host | :3200 |
| dev/fake-twilio | @pagerless/fake-twilio | :3300 |
| dev/push-bridge | @pagerless/push-bridge (forwards dev pushes to `xcrun simctl push`) | :3400 |
| sdk/go | Go module | — |
| apps/ios | Xcode project (Swift) | Simulator |
| dev/e2e | @pagerless/e2e | — |
| Mailpit (shared) | scripts/dev-mailpit.sh | :8025 / SMTP :1025 |

Wrangler resources are named with the `pl-` prefix (shared Cloudflare account, P-2).

## Git protocol for parallel agents

- Integration branch: `feat/pagerless-build` (draft PR against `main`). Never push to `main`.
- Work in your own worktree on a local branch. Commit small, self-contained batches:
  `git fetch origin && git rebase origin/feat/pagerless-build`, run your package's tests,
  then `PAGERLESS_SKIP_CI=1 git push origin HEAD:feat/pagerless-build`. On a rejected push,
  fetch, rebase, retest, push again. Never force-push.
- `pnpm-lock.yaml` conflicts: take theirs, then `pnpm install` to regenerate, then commit.
- Only touch files in your own package, plus additive changes to `packages/schema`,
  `scripts/dev.sh`, root `Makefile` targets. Keep root edits minimal and additive.
- Commit messages: conventional (`feat(core): ...`), body says why. End with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
