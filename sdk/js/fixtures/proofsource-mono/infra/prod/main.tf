provider "aws" {
  region = "eu-west-1"
}

locals {
  security_alarm_prefix = "${var.name}-security-"
}
