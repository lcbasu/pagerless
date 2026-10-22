# Thin root for staging. All resources live in ../../modules/pagerless.
# Credentials come from the environment only, never from files in this repo:
#   CLOUDFLARE_API_TOKEN                      Terraform runner token (infra/README.html)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY R2 S3 credentials for pl-staging-tfstate
#   TF_VAR_account_id                         set by infra/Makefile from CLOUDFLARE_ACCOUNT_ID

terraform {
  required_version = ">= 1.5.7, < 2.0.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Remote state in R2 through the S3 API. Partial config: the account-specific
  # endpoint is passed by `make -C infra init-staging`
  # (-backend-config=endpoint=https://<account_id>.r2.cloudflarestorage.com).
  # Argument names are the Terraform 1.5 ones; on >= 1.10 switch to endpoints.s3,
  # use_path_style and use_lockfile = true (R2 supports the conditional writes it needs).
  backend "s3" {
    bucket                      = "pl-staging-tfstate"
    key                         = "staging/terraform.tfstate"
    region                      = "auto"
    force_path_style            = true
    skip_credentials_validation = true
    skip_region_validation      = true
    skip_metadata_api_check     = true
  }
}

provider "cloudflare" {}

module "pagerless" {
  source = "../../modules/pagerless"

  account_id  = var.account_id
  environment = "staging"
  zone_id     = var.zone_id
  domains     = var.domains

  workers_dev_enabled     = var.workers_dev_enabled
  audit_location_hint     = var.audit_location_hint
  audit_retention_days    = var.audit_retention_days
  audit_lock_days         = var.audit_lock_days
  enable_eu               = var.enable_eu
  deploy_token_expires_on = var.deploy_token_expires_on
}
