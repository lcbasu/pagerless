# Binding AUDIT (packages/schema Bindings.auditBucket): hash-chained audit log.
# The global bucket serves everyone; the EU twin exists only when enable_eu = true (P-3).

locals {
  audit_buckets = merge(
    { global = { name = "${local.prefix}-audit", jurisdiction = "default", location = var.audit_location_hint } },
    var.enable_eu ? { eu = { name = "${local.prefix}-audit-eu", jurisdiction = "eu", location = null } } : {},
  )

  audit_lifecycle_rules = concat(
    [{
      id                                 = "abort-stale-multipart"
      enabled                            = true
      conditions                         = { prefix = "" }
      abort_multipart_uploads_transition = { condition = { type = "Age", max_age = 86400 } }
      delete_objects_transition          = null
      storage_class_transitions          = null
    }],
    var.audit_ia_after_days > 0 ? [{
      id                                 = "infrequent-access"
      enabled                            = true
      conditions                         = { prefix = "" }
      abort_multipart_uploads_transition = null
      delete_objects_transition          = null
      storage_class_transitions = [{
        condition     = { type = "Age", max_age = var.audit_ia_after_days * 86400, date = null }
        storage_class = "InfrequentAccess"
      }]
    }] : [],
    var.audit_retention_days > 0 ? [{
      id                                 = "expire"
      enabled                            = true
      conditions                         = { prefix = "" }
      abort_multipart_uploads_transition = null
      delete_objects_transition          = { condition = { type = "Age", max_age = var.audit_retention_days * 86400, date = null } }
      storage_class_transitions          = null
    }] : [],
  )
}

resource "cloudflare_r2_bucket" "audit" {
  for_each = local.audit_buckets

  account_id    = var.account_id
  name          = each.value.name
  jurisdiction  = each.value.jurisdiction
  location      = each.value.location
  storage_class = "Standard"
}

resource "cloudflare_r2_bucket_lifecycle" "audit" {
  for_each = local.audit_buckets

  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.audit[each.key].name
  jurisdiction = each.value.jurisdiction
  rules        = local.audit_lifecycle_rules

  lifecycle {
    precondition {
      condition     = var.audit_retention_days == 0 || var.audit_retention_days >= var.audit_lock_days
      error_message = "audit_retention_days must be 0 (keep forever) or at least audit_lock_days."
    }
  }
}

# WORM lock: the audit chain cannot be deleted or rewritten inside the window,
# even by a leaked deploy token or a mistake in another product on the shared account.
resource "cloudflare_r2_bucket_lock" "audit" {
  for_each = var.audit_lock_days > 0 ? local.audit_buckets : {}

  account_id   = var.account_id
  bucket_name  = cloudflare_r2_bucket.audit[each.key].name
  jurisdiction = each.value.jurisdiction

  rules = [{
    id        = "audit-worm"
    enabled   = true
    prefix    = ""
    condition = { type = "Age", max_age_seconds = var.audit_lock_days * 86400 }
  }]
}
