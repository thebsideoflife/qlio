/**
 * Google OAuth 2.0 (web server flow) for connecting a YouTube channel.
 *
 *   1. POST /youtube/connect: we mint a one-time `state`, store it with where
 *      to send the producer back, and return Google's consent URL.
 *   2. Google redirects to GET /youtube/oauth/callback?code&state: we check
 *      the state, swap the code for tokens, read the channel, and store its
 *      refresh token in Secrets Manager.
 *
 * Scopes: youtube.upload to upload, youtube to make playlists and read the
 * channel. access_type=offline + prompt=consent so Google returns a refresh
 * token every time (it only does on first consent otherwise).
 */
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomBytes } from "crypto";
import { oauthClient } from "./secrets";

const s3 = new S3Client({});
const STATE_TTL_MS = 15 * 60 * 1000;

export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube"];

function redirectUri(): string {
  const uri = process.env.YOUTUBE_OAUTH_REDIRECT_URI;
  if (!uri) throw new Error("YOUTUBE_OAUTH_REDIRECT_URI is not set");
  return uri;
}

function stateKey(state: string): string {
  return `youtube/oauth-state/${state}.json`;
}

/**
 * Only send the producer back to our own app: the configured origins, any
 * qlio Vercel deployment, or localhost while developing.
 */
export function safeReturnTo(returnTo: unknown): string | null {
  if (typeof returnTo !== "string") return null;
  let url: URL;
  try {
    url = new URL(returnTo);
  } catch {
    return null;
  }
  const allowed = (process.env.YOUTUBE_RETURN_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = url.origin;
  const ok =
    allowed.includes(origin) ||
    // Our Vercel project only: production, and previews scoped to the qlio team
    origin === "https://qlio-rouge.vercel.app" ||
    /^https:\/\/qlio-[a-z0-9-]+-qlio\.vercel\.app$/.test(origin) ||
    /^http:\/\/localhost(:\d+)?$/.test(origin);
  return ok ? url.toString() : null;
}

export async function startConnect(bucket: string, returnTo: string): Promise<string> {
  const { clientId } = await oauthClient();
  const state = randomBytes(24).toString("hex");
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: stateKey(state),
      Body: JSON.stringify({ returnTo, createdAt: Date.now() }),
      ContentType: "application/json",
    }),
  );
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/** The state's stored return address, once; null when unknown or expired. */
export async function consumeState(bucket: string, state: string): Promise<{ returnTo: string } | null> {
  if (!/^[a-f0-9]{48}$/.test(state)) return null;
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: stateKey(state) }));
    const data = JSON.parse(await res.Body!.transformToString()) as { returnTo: string; createdAt: number };
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: stateKey(state) }));
    if (Date.now() - data.createdAt > STATE_TTL_MS) return null;
    return { returnTo: data.returnTo };
  } catch {
    return null;
  }
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json()) as TokenResponse;
  if (!res.ok || data.error) throw new Error(`Google token request failed: ${data.error_description || data.error || res.status}`);
  return data;
}

export async function exchangeCode(code: string): Promise<TokenResponse> {
  const { clientId, clientSecret } = await oauthClient();
  return tokenRequest({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(), grant_type: "authorization_code" });
}

const accessCache = new Map<string, { token: string; expiresAt: number }>();

/** A fresh access token for a stored refresh token (cached until a minute before expiry). */
export async function accessToken(refreshToken: string): Promise<string> {
  const hit = accessCache.get(refreshToken);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
  const { clientId, clientSecret } = await oauthClient();
  const data = await tokenRequest({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: "refresh_token" });
  accessCache.set(refreshToken, { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 });
  return data.access_token;
}

/** Revoke a token at Google (best effort: disconnecting must work even if this fails). */
export async function revoke(token: string): Promise<void> {
  try {
    // The token goes in the body, never the URL (URLs end up in logs)
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    console.warn("[youtube] revoke failed:", err);
  }
}
