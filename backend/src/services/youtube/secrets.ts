/**
 * YouTube credentials, both in Secrets Manager:
 *   YOUTUBE_OAUTH_SECRET_ARN        {"client_id", "client_secret"} of the Google
 *                                   Cloud OAuth client (Web application)
 *   YOUTUBE_CONNECTIONS_SECRET_ARN  {"channels": {channelId: StoredChannel}}
 *                                   the refresh token for each connected channel
 * Refresh tokens never leave the backend; the API returns channel names only.
 */
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

const sm = new SecretsManagerClient({});

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface StoredChannel {
  channelId: string;
  title: string;
  thumbnailUrl: string | null;
  refreshToken: string;
  scopes: string[];
  connectedAt: string;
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

export async function loadChannels(): Promise<Record<string, StoredChannel>> {
  const arn = process.env.YOUTUBE_CONNECTIONS_SECRET_ARN;
  if (!arn) return {};
  try {
    const res = await sm.send(new GetSecretValueCommand({ SecretId: arn }));
    const parsed = JSON.parse(res.SecretString ?? "{}") as { channels?: Record<string, StoredChannel> };
    return parsed.channels ?? {};
  } catch (err) {
    console.warn("[youtube] could not read connections:", err);
    return {};
  }
}

export async function saveChannels(channels: Record<string, StoredChannel>): Promise<void> {
  const arn = process.env.YOUTUBE_CONNECTIONS_SECRET_ARN;
  if (!arn) throw new YouTubeNotConfigured();
  await sm.send(new PutSecretValueCommand({ SecretId: arn, SecretString: JSON.stringify({ channels }) }));
}

/** What the API may show about a channel: never the token. */
export function publicChannel(c: StoredChannel) {
  return { channelId: c.channelId, title: c.title, thumbnailUrl: c.thumbnailUrl, connectedAt: c.connectedAt };
}
