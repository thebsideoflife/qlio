/**
 * Google OAuth 2.0 (web server flow), one sign-in per publish.
 *
 *   1. The Export page asks to publish: we check the parts are ready, mint a
 *      one-time `state` holding what to publish and where to send the person
 *      back, and return Google's sign-in URL.
 *   2. Google redirects to GET /youtube/oauth/callback?code&state: we check
 *      the state, swap the code for an access token (about an hour, no
 *      refresh token), and hand it to the upload worker in its invocation.
 *      The worker revokes it when the upload ends. Nothing is stored.
 *
 * Scopes: youtube.upload to upload and set thumbnails, youtube.readonly to
 * name the channel. prompt=select_account so the person picks the channel's
 * account every time.
 */
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { randomBytes } from "crypto";
import { oauthClient } from "./secrets";

const s3 = new S3Client({});
const STATE_TTL_MS = 15 * 60 * 1000;

export const YOUTUBE_SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];

/** What a sign-in is for, kept with its one-time state. */
export type SignInPurpose =
  | { kind: "publish"; projectId: string; segmentIds: string[] }
  | { kind: "resume"; projectId: string; jobId: string };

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

export async function startSignIn(bucket: string, returnTo: string, purpose: SignInPurpose): Promise<string> {
  const { clientId } = await oauthClient();
  const state = randomBytes(24).toString("hex");
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: stateKey(state),
      Body: JSON.stringify({ returnTo, purpose, createdAt: Date.now() }),
      ContentType: "application/json",
    }),
  );
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: YOUTUBE_SCOPES.join(" "),
    access_type: "online",
    prompt: "select_account",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/** The state's return address and purpose, once; null when unknown or expired. */
export async function consumeState(bucket: string, state: string): Promise<{ returnTo: string; purpose: SignInPurpose } | null> {
  if (!/^[a-f0-9]{48}$/.test(state)) return null;
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: stateKey(state) }));
    const data = JSON.parse(await res.Body!.transformToString()) as { returnTo: string; purpose: SignInPurpose; createdAt: number };
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: stateKey(state) }));
    if (Date.now() - data.createdAt > STATE_TTL_MS || !data.purpose) return null;
    return { returnTo: data.returnTo, purpose: data.purpose };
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

/** Revoke a token at Google (best effort: the upload is done either way). */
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
