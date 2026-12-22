# --- YouTube publishing (connect a channel, upload a project's rendered scenes) ---
#
# Setup, once per environment (nothing works until it's done; the Export
# page says "YouTube isn't set up" and every route answers 503):
#   1. Google Cloud console: enable "YouTube Data API v3"; create an OAuth
#      client of type "Web application" whose authorized redirect URI is the
#      `youtube_oauth_redirect_uri` output below.
#   2. Paste {"client_id":"…","client_secret":"…"} into the
#      ${var.project_name}/youtube-oauth secret in the AWS console.
# Connected channels' refresh tokens are kept in ${var.project_name}/youtube-connections,
# written by the API; it starts empty.

resource "aws_secretsmanager_secret" "youtube_oauth" {
  name        = "${var.project_name}/youtube-oauth"
  description = "Google OAuth web client for YouTube publishing: {client_id, client_secret}"
}

resource "aws_secretsmanager_secret_version" "youtube_oauth" {
  secret_id     = aws_secretsmanager_secret.youtube_oauth.id
  secret_string = jsonencode({ client_id = "REPLACE_ME", client_secret = "REPLACE_ME" })
  lifecycle { ignore_changes = [secret_string] }
}

resource "aws_secretsmanager_secret" "youtube_connections" {
  name        = "${var.project_name}/youtube-connections"
  description = "Connected YouTube channels and their refresh tokens (written by the API)"
}

resource "aws_secretsmanager_secret_version" "youtube_connections" {
  secret_id     = aws_secretsmanager_secret.youtube_connections.id
  secret_string = jsonencode({ channels = {} })
  lifecycle { ignore_changes = [secret_string] }
}

locals {
  youtube_redirect_uri = "${aws_apigatewayv2_api.main.api_endpoint}/youtube/oauth/callback"
  youtube_env = {
    PROJECTS_TABLE                 = aws_dynamodb_table.projects.name
    ASSETS_TABLE                   = aws_dynamodb_table.assets.name
    BUCKET_NAME                    = aws_s3_bucket.media.bucket
    RENDERS_BUCKET                 = aws_s3_bucket.renders.id
    API_PASSWORD_SECRET_ARN        = aws_secretsmanager_secret.api_password.arn
    YOUTUBE_OAUTH_SECRET_ARN       = aws_secretsmanager_secret.youtube_oauth.arn
    YOUTUBE_CONNECTIONS_SECRET_ARN = aws_secretsmanager_secret.youtube_connections.arn
    YOUTUBE_OAUTH_REDIRECT_URI     = local.youtube_redirect_uri
    YOUTUBE_RETURN_ORIGINS         = var.youtube_return_origins
    YOUTUBE_WORKER_FUNCTION_NAME   = "${var.project_name}-youtube-publish-worker"
  }
}

variable "youtube_return_origins" {
  description = "Comma-separated app origins the YouTube sign-in may return to (besides qlio*.vercel.app and localhost)"
  type        = string
  default     = ""
}

output "youtube_oauth_redirect_uri" {
  value = local.youtube_redirect_uri
}

resource "aws_iam_role_policy" "youtube_secrets" {
  name = "${var.project_name}-youtube-secrets-policy"
  role = aws_iam_role.lambda_role.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = [aws_secretsmanager_secret.youtube_oauth.arn, aws_secretsmanager_secret.youtube_connections.arn]
      },
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:PutSecretValue"]
        Resource = [aws_secretsmanager_secret.youtube_connections.arn]
      }
    ]
  })
}

# API
data "archive_file" "youtube_zip" {
  type        = "zip"
  source_file = "../backend/dist/youtube.js"
  output_path = "${path.module}/zips/youtube.zip"
}

resource "aws_lambda_function" "youtube" {
  filename         = data.archive_file.youtube_zip.output_path
  function_name    = "${var.project_name}-youtube"
  role             = aws_iam_role.lambda_role.arn
  handler          = "youtube.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.youtube_zip.output_base64sha256
  timeout          = 29
  memory_size      = 512

  environment {
    variables = local.youtube_env
  }
}

# Worker: uploads scenes one by one, hands off to itself before the 15-minute limit
data "archive_file" "youtube_publish_worker_zip" {
  type        = "zip"
  source_file = "../backend/dist/youtubePublishWorker.js"
  output_path = "${path.module}/zips/youtubePublishWorker.zip"
}

resource "aws_lambda_function" "youtube_publish_worker" {
  filename         = data.archive_file.youtube_publish_worker_zip.output_path
  function_name    = "${var.project_name}-youtube-publish-worker"
  role             = aws_iam_role.lambda_role.arn
  handler          = "youtubePublishWorker.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.youtube_publish_worker_zip.output_base64sha256
  timeout          = 900
  memory_size      = 1024

  environment {
    variables = local.youtube_env
  }
}

# Routes
resource "aws_apigatewayv2_integration" "youtube" {
  api_id                 = aws_apigatewayv2_api.main.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.youtube.invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "youtube" {
  for_each = toset([
    "GET /youtube/connection",
    "POST /youtube/connect",
    "GET /youtube/oauth/callback",
    "POST /youtube/disconnect",
    "GET /projects/{projectId}/youtube",
    "POST /projects/{projectId}/youtube/publish",
    "POST /projects/{projectId}/youtube/resume",
    "POST /projects/{projectId}/youtube/cancel",
  ])
  api_id    = aws_apigatewayv2_api.main.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.youtube.id}"
}

resource "aws_lambda_permission" "api_gw_youtube" {
  statement_id  = "AllowExecutionFromAPIGatewayYouTube"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.youtube.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.main.execution_arn}/*/*"
}
