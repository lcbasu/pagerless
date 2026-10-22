resource "aws_cloudwatch_event_rule" "edge_probe" {
  name                = "${var.name}-edge-probe"
  schedule_expression = "rate(1 minute)"
}

resource "aws_cloudwatch_event_rule" "fleet_compactor" {
  name                = "${var.name}-fleet-compactor"
  schedule_expression = "cron(15 3 * * ? *)"
}

resource "aws_cloudwatch_event_rule" "status_page" {
  name                = "${var.name}-status-page"
  schedule_expression = "rate(5 minutes)"
}

resource "aws_cloudwatch_event_rule" "security_digest" {
  name                = "${var.name}-security-digest"
  schedule_expression = "cron(0 8 ? * MON *)"
}

