data "archive_file" "security_digest" {
  type        = "zip"
  source_file = "${path.module}/lambda/security_digest/handler.py"
  output_path = "${path.module}/lambda/security_digest.zip"
}

resource "aws_lambda_function" "security_digest" {
  function_name    = "${var.name}-security-digest"
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.security_digest.output_path
  source_code_hash = data.archive_file.security_digest.output_base64sha256
}
