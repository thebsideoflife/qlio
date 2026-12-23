# --- Indexing safety net -------------------------------------------------------
# Titles become READY when TwelveLabs calls our webhook. If a call never arrives
# (a webhook registered against another environment, a dropped delivery), this
# asks TwelveLabs about unfinished tasks every 10 minutes and finishes them.
data "archive_file" "sweep_indexing_zip" {
  type        = "zip"
  source_file = "../backend/dist/sweepIndexing.js"
  output_path = "${path.module}/zips/sweepIndexing.zip"
}

resource "aws_lambda_function" "sweep_indexing" {
  filename         = data.archive_file.sweep_indexing_zip.output_path
  function_name    = "${var.project_name}-sweep-indexing"
  role             = aws_iam_role.lambda_role.arn
  handler          = "sweepIndexing.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.sweep_indexing_zip.output_base64sha256
  timeout          = 300
  memory_size      = 512

  environment {
    variables = {
      TABLE_NAME           = aws_dynamodb_table.assets.name
      CHUNK_TASKS_TABLE    = aws_dynamodb_table.chunk_tasks.name
      BUCKET_NAME          = aws_s3_bucket.media.id
      SECRET_ARN           = aws_secretsmanager_secret.twelve_labs_key.arn
      TWELVE_LABS_INDEX_ID = var.twelve_labs_index_id
      # Chunks whose indexing never started are started again
      START_INDEXING_FUNCTION_NAME = "${var.project_name}-start-indexing"
    }
  }
}

resource "aws_cloudwatch_event_rule" "sweep_indexing" {
  name                = "${var.project_name}-sweep-indexing"
  description         = "Finish TwelveLabs indexing tasks whose webhook never arrived"
  schedule_expression = "rate(10 minutes)"
}

resource "aws_cloudwatch_event_target" "sweep_indexing" {
  rule = aws_cloudwatch_event_rule.sweep_indexing.name
  arn  = aws_lambda_function.sweep_indexing.arn
}

resource "aws_lambda_permission" "sweep_indexing_schedule" {
  statement_id  = "AllowEventBridgeInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.sweep_indexing.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.sweep_indexing.arn
}
