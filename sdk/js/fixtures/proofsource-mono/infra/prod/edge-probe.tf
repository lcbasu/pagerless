data "archive_file" "edge_probe" {
  type        = "zip"
  source_file = "${path.module}/lambda/edge_probe/handler.py"
  output_path = "${path.module}/lambda/edge_probe.zip"
}

resource "aws_lambda_function" "edge_probe" {
  function_name    = "${var.name}-edge-probe"
  runtime          = "python3.12"
  handler          = "handler.handler"
  filename         = data.archive_file.edge_probe.output_path
  source_code_hash = data.archive_file.edge_probe.output_base64sha256
}
