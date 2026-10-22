variable "account_id" {
  description = "Cloudflare account ID of the existing shared account (P-2)."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "account_id must be a 32-character lowercase hex Cloudflare account ID."
  }
}

variable "environment" {
  description = "Environment name. Every resource is named pl-<environment>-<thing>."
  type        = string

  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be \"staging\" or \"prod\"."
  }
}

variable "zone_id" {
  description = "Zone ID that serves Pagerless hostnames. Null until the codename domain is chosen (task 12); custom domains and the zone-scoped token policy are skipped while null."
  type        = string
  default     = null
}

variable "domains" {
  description = "Custom domains, Worker key => hostname, e.g. { api = \"api.staging.example.com\" }. Keys must be Workers in this module. Empty = no custom domains (placeholder until the domain exists)."
  type        = map(string)
  default     = {}

  validation {
    condition     = alltrue([for k in keys(var.domains) : contains(["api", "ingest", "core", "deliver", "watchdog", "web"], k)])
    error_message = "domains keys must be one of: api, ingest, core, deliver, watchdog, web."
  }
}

variable "workers_dev_enabled" {
  description = "Expose *.workers.dev URLs. Off by default: traffic only through custom domains."
  type        = bool
  default     = false
}

variable "audit_location_hint" {
  description = "R2 location hint for the audit bucket (apac, eeur, enam, weur, wnam, oc). Null lets Cloudflare pick."
  type        = string
  default     = null
}

variable "audit_ia_after_days" {
  description = "Move audit objects to Infrequent Access after this many days. 0 disables the transition."
  type        = number
  default     = 30
}

variable "audit_retention_days" {
  description = "Delete audit objects after this many days. 0 keeps them forever. Retention is an open product decision; see infra/README.html."
  type        = number
  default     = 0
}

variable "audit_lock_days" {
  description = "R2 bucket lock (WORM): objects cannot be deleted or overwritten for this many days. 0 disables the lock."
  type        = number
  default     = 0
}

variable "enable_eu" {
  description = "Create EU-jurisdiction twins of the audit bucket and KEYS namespace for customers pinned to the EU (P-3)."
  type        = bool
  default     = false
}

variable "ingest_queue_retention_seconds" {
  description = "Seconds an unconsumed ingest message is kept. Max 1209600 (14 days) on Workers Paid."
  type        = number
  default     = 345600 # 4 days, the Queues default
}

variable "deploy_token_expires_on" {
  description = "RFC 3339 expiry for the per-environment deploy token, e.g. 2027-01-31T00:00:00Z. Null = no expiry (not recommended for prod)."
  type        = string
  default     = null
}

variable "deploy_token_allowed_cidrs" {
  description = "If non-empty, the deploy token only works from these client IP ranges."
  type        = list(string)
  default     = []
}
