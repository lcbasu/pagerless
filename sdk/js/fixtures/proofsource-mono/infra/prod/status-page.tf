data "archive_file" "status_page" {
  type        = "zip"
  source_file = "${path.module}/lambda/status_page/handler.py"
  output_path = "${path.module}/lambda/status_page.zip"
}

resource "aws_lambda_function" "status_page" {
  function_name    = "${var.name}-status-page"
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.status_page.output_path
  source_code_hash = data.archive_file.status_page.output_base64sha256
}
