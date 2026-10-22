.PHONY: install dev test typecheck lint fmt e2e drill ci hooks deploy-prod prod-secrets publish-sdk-js publish-sdk-go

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

## Deploy (P-2b): your own `wrangler login`, no API token or secrets file. Settings in infra/prod.json.
## make deploy-prod: create what's missing, deploy every Worker + web, smoke-test. Rerunnable.
## make prod-secrets: run in your own terminal; wrangler asks for each third-party key (hidden).
## WATCHDOG=1 on either also covers the watchdog.
deploy-prod:
	node infra/scripts/deploy.mjs prod

prod-secrets:
	node infra/scripts/secrets.mjs prod

## SDK releases: the owner runs these. No tokens in the repo.
## make publish-sdk-js: tests, builds and publishes sdk/js as "pagerless" on npm with your own
##   `npm login`. pnpm publish (not npm publish) so the workspace:* dev dependency is rewritten.
## make publish-sdk-go VERSION=v0.2.0: vets, tests and leak-checks sdk/go (core and adapter modules), then pushes it as a clean
##   snapshot (no private history) to the public repo github.com/lcbasu/pagerless-go with tag <version>.
publish-sdk-js:
	@npm whoami >/dev/null 2>&1 || { echo "Not logged in to npm. Run: npm login"; exit 1; }
	@v=$$(node -p 'require("./sdk/js/package.json").version'); \
	  if npm view "pagerless@$$v" version >/dev/null 2>&1; then echo "pagerless@$$v is already on npm. Bump sdk/js/package.json and src/version.ts."; exit 1; fi
	pnpm --filter ./sdk/js typecheck
	pnpm --filter ./sdk/js test
	pnpm --filter ./sdk/js build
	cd sdk/js && node scripts/leak-check.mjs
	cd sdk/js && pnpm publish --access public --no-git-checks

VERSION ?= v0.2.0
publish-sdk-go:
	scripts/publish-sdk-go.sh $(VERSION)
