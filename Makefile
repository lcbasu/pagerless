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
	pnpm --filter @pagerless/e2e test

## Failure drills: AI down, core down, channel revoked.
drill:
	pnpm --filter @pagerless/e2e drill

## P-5: CI is local. The pre-push hook runs this.
ci: lint typecheck test

hooks:
	git config core.hooksPath scripts/git-hooks
