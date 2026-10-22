# Pagerless on the existing shared Cloudflare account (P-2).
# Every name is pl-<env>-<thing>, so a resource's owner and environment are visible
# in the dashboard and in `wrangler` output next to the other products on the account.

locals {
  prefix = "pl-${var.environment}"

  # Deploy targets. Terraform owns the Worker (name, settings); wrangler owns the code,
  # bindings, Durable Object migrations, Workflows, queue consumers and cron triggers.
  # Each wrangler env block must set `name` to the value below, because wrangler's
  # default env naming would be pl-api-prod, not pl-prod-api.
  workers = {
    api      = "${local.prefix}-api"
    ingest   = "${local.prefix}-ingest"
    core     = "${local.prefix}-core"
    deliver  = "${local.prefix}-deliver"
    watchdog = "${local.prefix}-watchdog"
    web      = "${local.prefix}-web"
  }

  tags = ["pagerless", "env-${var.environment}"]
}

# ---------------------------------------------------------------- KV

# Binding KEYS (packages/schema Bindings.keys): sha256(ingest key) -> { accountId, projectId, revoked }.
# Written by api, read by ingest.
resource "cloudflare_workers_kv_namespace" "keys" {
  account_id = var.account_id
  title      = "${local.prefix}-keys"
}

resource "cloudflare_workers_kv_namespace" "keys_eu" {
  count        = var.enable_eu ? 1 : 0
  account_id   = var.account_id
  title        = "${local.prefix}-keys-eu"
  jurisdiction = "eu"
}

# ---------------------------------------------------------------- Queues

# Binding INGEST_QUEUE: ingest produces, core consumes. The consumer (batch size,
# retries, dead_letter_queue = the DLQ below) is declared in core's wrangler config,
# because Cloudflare requires the consumer Worker's code to exist first.
resource "cloudflare_queue" "ingest_events" {
  account_id = var.account_id
  queue_name = "${local.prefix}-ingest-events"

  settings = {
    message_retention_period = var.ingest_queue_retention_seconds
  }
}

# Messages that exhaust core's retries land here instead of being dropped.
# Nothing consumes it automatically: a non-empty DLQ is an alert, never a silent loss.
resource "cloudflare_queue" "ingest_events_dlq" {
  account_id = var.account_id
  queue_name = "${local.prefix}-ingest-events-dlq"

  settings = {
    message_retention_period = 1209600 # 14 days, the maximum, to give time to replay
  }
}

# ---------------------------------------------------------------- Workers (deploy targets)

resource "cloudflare_worker" "this" {
  for_each = local.workers

  account_id = var.account_id
  name       = each.value
  tags       = concat(local.tags, ["svc-${each.key}"])

  subdomain = {
    enabled          = var.workers_dev_enabled
    previews_enabled = var.workers_dev_enabled
  }

  observability = {
    enabled            = true
    head_sampling_rate = 1
    logs = {
      enabled            = true
      invocation_logs    = true
      head_sampling_rate = 1
    }
  }
}
