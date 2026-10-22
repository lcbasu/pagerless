output "worker_names" { value = module.pagerless.worker_names }
output "kv_keys_namespace_id" { value = module.pagerless.kv_keys_namespace_id }
output "kv_keys_eu_namespace_id" { value = module.pagerless.kv_keys_eu_namespace_id }
output "ingest_queue_name" { value = module.pagerless.ingest_queue_name }
output "ingest_dlq_name" { value = module.pagerless.ingest_dlq_name }
output "audit_bucket_names" { value = module.pagerless.audit_bucket_names }
output "custom_domains" { value = module.pagerless.custom_domains }
output "deploy_token_id" { value = module.pagerless.deploy_token_id }

output "deploy_token" {
  value     = module.pagerless.deploy_token
  sensitive = true
}

output "platform_secrets" {
  value     = module.pagerless.platform_secrets
  sensitive = true
}
