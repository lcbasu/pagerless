# One-time bootstrap: the R2 buckets that hold Terraform state, and one bucket-scoped
# R2 credential per environment. Runs with LOCAL state (it cannot store its state in a
# bucket it is about to create). The local terraform.tfstate holds the state credentials:
# keep it in the password manager, never in git (infra/.gitignore). Losing it is
# recoverable: import the buckets and issue new tokens.
#
# Per-environment state buckets (pl-staging-tfstate, pl-prod-tfstate) rather than one
# shared bucket, so the staging state credential cannot read prod state, which contains
# the prod deploy token.

terraform {
  required_version = ">= 1.5.7, < 2.0.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28"
    }
  }
}

provider "cloudflare" {}

variable "account_id" {
  description = "Existing shared Cloudflare account ID (P-2). Set via TF_VAR_account_id."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "account_id must be a 32-character lowercase hex Cloudflare account ID."
  }
}

variable "environments" {
  type    = set(string)
  default = ["staging", "prod"]
}

variable "state_location_hint" {
  description = "R2 location hint for the state buckets. Null lets Cloudflare pick."
  type        = string
  default     = null
}

data "cloudflare_account_api_token_permission_groups_list" "all" {
  account_id = var.account_id
}

locals {
  permission_group_ids = {
    for g in data.cloudflare_account_api_token_permission_groups_list.all.result : g.name => g.id...
  }
}

resource "cloudflare_r2_bucket" "tfstate" {
  for_each = var.environments

  account_id    = var.account_id
  name          = "pl-${each.key}-tfstate"
  location      = var.state_location_hint
  storage_class = "Standard"

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_r2_bucket_lifecycle" "tfstate" {
  for_each = var.environments

  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.tfstate[each.key].name

  rules = [{
    id                                 = "abort-stale-multipart"
    enabled                            = true
    conditions                         = { prefix = "" }
    abort_multipart_uploads_transition = { condition = { type = "Age", max_age = 86400 } }
  }]
}

# R2 S3 credential = an account token scoped to one bucket.
# Access Key ID = token id; Secret Access Key = SHA-256 of the token value.
resource "cloudflare_account_token" "tfstate" {
  for_each = var.environments

  account_id = var.account_id
  name       = "pl-${each.key}-tfstate"

  policies = [{
    effect            = "allow"
    permission_groups = [{ id = local.permission_group_ids["Workers R2 Storage Bucket Item Write"][0] }]
    resources = jsonencode({
      "com.cloudflare.edge.r2.bucket.${var.account_id}_default_${cloudflare_r2_bucket.tfstate[each.key].name}" = "*"
    })
  }]
}

output "state_endpoint" {
  description = "-backend-config=endpoint=... for the env roots."
  value       = "https://${var.account_id}.r2.cloudflarestorage.com"
}

output "state_access_key_id" {
  description = "Environment => AWS_ACCESS_KEY_ID for that environment's state bucket."
  value       = { for e, t in cloudflare_account_token.tfstate : e => t.id }
}

output "state_secret_access_key" {
  description = "Environment => AWS_SECRET_ACCESS_KEY (sha256 of the token value)."
  value       = { for e, t in cloudflare_account_token.tfstate : e => sha256(t.value) }
  sensitive   = true
}
