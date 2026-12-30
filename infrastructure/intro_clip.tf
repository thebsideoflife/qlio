# --- Intro clip: a video played before a cut's parts -------------------------
# Uploaded to intro-clips/{projectId}/ in the media bucket; Remotion renders it
# ahead of each part (or only the first), so it's inside every exported file.
data "archive_file" "intro_clip_zip" {
  type        = "zip"
  source_file = "../backend/dist/introClip.js"
  output_path = "${path.module}/zips/introClip.zip"
}

resource "aws_lambda_function" "intro_clip" {
  filename         = data.archive_file.intro_clip_zip.output_path
  function_name    = "${var.project_name}-intro-clip"
  role             = aws_iam_role.lambda_role.arn
  handler          = "introClip.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.intro_clip_zip.output_base64sha256
  timeout          = 15
  memory_size      = 256

  environment {
    variables = {
      PROJECTS_TABLE          = aws_dynamodb_table.projects.name
      BUCKET_NAME             = aws_s3_bucket.media.id
      API_PASSWORD_SECRET_ARN = aws_secretsmanager_secret.api_password.arn
    }
  }
}

resource "aws_apigatewayv2_integration" "intro_clip" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.intro_clip.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "intro_clip" {
  for_each = toset([
    "POST /projects/{projectId}/intro-clip/upload",
    "PUT /projects/{projectId}/intro-clip",
    "DELETE /projects/{projectId}/intro-clip",
  ])
  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.intro_clip.id}"
}

resource "aws_lambda_permission" "intro_clip_api" {
  statement_id  = "AllowAPIGatewayInvokeIntroClip"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.intro_clip.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}
