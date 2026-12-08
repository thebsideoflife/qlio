# Poster art for titles on the home page, from TMDB (The Movie Database).
# Paste a TMDB v3 API key or v4 read-access token into this secret in the
# console; until then poster search answers 503 and titles keep their frames.
resource "aws_secretsmanager_secret" "tmdb_api_key" {
  name        = "${var.project_name}/tmdb-api-key"
  description = "TMDB API key or read-access token for title poster art"
}

resource "aws_secretsmanager_secret_version" "tmdb_api_key" {
  secret_id     = aws_secretsmanager_secret.tmdb_api_key.id
  secret_string = "REPLACE_ME_PASTE_TMDB_KEY"
  lifecycle { ignore_changes = [secret_string] }
}

resource "aws_apigatewayv2_route" "poster_search" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "GET /assets/{assetId}/poster-search"
  target    = "integrations/${aws_apigatewayv2_integration.update_asset.id}"
}

resource "aws_apigatewayv2_route" "poster_set" {
  api_id    = aws_apigatewayv2_api.main.id
  route_key = "POST /assets/{assetId}/poster"
  target    = "integrations/${aws_apigatewayv2_integration.update_asset.id}"
}
