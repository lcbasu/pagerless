resource "aws_scheduler_schedule" "nightly_report" {
  name                = "proofsource-nightly-report"
  schedule_expression = "cron(0 2 * * ? *)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.nightly_report.arn
    role_arn = aws_iam_role.scheduler.arn
  }
}

resource "aws_scheduler_schedule" "sync_catalog" {
  name                = "proofsource-sync-catalog"
  schedule_expression = "rate(1 hour)"
  flexible_time_window {
    mode = "OFF"
  }
  target {
    arn      = aws_lambda_function.ingest_orders.arn
    role_arn = aws_iam_role.scheduler.arn
  }
}

resource "aws_cloudwatch_event_rule" "weekly_cleanup" {
  name                = "proofsource-weekly-cleanup"
  schedule_expression = "cron(0 4 ? * SUN *)"
}

resource "aws_cloudwatch_event_rule" "on_upload" {
  name          = "proofsource-on-upload"
  event_pattern = jsonencode({ source = ["aws.s3"] })
}
