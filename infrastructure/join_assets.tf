# --- Join titles: several masters stitched into one new title -------------
# FFmpeg container Lambda (same image as split/stitch). It writes the joined
# master to raw/{assetId}.mp4, which starts normal ingest via the S3 trigger.
resource "aws_lambda_function" "join_assets" {
  function_name = "${var.project_name}-join-assets"
  role          = aws_iam_role.stitch_lambda_role.arn
  package_type  = "Image"
  image_uri     = "${aws_ecr_repository.ffmpeg_lambda.repository_url}:latest"

  timeout     = 900
  memory_size = 3008

  ephemeral_storage {
    size = 10240
  }

  environment {
    variables = {
      TABLE_NAME  = aws_dynamodb_table.assets.name
      BUCKET_NAME = aws_s3_bucket.media.id
    }
  }

  image_config {
    command = ["joinAssets.handler"]
  }

  lifecycle {
    ignore_changes = [image_uri]
  }
}

# The join fans out pieces by invoking itself
resource "aws_iam_role_policy" "join_assets_self_invoke" {
  name = "${var.project_name}-join-assets-invoke"
  role = aws_iam_role.stitch_lambda_role.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["lambda:InvokeFunction"]
      Resource = "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${var.project_name}-join-assets"
    }]
  })
}

resource "aws_apigatewayv2_route" "join_assets" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "POST /assets/{assetId}/join"
  target    = "integrations/${aws_apigatewayv2_integration.update_asset.id}"
}
