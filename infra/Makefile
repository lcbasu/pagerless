# Pagerless infra (P-2: existing shared Cloudflare account, Terraform only).
# Offline:  make -C infra fmt | fmt-check | validate
# Needs creds (see README.html):  init-<env> | plan-<env> | apply-<env> | bootstrap-*
#   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, and for env roots
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY from the bootstrap outputs.

TF    ?= terraform
ROOTS := bootstrap envs/staging envs/prod
ENVS  := staging prod

export TF_VAR_account_id ?= $(CLOUDFLARE_ACCOUNT_ID)
export TF_IN_AUTOMATION := 1

# init-%/plan-%/apply-% stay out of .PHONY: GNU make skips pattern rules for phony targets.
.PHONY: help fmt fmt-check validate lock bootstrap-plan bootstrap-apply need-creds need-state-creds

help:
	@grep -E '^#' Makefile | sed 's/^# \{0,1\}//'

fmt:
	$(TF) fmt -recursive .

fmt-check:
	$(TF) fmt -recursive -check -diff .

## Offline: no backend, no credentials. Validates every root and, through them, the module.
validate: fmt-check
	@set -e; for r in $(ROOTS); do \
	  echo "== validate $$r"; \
	  $(TF) -chdir=$$r init -backend=false -input=false -no-color >/dev/null; \
	  $(TF) -chdir=$$r validate -no-color; \
	done

## Refresh provider lock files for the platforms we run on (needs network, no creds).
lock:
	@set -e; for r in $(ROOTS); do \
	  $(TF) -chdir=$$r init -backend=false -input=false >/dev/null; \
	  $(TF) -chdir=$$r providers lock -platform=darwin_arm64 -platform=linux_amd64 -platform=linux_arm64; \
	done

need-creds:
	@test -n "$(CLOUDFLARE_API_TOKEN)" || { echo "CLOUDFLARE_API_TOKEN is not set" >&2; exit 1; }
	@test -n "$(CLOUDFLARE_ACCOUNT_ID)" || { echo "CLOUDFLARE_ACCOUNT_ID is not set" >&2; exit 1; }

need-state-creds: need-creds
	@test -n "$(AWS_ACCESS_KEY_ID)" || { echo "AWS_ACCESS_KEY_ID (R2 state credential) is not set" >&2; exit 1; }
	@test -n "$(AWS_SECRET_ACCESS_KEY)" || { echo "AWS_SECRET_ACCESS_KEY (R2 state credential) is not set" >&2; exit 1; }

bootstrap-plan: need-creds
	$(TF) -chdir=bootstrap init -input=false
	$(TF) -chdir=bootstrap plan -input=false

bootstrap-apply: need-creds
	$(TF) -chdir=bootstrap init -input=false
	$(TF) -chdir=bootstrap apply -input=false

init-%: need-state-creds
	$(TF) -chdir=envs/$* init -input=false -reconfigure \
	  -backend-config=endpoint=https://$(CLOUDFLARE_ACCOUNT_ID).r2.cloudflarestorage.com

plan-%: init-%
	$(TF) -chdir=envs/$* plan -input=false -out=$*.tfplan

apply-%: need-state-creds
	@test -f envs/$*/$*.tfplan || { echo "run make plan-$* first; apply only applies a reviewed plan" >&2; exit 1; }
	$(TF) -chdir=envs/$* apply -input=false $*.tfplan
	@rm -f envs/$*/$*.tfplan
