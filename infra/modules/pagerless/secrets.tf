# Platform secrets Pagerless generates for itself. They live only in Terraform state (R2, private,
# bucket-scoped credentials) and reach the Workers through `wrangler secret` in infra/scripts/deploy.mjs.
# Third-party keys (Anthropic, Resend, APNs, Twilio) are not here: they come from infra/.env.<env>.

# core SECRETS_MASTER_KEY: wraps every customer secret (Twilio tokens, webhook secrets) in AccountDO.
# Replacing it makes every stored customer secret unreadable, so it can never be destroyed by a plan.
resource "random_bytes" "secrets_master_key" {
  length = 32
  lifecycle {
    prevent_destroy = true
  }
}

# watchdog: signs the canary webhook acks (CANARY_ACK_SECRET) and lets the operator ack a page.
resource "random_password" "canary_ack_secret" {
  length  = 48
  special = false
}

resource "random_password" "operator_ack_token" {
  length  = 48
  special = false
}
