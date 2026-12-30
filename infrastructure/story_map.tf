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
      TABLE_NAME          = aws_dynamodb_table.assets.name
      BUCKET_NAME         = aws_s3_bucket.media.id
      SHOTS_FUNCTION_NAME = "${var.project_name}-detect-shots"
      # The title's runbook is written from each new map
      TITLE_RUNBOOK_FUNCTION_NAME = "${var.project_name}-build-title-runbook"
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

# --- Camera cuts: FFmpeg scene detection on the 360p reframe proxy ----------
# Builds the proxy if it doesn't exist yet (fanning slices out to itself, like
# analyzeFraming), then scans it and stores shots/{assetId}.json.
data "archive_file" "detect_shots_zip" {
  type        = "zip"
  source_file = "../backend/dist/detectShots.js"
  output_path = "${path.module}/zips/detectShots.zip"
}

resource "aws_lambda_function" "detect_shots" {
  filename         = data.archive_file.detect_shots_zip.output_path
  function_name    = "${var.project_name}-detect-shots"
  role             = aws_iam_role.lambda_role.arn
  handler          = "detectShots.handler"
  runtime          = "nodejs20.x"
  source_code_hash = data.archive_file.detect_shots_zip.output_base64sha256
  timeout          = 900
  memory_size      = 3008
  layers           = [aws_lambda_layer_version.ffmpeg.arn]

  ephemeral_storage {
    size = 4096 # proxy slices and the joined 360p proxy (~0.3 GB/h)
  }

  environment {
    variables = {
      TABLE_NAME   = aws_dynamodb_table.assets.name
      BUCKET_NAME  = aws_s3_bucket.media.id
      FFMPEG_PATH  = "/opt/bin/ffmpeg"
      FFPROBE_PATH = "/opt/bin/ffprobe"
    }
  }
}

resource "aws_lambda_function_event_invoke_config" "detect_shots" {
  function_name          = aws_lambda_function.detect_shots.function_name
  maximum_retry_attempts = 0
}
