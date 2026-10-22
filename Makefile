.PHONY: install dev test typecheck lint fmt e2e drill ci hooks

install:
	pnpm install

## Local stack: Workers (wrangler dev), web, sample shop, fake host, fake Twilio, shared Mailpit.
dev:
	./scripts/dev.sh

test:
	pnpm -r --if-present test

typecheck:
	pnpm -r --if-present typecheck

lint:
	pnpm exec biome check .

fmt:
	pnpm exec biome check --write .

## Maya's night, scripted and asserted. Needs `make dev` running.
e2e:
	pnpm --filter @pagerless/e2e e2e

## Failure drills: AI down, core down, channel revoked. Needs `make dev` and a seeded account.
## Freezes the api session for ~1 min and restarts it twice (log: dev/e2e/.data/api-session.log).
drill:
	pnpm --filter @pagerless/e2e drill

## P-5: CI is local. The pre-push hook runs this.
ci: lint typecheck test

hooks:
	git config core.hooksPath scripts/git-hooks
