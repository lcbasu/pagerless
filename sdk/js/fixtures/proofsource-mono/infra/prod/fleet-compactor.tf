data "archive_file" "fleet_compactor" {
  type        = "zip"
  source_file = "${path.module}/lambda/fleet_compactor/handler.py"
  output_path = "${path.module}/lambda/fleet_compactor.zip"
}

resource "aws_lambda_function" "fleet_compactor" {
  function_name    = "${var.name}-fleet-compactor"
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.fleet_compactor.output_path
  source_code_hash = data.archive_file.fleet_compactor.output_base64sha256
}
