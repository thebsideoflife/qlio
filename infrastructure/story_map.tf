# --- Story Map: one Claude read of the whole script per title ---------------
# Splits the dialogue into story units (the candidate segments every cut
# starts from) and stores them at storymaps/{assetId}.json. Started when a
# transcript is ready, or from the app (POST /assets/{assetId}/story-map).
data "archive_file" "build_story_map_zip" {
  type        = "zip"
  source_file = "../backend/dist/buildStoryMap.js"
  output_path = "${path.module}/zips/buildStoryMap.zip"
}

resource "aws_lambda_function" "build_story_map" {
  filename         = data.archive_file.build_story_map_zip.output_path
  function_name    = "${var.project_name}-build-story-map"
  role             = aws_iam_role.lambda_role.arn
  handler          = "buildStoryMap.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.build_story_map_zip.output_base64sha256
  # A full film's read can take several minutes of model output
  timeout     = 900
  memory_size = 1024

  environment {
    variables = merge(local.sporelabs_env, {
      TABLE_NAME  = aws_dynamodb_table.assets.name
      BUCKET_NAME = aws_s3_bucket.media.id
    })
  }
}

# One read per start; a failure is recorded on the title, not retried blindly
resource "aws_lambda_function_event_invoke_config" "build_story_map" {
  function_name          = aws_lambda_function.build_story_map.function_name
  maximum_retry_attempts = 0
}

resource "aws_apigatewayv2_route" "story_map_get" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "GET /assets/{assetId}/story-map"
  target    = "integrations/${aws_apigatewayv2_integration.update_asset.id}"
}

resource "aws_apigatewayv2_route" "story_map_build" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "POST /assets/{assetId}/story-map"
  target    = "integrations/${aws_apigatewayv2_integration.update_asset.id}"
}
