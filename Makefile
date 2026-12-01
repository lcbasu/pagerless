.PHONY: install dev test typecheck lint fmt e2e drill ci secrets hooks deploy-prod prod-secrets publish-sdk-js publish-sdk-go publish-sdk-python publish-sdk-swift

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

## Every commit in history, scanned for secrets (the repo is going public).
## Known non-secrets (test fixtures) are listed with a reason in .gitleaksignore.
secrets:
	@command -v gitleaks >/dev/null || { echo "gitleaks is not installed: brew install gitleaks"; exit 1; }
	gitleaks git --no-banner --redact .

## P-5: CI is local. The pre-push hook runs this.
ci: secrets lint typecheck test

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

## make publish-sdk-swift SWIFT_VERSION=0.1.0: builds, tests and leak-checks sdk/swift, then pushes it as a
##   clean snapshot to the public repo github.com/lcbasu/pagerless-swift with tag <version> (SPM reads tags).
SWIFT_VERSION ?= 0.1.0
publish-sdk-swift:
	scripts/publish-sdk-swift.sh $(SWIFT_VERSION)

## make publish-sdk-python: type-checks and tests sdk/python, builds the sdist and wheel, leak-checks
##   both, then uploads them as "pagerless" on PyPI. twine asks for your token (or reads ~/.pypirc /
##   TWINE_PASSWORD); nothing is stored in the repo. Tools go in sdk/python/.venv-release.
PY_SDK := sdk/python
PY_VENV := $(PY_SDK)/.venv-release
publish-sdk-python:
	@v=$$(sed -n 's/^version = "\(.*\)"/\1/p' $(PY_SDK)/pyproject.toml); \
	  grep -q "VERSION = \"$$v\"" $(PY_SDK)/src/pagerless/_version.py || { echo "Version mismatch: pyproject.toml says $$v, src/pagerless/_version.py differs."; exit 1; }; \
	  if curl -fsS -o /dev/null "https://pypi.org/pypi/pagerless/$$v/json"; then echo "pagerless $$v is already on PyPI. Bump pyproject.toml and src/pagerless/_version.py."; exit 1; fi
	test -x $(PY_VENV)/bin/python || python3 -m venv $(PY_VENV)
	$(PY_VENV)/bin/python -m pip install -q --upgrade pip -r $(PY_SDK)/requirements-dev.txt
	cd $(PY_SDK) && .venv-release/bin/python -m mypy
	cd $(PY_SDK) && .venv-release/bin/python -m pytest
	rm -rf $(PY_SDK)/dist
	cd $(PY_SDK) && .venv-release/bin/python -m build
	cd $(PY_SDK) && .venv-release/bin/python scripts/leak_check.py dist/*.whl dist/*.tar.gz
	cd $(PY_SDK) && .venv-release/bin/python -m twine check --strict dist/*
	cd $(PY_SDK) && .venv-release/bin/python -m twine upload dist/*

## make publish-sdk-dart: leak-checks, analyzes and tests sdk/dart with Flutter, dry-runs, then
##   publishes it as "pagerless" on pub.dev. `dart pub publish` asks you to sign in to pub.dev in
##   the browser the first time; nothing is stored in the repo.
.PHONY: publish-sdk-dart
DART_SDK := sdk/dart
publish-sdk-dart:
	@command -v flutter >/dev/null 2>&1 || { echo "Flutter is not installed (https://docs.flutter.dev/get-started/install)."; exit 1; }
	@command -v dart >/dev/null 2>&1 || { echo "dart is not on PATH (it ships with Flutter: flutter/bin)."; exit 1; }
	@v=$$(sed -n 's/^version: //p' $(DART_SDK)/pubspec.yaml); \
	  grep -q "sdkVersion = '$$v'" $(DART_SDK)/lib/src/version.dart || { echo "Version mismatch: pubspec.yaml says $$v, lib/src/version.dart differs."; exit 1; }; \
	  if curl -fsS -o /dev/null "https://pub.dev/api/packages/pagerless/versions/$$v"; then echo "pagerless $$v is already on pub.dev. Bump pubspec.yaml, lib/src/version.dart and CHANGELOG.md."; exit 1; fi
	@tmp=$$(mktemp -d); rsync -a --exclude .dart_tool --exclude build --exclude pubspec.lock $(DART_SDK)/ $$tmp/; \
	  node sdk/js/scripts/leak-check.mjs $$tmp; status=$$?; rm -rf $$tmp; exit $$status
	cd $(DART_SDK) && flutter pub get
	cd $(DART_SDK) && flutter analyze
	cd $(DART_SDK) && flutter test
	cd $(DART_SDK) && dart pub publish --dry-run
	cd $(DART_SDK) && dart pub publish

## make publish-sdk-android: tests sdk/android (core on the JVM, Android glue with Robolectric),
##   leak-checks the sources and the built AAR/JAR contents, then uploads dev.pagerless:pagerless-core,
##   pagerless-android and pagerless-compose to Maven Central and hands them to the Central Portal
##   (publish them at central.sonatype.com → Deployments). Needs the Android SDK (ANDROID_HOME) and,
##   in ~/.gradle/gradle.properties or the environment: signingKey/SIGNING_KEY,
##   signingPassword/SIGNING_PASSWORD, centralUsername/CENTRAL_USERNAME,
##   centralPassword/CENTRAL_PASSWORD. Nothing is stored in the repo.
.PHONY: publish-sdk-android
AND_SDK := sdk/android
publish-sdk-android:
	@test -n "$$ANDROID_HOME$$ANDROID_SDK_ROOT" || grep -q '^sdk.dir=' $(AND_SDK)/local.properties 2>/dev/null || { echo "Android SDK not found. Set ANDROID_HOME (Android Studio → Settings → Android SDK)."; exit 1; }
	@v=$$(sed -n 's/^VERSION_NAME=//p' $(AND_SDK)/gradle.properties); \
	  grep -q "VERSION = \"$$v\"" $(AND_SDK)/pagerless-core/src/main/kotlin/dev/pagerless/core/Client.kt || { echo "Version mismatch: gradle.properties says $$v, Sdk.VERSION in Client.kt differs."; exit 1; }; \
	  if curl -fsS -o /dev/null "https://repo1.maven.org/maven2/dev/pagerless/pagerless-android/$$v/pagerless-android-$$v.pom"; then echo "pagerless-android $$v is already on Maven Central. Bump VERSION_NAME and Sdk.VERSION."; exit 1; fi
	cd $(AND_SDK) && ./gradlew clean test
	rm -rf $(AND_SDK)/build/leak-src && mkdir -p $(AND_SDK)/build/leak-src
	rsync -a --exclude build --exclude .gradle --exclude .kotlin --exclude local.properties --exclude '*.jar' $(AND_SDK)/ $(AND_SDK)/build/leak-src/
	node sdk/js/scripts/leak-check.mjs $(AND_SDK)/build/leak-src
	cd $(AND_SDK) && ./gradlew publishAllPublicationsToStagingRepository
	rm -rf $(AND_SDK)/build/leak && mkdir -p $(AND_SDK)/build/leak
	cd $(AND_SDK)/build && for f in $$(find staging-repo -name '*.aar' -o -name '*.jar'); do \
	  d=leak/$$(basename $$f); mkdir -p $$d && unzip -q -o $$f -d $$d; \
	  if [ -f $$d/classes.jar ]; then unzip -q -o $$d/classes.jar -d $$d/classes && rm $$d/classes.jar; fi; \
	done; cp $$(find staging-repo -name '*.pom') leak/
	node sdk/js/scripts/leak-check.mjs $(AND_SDK)/build/leak
	cd $(AND_SDK) && ./gradlew publishAllPublicationsToCentralRepository
	cd $(AND_SDK) && ./gradlew releaseToCentral
