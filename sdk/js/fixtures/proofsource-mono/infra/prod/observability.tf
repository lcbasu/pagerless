resource "aws_sns_topic" "ops" {
  name = "${var.name}-ops-alerts"
}

resource "aws_sns_topic" "page" {
  name = "${var.name}-page"
}

resource "aws_sns_topic" "security" {
  name = "${local.security_alarm_prefix}alerts"
}

resource "aws_cloudwatch_metric_alarm" "a0" {
  alarm_name    = "${var.name}-a0"
  namespace     = "AWS/ApplicationELB"
  metric_name   = "HTTPCode_Target_5XX_Count"
  alarm_actions = [aws_sns_topic.page.arn]
}

resource "aws_cloudwatch_metric_alarm" "a1" {
  alarm_name    = "${var.name}-a1"
  namespace     = "AWS/ECS"
  metric_name   = "CPUUtilization"
  alarm_actions = [aws_sns_topic.ops.arn]
}

resource "aws_cloudwatch_metric_alarm" "a2" {
  alarm_name    = "${var.name}-a2"
  namespace     = "AWS/RDS"
  metric_name   = "FreeStorageSpace"
  alarm_actions = [aws_sns_topic.page.arn]
}

resource "aws_cloudwatch_metric_alarm" "a3" {
  alarm_name    = "${var.name}-a3"
  namespace     = "AWS/CloudTrail"
  metric_name   = "RootLogin"
  alarm_actions = [aws_sns_topic.security.arn]
}

resource "aws_cloudwatch_metric_alarm" "lambda_errors" {
  for_each      = toset(["edge-probe", "fleet-compactor", "ops-slack", "security-digest", "status-page"])
  alarm_name    = "${var.name}-${each.key}-errors"
  namespace     = "AWS/Lambda"
  metric_name   = "Errors"
  alarm_actions = [aws_sns_topic.ops.arn]
}
