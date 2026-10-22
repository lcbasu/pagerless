data "archive_file" "ops_slack" {
  type        = "zip"
  source_file = "${path.module}/lambda/ops_slack/handler.py"
  output_path = "${path.module}/lambda/ops_slack.zip"
}

resource "aws_lambda_function" "ops_slack" {
  function_name    = "${var.name}-ops-slack"
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.ops_slack.output_path
  source_code_hash = data.archive_file.ops_slack.output_base64sha256
}
