# --- Runbooks: the method each job follows, stored as versioned data --------
# runbooks/index.json and runbooks/{id}/v{n}.json in the media bucket. The IQ
# agent and the cut planner resolve the live runbook for a title at run time.
data "archive_file" "runbooks_zip" {
  type        = "zip"
  source_file = "../backend/dist/runbooks.js"
  output_path = "${path.module}/zips/runbooks.zip"
}

resource "aws_lambda_function" "runbooks" {
  filename         = data.archive_file.runbooks_zip.output_path
  function_name    = "${var.project_name}-runbooks"
  role             = aws_iam_role.lambda_role.arn
  handler          = "runbooks.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.runbooks_zip.output_base64sha256
  timeout          = 30
  memory_size      = 256

  environment {
    variables = {
      BUCKET_NAME             = aws_s3_bucket.media.id
      API_PASSWORD_SECRET_ARN = aws_secretsmanager_secret.api_password.arn
    }
  }
}

resource "aws_apigatewayv2_integration" "runbooks" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.runbooks.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_lambda_permission" "runbooks_api" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.runbooks.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}

resource "aws_apigatewayv2_route" "runbooks" {
  for_each = toset(["GET /runbooks", "POST /runbooks", "GET /runbooks/resolve", "GET /runbooks/{id}", "POST /runbooks/{id}"])

  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.runbooks.id}"
}
