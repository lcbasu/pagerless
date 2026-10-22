# Custom domains are placeholders until the codename domain is chosen (task 12).
# A Workers custom domain creates and owns its proxied DNS record and certificate,
# so no cloudflare_dns_record is needed for these hostnames.
# Apply order on a fresh environment: terraform apply (domains = {}) -> wrangler deploy
# -> set domains -> terraform apply. Attaching a domain to a Worker with no deployed
# version is not verified to work.

resource "cloudflare_workers_custom_domain" "this" {
  for_each = var.zone_id == null ? {} : var.domains

  account_id = var.account_id
  zone_id    = var.zone_id
  hostname   = each.value
  service    = cloudflare_worker.this[each.key].name
}
