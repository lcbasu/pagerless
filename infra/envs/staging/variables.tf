variable "account_id" {
  description = "Existing shared Cloudflare account ID (P-2). Set via TF_VAR_account_id."
  type        = string
}

variable "zone_id" {
  description = "Zone for Pagerless hostnames; null until the codename domain exists (task 12)."
  type        = string
  default     = null
}

variable "domains" {
  description = "Worker key => hostname. Placeholder: empty until the domain exists."
  type        = map(string)
  default     = {}
}

variable "workers_dev_enabled" {
  description = "Staging keeps *.workers.dev on so it is reachable before a domain exists."
  type        = bool
  default     = true
}

variable "audit_location_hint" {
  type    = string
  default = null
}

variable "audit_retention_days" {
  description = "Staging audit data is disposable."
  type        = number
  default     = 30
}

variable "audit_lock_days" {
  description = "No WORM lock in staging, so test data can be wiped."
  type        = number
  default     = 0
}

variable "enable_eu" {
  type    = bool
  default = false
}

variable "deploy_token_expires_on" {
  type    = string
  default = null
}
