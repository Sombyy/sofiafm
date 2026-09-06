/**
 * Spotify authorisation. SERVER ONLY.
 *
 * Two distinct flows, for two distinct jobs:
 *
 * 1. CLIENT CREDENTIALS — an *app* token used for catalogue search. Requires
 *    the client secret, so it is minted here and never leaves the server.
 *
 * 2. AUTHORIZATION CODE + PKCE — a *user* token, the only thing that can drive
 *    the Web Playback SDK. Spotify requires the `streaming` scope, and that
 *    scope only functions for Premium accounts — a platform restriction we
 *    surface in the UI rather than pretend around.
 *
 *    We run PKCE (not the implicit or confidential code flow) because the
 *    access token must reach the browser for the SDK. PKCE means no secret is
 *    needed for the exchange, and we additionally keep the *refresh* token in
 *    an httpOnly cookie so JavaScript can never read it.
 */

import { getConfig } from '@/lib/env';
import { ProviderError, codeForStatus } from '@/lib/errors';
import { USER_AGENT } from '@/lib/http';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';

/**
 * `streaming` is what the Web Playback SDK needs; the two `user-read-*` scopes
 * let us tell the user which account is connected and detect Premium.
 */
export const SPOTIFY_SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
] as const;

export interface SpotifyTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresInSec: number;
  scope?: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function postToken(body: URLSearchParams, basicAuth?: string): Promise<TokenResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
  };
  if (basicAuth) headers.Authorization = `Basic ${basicAuth}`;

  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers,
    body: body.toString(),
    cache: 'no-store',
  });

  const payload = (await response.json().catch(() => ({}))) as TokenResponse;

  if (!response.ok || payload.error) {
    // `invalid_grant` on refresh means the user must reconnect.
    if (payload.error === 'invalid_grant') {
      throw new ProviderError('E_AUTH_REQUIRED', 'spotify grant expired');
    }
    throw new ProviderError(codeForStatus(response.status), 'spotify token rejected');
  }
  return payload;
}

/* ─────────────────────  1. app token (catalogue search)  ───────────────── */

let appToken: { value: string; expiresAt: number } | undefined;

export async function getAppToken(): Promise<string> {
  const { spotify } = getConfig();
  if (!spotify.clientId || !spotify.clientSecret) {
    throw new ProviderError('E_BAD_KEY', 'spotify app credentials missing');
  }

  // 30s safety margin so a token never expires mid-flight.
  if (appToken && appToken.expiresAt > Date.now() + 30_000) return appToken.value;

  const basic = Buffer.from(`${spotify.clientId}:${spotify.clientSecret}`).toString(
    'base64',
  );
  const payload = await postToken(
    new URLSearchParams({ grant_type: 'client_credentials' }),
    basic,
  );

  if (!payload.access_token) {
    throw new ProviderError('E_BAD_KEY', 'spotify returned no app token');
  }

  appToken = {
    value: payload.access_token,
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
  };
  return appToken.value;
}

/* ────────────────────  2. user token (Web Playback SDK)  ───────────────── */

/**
 * PKCE code exchange. Per the PKCE spec the client_id goes in the body and no
 * Basic auth header is sent — mixing the two makes Spotify reply invalid_client.
 */
export async function exchangeAuthorizationCode(
  code: string,
  codeVerifier: string,
  /** Must match the URI the authorise step used, byte for byte. */
  redirectUri?: string,
): Promise<SpotifyTokenSet> {
  const { spotify } = getConfig();
  if (!spotify.clientId) {
    throw new ProviderError('E_BAD_KEY', 'spotify client id missing');
  }

  const payload = await postToken(
    new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri ?? spotify.redirectUri,
      client_id: spotify.clientId,
      code_verifier: codeVerifier,
    }),
  );

  if (!payload.access_token) {
    throw new ProviderError('E_AUTH_REQUIRED', 'spotify returned no user token');
  }

  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresInSec: payload.expires_in ?? 3600,
    scope: payload.scope,
  };
}

export async function refreshUserToken(refreshToken: string): Promise<SpotifyTokenSet> {
  const { spotify } = getConfig();
  if (!spotify.clientId) {
    throw new ProviderError('E_BAD_KEY', 'spotify client id missing');
  }

  const payload = await postToken(
    new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: spotify.clientId,
    }),
  );

  if (!payload.access_token) {
    throw new ProviderError('E_AUTH_REQUIRED', 'spotify refresh produced no token');
  }

  return {
    accessToken: payload.access_token,
    // Spotify rotates refresh tokens; keep the new one when offered.
    refreshToken: payload.refresh_token ?? refreshToken,
    expiresInSec: payload.expires_in ?? 3600,
    scope: payload.scope,
  };
}

/** Ask Spotify who the connected user is, chiefly to detect Premium. */
export async function getUserProfile(
  accessToken: string,
): Promise<{ displayName: string; product: string } | null> {
  const response = await fetch('https://api.spotify.com/v1/me', {
    headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': USER_AGENT },
    cache: 'no-store',
  });
  if (!response.ok) return null;

  const data = (await response.json().catch(() => null)) as
    | { display_name?: string; id?: string; product?: string }
    | null;
  if (!data) return null;

  return {
    displayName: data.display_name ?? data.id ?? 'SPOTIFY USER',
    product: data.product ?? 'unknown',
  };
}
