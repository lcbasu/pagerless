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
  description = "Prod is reachable only through custom domains."
  type        = bool
  default     = false
}

variable "audit_location_hint" {
  type    = string
  default = null
}

variable "audit_retention_days" {
  description = "0 keeps the audit log forever. Retention is an open product decision."
  type        = number
  default     = 0
}

variable "audit_lock_days" {
  description = "WORM lock on the audit chain. 365 days protects it from deletion by any token, including ours."
  type        = number
  default     = 365
}

variable "enable_eu" {
  description = "EU twins of the audit bucket and KEYS (P-3). Off until EU pinning ships in code."
  type        = bool
  default     = false
}

variable "deploy_token_expires_on" {
  description = "Set an RFC 3339 expiry before the first prod apply and rotate with -replace."
  type        = string
  default     = null
}
