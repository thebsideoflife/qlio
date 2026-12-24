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
      BUCKET_NAME                 = aws_s3_bucket.media.id
      API_PASSWORD_SECRET_ARN     = aws_secretsmanager_secret.api_password.arn
      ASSETS_TABLE                = aws_dynamodb_table.assets.name
      TITLE_RUNBOOK_FUNCTION_NAME = "${var.project_name}-build-title-runbook"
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
  for_each = toset(["GET /runbooks", "POST /runbooks", "GET /runbooks/resolve", "GET /runbooks/{id}", "POST /runbooks/{id}", "POST /assets/{assetId}/title-runbook"])

  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.runbooks.id}"
}

# --- Title runbooks: one read of each title's script after its Story Map ----
# Writes the runbook for that title (and its series' runbook from the first
# episode): who it's about, which parts to keep, where each part should end
# on a cliffhanger. One at a time: runbooks share one index file.
data "archive_file" "build_title_runbook_zip" {
  type        = "zip"
  source_file = "../backend/dist/buildTitleRunbook.js"
  output_path = "${path.module}/zips/buildTitleRunbook.zip"
}

resource "aws_lambda_function" "build_title_runbook" {
  filename                       = data.archive_file.build_title_runbook_zip.output_path
  function_name                  = "${var.project_name}-build-title-runbook"
  role                           = aws_iam_role.lambda_role.arn
  handler                        = "buildTitleRunbook.handler"
  runtime                        = "nodejs20.x"
  source_code_hash               = data.archive_file.build_title_runbook_zip.output_base64sha256
  timeout                        = 900
  memory_size                    = 512
  reserved_concurrent_executions = 1

  environment {
    variables = merge(local.sporelabs_env, {
      TABLE_NAME  = aws_dynamodb_table.assets.name
      BUCKET_NAME = aws_s3_bucket.media.id
    })
  }
}

# A failed read is recorded on the title, not retried; starts that find it busy wait their turn
resource "aws_lambda_function_event_invoke_config" "build_title_runbook" {
  function_name                = aws_lambda_function.build_title_runbook.function_name
  maximum_retry_attempts       = 0
  maximum_event_age_in_seconds = 21600
}
