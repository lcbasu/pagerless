.PHONY: install dev test typecheck lint fmt e2e drill ci hooks deploy-prod-plan deploy-prod

install:
	pnpm install

## Local stack: Workers (wrangler dev), web, sample shop, fake host, fake Twilio, shared Mailpit.
dev:
	./scripts/dev.sh

test:
	pnpm -r --if-present test
	node --test infra/scripts/*.test.mjs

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

## Deploy (P-2): Terraform + wrangler, all from code. Inputs in infra/.env.prod (template infra/prod.env.example).
## 1) make deploy-prod-plan   review the Terraform plan   2) make deploy-prod   apply it, deploy, smoke-test
## WATCHDOG=1 make deploy-prod also deploys the watchdog (needs CANARY_INGEST_KEY).
deploy-prod-plan:
	node infra/scripts/deploy.mjs prod plan

deploy-prod:
	node infra/scripts/deploy.mjs prod apply
