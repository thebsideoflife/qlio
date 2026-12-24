/**
 * The Google Cloud OAuth client (Web application) Qlio signs people in with,
 * in Secrets Manager at YOUTUBE_OAUTH_SECRET_ARN: {"client_id", "client_secret"}.
 *
 * Qlio stores no YouTube sign-ins: each publish asks the person to sign in,
 * uses that short-lived access for the upload, and revokes it when done.
 */
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

const sm = new SecretsManagerClient({});

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export class YouTubeNotConfigured extends Error {
  constructor() {
    super("YouTube isn't set up: add the Google OAuth client to the YouTube OAuth secret.");
  }
}

let cachedClient: OAuthClient | null = null;

export async function oauthClient(): Promise<OAuthClient> {
  if (cachedClient) return cachedClient;
  const arn = process.env.YOUTUBE_OAUTH_SECRET_ARN;
  if (!arn) throw new YouTubeNotConfigured();
  const res = await sm.send(new GetSecretValueCommand({ SecretId: arn }));
  let parsed: { client_id?: string; client_secret?: string } = {};
  try {
    parsed = JSON.parse(res.SecretString ?? "{}");
  } catch {
    throw new YouTubeNotConfigured();
  }
  if (!parsed.client_id || !parsed.client_secret || parsed.client_id.startsWith("REPLACE_ME")) throw new YouTubeNotConfigured();
  cachedClient = { clientId: parsed.client_id, clientSecret: parsed.client_secret };
  return cachedClient;
}

/** Whether the OAuth client is filled in, without throwing. */
export async function isConfigured(): Promise<boolean> {
  try {
    await oauthClient();
    return true;
  } catch {
    return false;
  }
}
