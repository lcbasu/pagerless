# Values wrangler configs need (copy into each package's wrangler env block).

output "worker_names" {
  description = "Worker key => Worker name; set as `name` in each wrangler env block."
  value       = { for k, w in cloudflare_worker.this : k => w.name }
}

output "kv_keys_namespace_id" {
  description = "ID for the KEYS kv_namespaces binding (api, ingest)."
  value       = cloudflare_workers_kv_namespace.keys.id
}

output "kv_keys_eu_namespace_id" {
  description = "ID of the EU KEYS namespace, or null."
  value       = var.enable_eu ? cloudflare_workers_kv_namespace.keys_eu[0].id : null
}

output "ingest_queue_name" {
  description = "Queue for the INGEST_QUEUE producer (ingest) and consumer (core)."
  value       = cloudflare_queue.ingest_events.queue_name
}

output "ingest_dlq_name" {
  description = "dead_letter_queue for core's queue consumer."
  value       = cloudflare_queue.ingest_events_dlq.queue_name
}

output "audit_bucket_names" {
  description = "Bucket key (global, eu) => R2 bucket name for the AUDIT binding."
  value       = { for k, b in cloudflare_r2_bucket.audit : k => b.name }
}

output "custom_domains" {
  description = "Worker key => hostname actually attached."
  value       = { for k, d in cloudflare_workers_custom_domain.this : k => d.hostname }
}

output "deploy_token_id" {
  description = "ID of the per-environment deploy token."
  value       = cloudflare_account_token.deploy.id
}

output "deploy_token" {
  description = "Deploy token for `CLOUDFLARE_API_TOKEN` when running wrangler deploy --env <env>. Read with `terraform output -raw deploy_token`."
  value       = cloudflare_account_token.deploy.value
  sensitive   = true
}

output "platform_secrets" {
  description = "Generated platform secrets for `wrangler secret`. Read only by infra/scripts/deploy.mjs."
  sensitive   = true
  value = {
    SECRETS_MASTER_KEY = random_bytes.secrets_master_key.base64
    CANARY_ACK_SECRET  = random_password.canary_ack_secret.result
    OPERATOR_ACK_TOKEN = random_password.operator_ack_token.result
  }
}
