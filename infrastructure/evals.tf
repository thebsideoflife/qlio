# --- Evals: score the pipeline on what producers actually keep --------------
# Reads delivered-cut snapshots (evals/delivered/), projects and the agent
# threads; writes reports to evals/reports/. Read-only on everything else.
data "archive_file" "eval_cuts_zip" {
  type        = "zip"
  source_file = "../backend/dist/evalCuts.js"
  output_path = "${path.module}/zips/evalCuts.zip"
}

resource "aws_lambda_function" "eval_cuts" {
  filename         = data.archive_file.eval_cuts_zip.output_path
  function_name    = "${var.project_name}-eval-cuts"
  role             = aws_iam_role.lambda_role.arn
  handler          = "evalCuts.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.eval_cuts_zip.output_base64sha256
  timeout          = 900
  memory_size      = 1024

  environment {
    variables = merge(local.sporelabs_env, {
      BUCKET_NAME             = aws_s3_bucket.media.id
      PROJECTS_TABLE          = aws_dynamodb_table.projects.name
      ASSETS_TABLE            = aws_dynamodb_table.assets.name
      AGENT_THREADS_TABLE     = aws_dynamodb_table.agent_threads.name
      AGENT_EVENTS_TABLE      = aws_dynamodb_table.agent_events.name
      API_PASSWORD_SECRET_ARN = aws_secretsmanager_secret.api_password.arn
    })
  }
}

resource "aws_lambda_function_event_invoke_config" "eval_cuts" {
  function_name          = aws_lambda_function.eval_cuts.function_name
  maximum_retry_attempts = 0
}

# Listing every thread is the one thing the agent role can't already do
resource "aws_iam_role_policy" "eval_threads_scan" {
  name = "${var.project_name}-eval-threads-scan"
  role = aws_iam_role.lambda_role.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["dynamodb:Scan"]
      Resource = [aws_dynamodb_table.agent_threads.arn]
    }]
  })
}

resource "aws_apigatewayv2_integration" "eval_cuts" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.eval_cuts.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_lambda_permission" "eval_cuts_api" {
  statement_id  = "AllowAPIGatewayInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.eval_cuts.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}

resource "aws_apigatewayv2_route" "eval_cuts" {
  for_each = toset(["POST /evals", "GET /evals", "GET /evals/{reportId}"])

  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.eval_cuts.id}"
}
