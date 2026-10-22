terraform {
  # 1.5.7 is the locally installed version. Upgrade path: >= 1.10 adds S3-backend
  # state locking (use_lockfile) that works on R2; see infra/README.html.
  required_version = ">= 1.5.7, < 2.0.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.28"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}
