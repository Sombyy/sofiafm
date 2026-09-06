/**
 * POST /api/spotify/token
 *
 * Server side of the Spotify Authorization Code + PKCE flow.
 *
 * The PKCE verifier and the finished session both live on the SERVER, not in
 * the browser. That is not gold-plating — it is forced by a genuine conflict:
 *
 *   Spotify accepts loopback redirect URIs only as `127.0.0.1`, never
 *   `localhost`. YouTube refuses to embed rights-managed music on `127.0.0.1`
 *   but plays it on `localhost`.
 *
 * So the app must run on one origin and complete OAuth on the other, and the
 * browser keeps those strictly apart: sessionStorage written on localhost is
 * unreadable at 127.0.0.1, and a cookie set at 127.0.0.1 is invisible to
 * localhost. Both origins hit the same Node process, so the server is the only
 * place that can bridge them. See services/spotify/session.ts.
 *
 * Actions: `begin`, `exchange`, `adopt`, `refresh`, `logout`.
 */

import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { getConfig, hasSpotifyApp } from '@/lib/env';
import { appError, toAppError } from '@/lib/errors';
import {
  exchangeAuthorizationCode,
  getUserProfile,
  refreshUserToken,
  SPOTIFY_SCOPES,
  AUTHORIZE_URL,
} from '@/services/spotify/auth';
import {
  beginAuth,
  pkceCookieName,
  PKCE_COOKIE_MAX_AGE,
  createHandoff,
  takeHandoff,
  takeVerifier,
} from '@/services/spotify/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const REFRESH_COOKIE = 'ttyfm_sp_rt';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

interface TokenRequestBody {
  action?: unknown;
  code?: unknown;
  state?: unknown;
  handoff?: unknown;
}

/**
 * Where Spotify should send the listener back to.
 *
 * Derived from the request the browser actually made, not pinned to a constant.
 * The old value was hard-wired to 127.0.0.1, which is correct on a laptop and
 * wrong the instant this is reachable at any other address — a tunnel, a LAN
 * IP, a deployment — where Spotify answers INVALID_CLIENT and the sign-in dies
 * before it starts.
 *
 * An explicit NEXT_PUBLIC_SPOTIFY_REDIRECT_URI still wins, because a real
 * deployment wants one fixed registered URI rather than whatever host a request
 * happened to arrive on.
 *
 * NOTE: Spotify only accepts redirect URIs registered on the app itself. This
 * sends the right one; it cannot register it for you.
 */
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/;

function redirectUriFor(request: NextRequest): string {
  const configured = getConfig().spotify.redirectUri;

  // Tunnels and proxies rewrite the host; trust their forwarded headers first.
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ??
    request.headers.get('host') ??
    null;
  if (!host) return configured;

  /*
   * A configured URI wins — unless it points at this machine and the request
   * plainly did not. That combination means the setting is a leftover from
   * local development and the app is now reachable somewhere else, which is
   * exactly the case where obeying it breaks sign-in for everyone.
   */
  const configuredIsLoopback = LOOPBACK.test(
    configured.replace(/^https?:\/\//, ''),
  );
  if (process.env.NEXT_PUBLIC_SPOTIFY_REDIRECT_URI?.trim()) {
    if (!configuredIsLoopback || LOOPBACK.test(host)) return configured;
  }

  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ??
    (LOOPBACK.test(host) ? 'http' : 'https');

  return `${proto}://${host}/callback`;
}

function str(value: unknown, max = 512): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.length > max ? null : trimmed;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!hasSpotifyApp()) {
    return NextResponse.json(
      {
        error: appError('E_AUTH_REQUIRED', {
          message: 'Spotify is not configured on this deployment.',
          hint: 'Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env.local.',
        }),
      },
      { status: 501 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as TokenRequestBody;
  const action = str(body.action, 16);
  const jar = await cookies();
  const cfg = getConfig();

  /*
   * Derived from the scheme the browser is actually using, not from NODE_ENV.
   * A `Secure` cookie is silently dropped over plain http, so keying this off
   * the build mode broke `npm run build:start` on http://localhost — the
   * cookies were set, discarded, and sign-in failed with no visible cause.
   */
  const secure = redirectUriFor(request).startsWith('https:');
  const setRefresh = (response: NextResponse, token: string): void => {
    response.cookies.set(REFRESH_COOKIE, token, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: COOKIE_MAX_AGE,
    });
  };
  const pkceCookie = pkceCookieName(secure);
  /*
   * Flipped as soon as an exchange looks at the cookie. From that instant the
   * verifier is spent and EVERY exit has to clear it — including a throw out of
   * Spotify's token endpoint, which is handled far below in the catch. Leaving
   * it set there would let a failed callback be replayed, which is the one
   * thing single-use is supposed to prevent.
   */
  let pkceSpent = false;
  const clearPkce = (response: NextResponse): NextResponse => {
    response.cookies.set(pkceCookie, '', {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
    return response;
  };

  const clearRefresh = (response: NextResponse): void => {
    response.cookies.set(REFRESH_COOKIE, '', {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
  };

  const respondWithSession = async (
    accessToken: string,
    expiresInSec: number,
    refreshToken: string | undefined,
  ): Promise<NextResponse> => {
    const profile = await getUserProfile(accessToken);
    const response = NextResponse.json({
      accessToken,
      expiresInSec,
      profile,
      // `streaming` only functions on Premium; tell the UI up front.
      premium: profile?.product === 'premium',
    });
    if (refreshToken) setRefresh(response, refreshToken);
    return response;
  };

  try {
    /* ── begin: mint state + challenge, hand back the authorize URL ────── */
    if (action === 'begin') {
      const { state, challenge, cookieValue } = beginAuth();
      const params = new URLSearchParams({
        client_id: cfg.spotify.clientId ?? '',
        response_type: 'code',
        redirect_uri: redirectUriFor(request),
        scope: SPOTIFY_SCOPES.join(' '),
        state,
        code_challenge_method: 'S256',
        code_challenge: challenge,
      });
      const response = NextResponse.json({
        authorizeUrl: `${AUTHORIZE_URL}?${params.toString()}`,
      });
      /*
       * The verifier travels with the browser, not in this process's memory.
       * `lax` is required, not merely tolerated: the callback arrives as a
       * top-level navigation from accounts.spotify.com, and `strict` would
       * withhold the cookie exactly when it is needed.
       */
      response.cookies.set(pkceCookieName(secure), cookieValue, {
        httpOnly: true,
        secure,
        sameSite: 'lax',
        path: '/',
        maxAge: PKCE_COOKIE_MAX_AGE,
      });
      return response;
    }

    /* ── logout ───────────────────────────────────────────────────────── */
    if (action === 'logout') {
      const response = NextResponse.json({ ok: true });
      clearRefresh(response);
      return response;
    }

    /* ── exchange: runs on the redirect origin (127.0.0.1) ────────────── */
    if (action === 'exchange') {
      const code = str(body.code);
      const state = str(body.state, 200);
      if (!code || !state) {
        return NextResponse.json(
          {
            error: appError('E_AUTH_REQUIRED', {
              message: 'The sign-in reply was incomplete.',
            }),
          },
          { status: 400 },
        );
      }

      /*
       * The verifier comes back in the cookie `begin` set, and only counts if
       * the state inside it matches the one Spotify echoed. Single use: the
       * cookie is cleared on every outcome below, success or failure, so a
       * replayed callback has nothing left to redeem.
       */
      pkceSpent = true;
      const verifier = takeVerifier(jar.get(pkceCookie)?.value, state);

      if (!verifier) {
        return clearPkce(
          NextResponse.json(
            {
              error: appError('E_AUTH_REQUIRED', {
                message: 'That sign-in link has expired. Please try connecting again.',
              }),
            },
            { status: 400 },
          ),
        );
      }

      // Must be byte-identical to the one sent to /authorize, or Spotify
      // rejects the exchange.
      const tokens = await exchangeAuthorizationCode(
        code,
        verifier,
        redirectUriFor(request),
      );
      const response = await respondWithSession(
        tokens.accessToken,
        tokens.expiresInSec,
        tokens.refreshToken,
      );

      // Park the session in case the callback has to hop back to a different
      // origin. Only local development ever claims it; see session.ts.
      if (tokens.refreshToken) {
        const handoff = createHandoff(tokens.refreshToken);
        const payload = await response.json();
        const withHandoff = NextResponse.json({ ...payload, handoff });
        setRefresh(withHandoff, tokens.refreshToken);
        return clearPkce(withHandoff);
      }
      return clearPkce(response);
    }

    /* ── adopt: the app origin claims the session ─────────────────────── */
    if (action === 'adopt') {
      const handoff = str(body.handoff, 100);
      const refreshToken = handoff ? takeHandoff(handoff) : null;
      if (!refreshToken) {
        return NextResponse.json(
          {
            error: appError('E_AUTH_REQUIRED', {
              message: 'That sign-in could not be completed. Please try again.',
            }),
          },
          { status: 400 },
        );
      }
      const tokens = await refreshUserToken(refreshToken);
      return respondWithSession(
        tokens.accessToken,
        tokens.expiresInSec,
        tokens.refreshToken ?? refreshToken,
      );
    }

    /* ── refresh ──────────────────────────────────────────────────────── */
    if (action === 'refresh') {
      const stored = jar.get(REFRESH_COOKIE)?.value;
      if (!stored) {
        return NextResponse.json({ error: appError('E_AUTH_REQUIRED') }, { status: 401 });
      }
      const tokens = await refreshUserToken(stored);
      return respondWithSession(
        tokens.accessToken,
        tokens.expiresInSec,
        tokens.refreshToken,
      );
    }

    return NextResponse.json(
      { error: appError('E_UNKNOWN', { message: 'Unrecognised request.' }) },
      { status: 400 },
    );
  } catch (cause) {
    const error = toAppError(cause, 'E_AUTH_REQUIRED');
    const response = NextResponse.json({ error }, { status: 401 });
    // A dead refresh token should not keep failing forever.
    if (error.code === 'E_AUTH_REQUIRED') clearRefresh(response);
    // Spotify refused the code: the verifier went with it, so retire it here
    // rather than leaving a spent cookie behind for a replay to find.
    if (pkceSpent) clearPkce(response);
    return response;
  }
}

/** GET reports only whether a refresh cookie exists — never its value. */
export async function GET(): Promise<NextResponse> {
  const jar = await cookies();
  return NextResponse.json(
    { connected: Boolean(jar.get(REFRESH_COOKIE)?.value), configured: hasSpotifyApp() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
