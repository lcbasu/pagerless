# One account-owned deploy token per environment (P-2), used by `wrangler deploy --env <env>`.
#
# Honest limits (see infra/README.html, "Token scope"):
# - Workers Scripts, KV, Queues and Workflows permissions can only be granted per account,
#   not per resource name. Cloudflare has no "pl-*" wildcard for these. A staging deploy
#   token can therefore write prod Workers and every other product's Workers on the account.
#   What separation buys: independent revocation, rotation, audit-log attribution and
#   blast-radius-by-convention; not an enforced boundary.
# - R2 object access CAN be scoped to named buckets, so the token only reads/writes this
#   environment's buckets.
# - Workers Routes is zone-scoped; it is limited to the Pagerless zone when zone_id is set.

data "cloudflare_account_api_token_permission_groups_list" "all" {
  account_id = var.account_id
}

locals {
  # Name -> ID. Grouped (`...`) because a name can appear under more than one scope;
  # the first match is used. A missing name fails the plan loudly (no default).
  permission_group_ids = {
    for g in data.cloudflare_account_api_token_permission_groups_list.all.result : g.name => g.id...
  }

  account_permission_names = [
    "Workers Scripts Write",
    "Workers KV Storage Write",
    "Queues Write",
    "Workers Tail Read",
    "Account Settings Read",
  ]

  r2_bucket_permission_names = ["Workers R2 Storage Bucket Item Write"]

  zone_permission_names = ["Workers Routes Write"]

  account_resource = jsonencode({ "com.cloudflare.api.account.${var.account_id}" = "*" })

  # Bucket-scoped R2 resource keys: com.cloudflare.edge.r2.bucket.<account>_<jurisdiction>_<bucket>.
  r2_bucket_resources = jsonencode({
    for k, b in local.audit_buckets :
    "com.cloudflare.edge.r2.bucket.${var.account_id}_${b.jurisdiction}_${b.name}" => "*"
  })

  deploy_policies = concat(
    [
      {
        effect            = "allow"
        permission_groups = [for n in local.account_permission_names : { id = local.permission_group_ids[n][0] }]
        resources         = local.account_resource
      },
      {
        effect            = "allow"
        permission_groups = [for n in local.r2_bucket_permission_names : { id = local.permission_group_ids[n][0] }]
        resources         = local.r2_bucket_resources
      },
    ],
    var.zone_id == null ? [] : [
      {
        effect            = "allow"
        permission_groups = [for n in local.zone_permission_names : { id = local.permission_group_ids[n][0] }]
        resources         = jsonencode({ "com.cloudflare.api.account.zone.${var.zone_id}" = "*" })
      },
    ],
  )
}

resource "cloudflare_account_token" "deploy" {
  account_id = var.account_id
  name       = "${local.prefix}-deploy"
  expires_on = var.deploy_token_expires_on
  policies   = local.deploy_policies

  condition = length(var.deploy_token_allowed_cidrs) == 0 ? null : {
    request_ip = { in = var.deploy_token_allowed_cidrs, not_in = null }
  }
}
