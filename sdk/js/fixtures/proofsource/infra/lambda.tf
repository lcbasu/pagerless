resource "aws_lambda_function" "ingest_orders" {
  function_name = "proofsource-ingest-orders"
  runtime       = "python3.12"
  handler       = "handler.lambda_handler"
  filename      = "../lambdas/ingest_orders/build.zip"
  role          = aws_iam_role.lambda.arn
}

resource "aws_lambda_function" "nightly_report" {
  function_name = "proofsource-nightly-report"
  runtime       = "python3.12"
  handler       = "app.handler"
  filename      = "../lambdas/nightly_report/build.zip"
  role          = aws_iam_role.lambda.arn
}
