/**
 * Server-side PKCE state and cross-origin session handoff. SERVER ONLY.
 *
 * THE PROBLEM THIS SOLVES.
 *
 * Spotify only accepts loopback redirect URIs by literal IP — `127.0.0.1` — and
 * rejects `localhost`. YouTube is the mirror image: it refuses to embed
 * rights-managed music on a `127.0.0.1` origin but plays it happily on
 * `localhost`. So the app has to live on one origin and finish OAuth on the
 * other, and browsers treat those as entirely separate:
 *
 *   - sessionStorage written on localhost is INVISIBLE at 127.0.0.1, so the
 *     PKCE verifier vanished before the callback could use it
 *   - a refresh-token cookie set at 127.0.0.1 is INVISIBLE to localhost, so
 *     even a successful exchange would not have persisted
 *
 * TWO MECHANISMS, DELIBERATELY DIFFERENT.
 *
 * The PKCE verifier travels in an httpOnly cookie. It used to sit in a Map in
 * this process, which was fine on one server and silently fatal on several:
 * `begin` and `exchange` are two separate requests, so on a host that spreads
 * them across instances the second one found nothing and every sign-in died
 * with "that sign-in link has expired". The cookie rides along with the browser
 * that owns the sign-in, so it is correct on any number of instances.
 *
 * The handoff cannot be a cookie, because escaping a cookie is its entire
 * purpose: a cookie set on 127.0.0.1 is invisible to localhost. It stays in
 * memory, and that is safe — the only situation that uses it is the loopback
 * origin split, which is local development, which is always one process. In
 * production the callback returns to the origin it is already on, so no handoff
 * is claimed at all.
 *
 * Everything is short-lived and single-use: a verifier is worthless after its
 * exchange, and a handoff dies the moment the app claims it.
 */

import { randomBytes, createHash, randomUUID } from 'node:crypto';

/** An unclaimed sign-in is stale within minutes. */
const PENDING_TTL_MS = 10 * 60_000;
/** The hop between origins takes milliseconds; a minute is already generous. */
const HANDOFF_TTL_MS = 60_000;

interface Handoff {
  refreshToken: string;
  createdAt: number;
}

interface SessionStore {
  handoffs: Map<string, Handoff>;
}

/* Pinned to globalThis so Next.js hot reload does not drop a sign-in midway. */
const KEY = Symbol.for('sofiafm.spotify.session');

function store(): SessionStore {
  const g = globalThis as unknown as Record<symbol, SessionStore | undefined>;
  g[KEY] ??= { handoffs: new Map() };
  return g[KEY];
}

function sweep(): void {
  const now = Date.now();
  const s = store();
  for (const [k, v] of s.handoffs) {
    if (now - v.createdAt > HANDOFF_TTL_MS) s.handoffs.delete(k);
  }
}

/* ─────────────────────────────  PKCE helpers  ──────────────────────────── */

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The cookie the verifier rides in.
 *
 * Two names, because `__Host-` is the strong one and it cannot be used without
 * HTTPS. The prefix is not decoration: it forbids a `Domain` attribute, and
 * that is what stops a sibling host on a shared suffix — `*.onrender.com`,
 * `*.vercel.app` — from writing a cookie our origin would then read back. On
 * plain-http local development we fall back to the ordinary name.
 */
export const PKCE_COOKIE = '__Host-sofiafm_pkce';
export const PKCE_COOKIE_INSECURE = 'sofiafm_pkce';

export function pkceCookieName(secure: boolean): string {
  return secure ? PKCE_COOKIE : PKCE_COOKIE_INSECURE;
}

/** Seconds, for the cookie's own Max-Age. */
export const PKCE_COOKIE_MAX_AGE = PENDING_TTL_MS / 1000;

export interface PkceStart {
  /** Sent to Spotify, and echoed back to us on the callback. */
  state: string;
  /** Sent to Spotify. */
  challenge: string;
  /** Goes in the cookie, never in a URL and never to the browser's JS. */
  cookieValue: string;
}

/**
 * Begin a sign-in: a fresh verifier, the S256 challenge derived from it, and
 * the cookie value that carries the verifier to the exchange.
 */
export function beginAuth(now: number = Date.now()): PkceStart {
  const verifier = base64Url(randomBytes(64));
  const state = base64Url(randomBytes(24));
  const challenge = base64Url(createHash('sha256').update(verifier).digest());
  return { state, challenge, cookieValue: `${state}.${verifier}.${now}` };
}

/**
 * Redeem the verifier a cookie is carrying, for the `state` Spotify just
 * echoed back.
 *
 * The state comparison IS the CSRF defence. An attacker who lures someone onto
 * `/callback?code=…&state=…` of their choosing cannot also write this cookie,
 * so the two cannot be made to agree, and the exchange refuses. That argument
 * is only as good as the cookie being unwritable by anyone else, which is what
 * `__Host-` above buys.
 */
export function takeVerifier(
  cookieValue: string | undefined,
  state: string,
  now: number = Date.now(),
): string | null {
  if (!cookieValue || !state) return null;

  const parts = cookieValue.split('.');
  if (parts.length !== 3) return null;
  const [cookieState, verifier, issuedAt] = parts as [string, string, string];
  if (!cookieState || !verifier) return null;

  // Length-independent comparison is pointless here — both values are already
  // public to the party that holds them — but the equality must be exact.
  if (cookieState !== state) return null;

  const issued = Number(issuedAt);
  if (!Number.isFinite(issued)) return null;
  // A clock that jumped backwards should expire the sign-in, not extend it.
  if (now - issued > PENDING_TTL_MS || now < issued - 60_000) return null;

  return verifier;
}

/* ────────────────────────  cross-origin handoff  ───────────────────────── */

/** Park a finished session so the other origin can claim it once. */
export function createHandoff(refreshToken: string): string {
  sweep();
  const id = randomUUID();
  store().handoffs.set(id, { refreshToken, createdAt: Date.now() });
  return id;
}

/** Claim a handoff. Single use — the id is dead the moment it is read. */
export function takeHandoff(id: string): string | null {
  sweep();
  const s = store();
  const handoff = s.handoffs.get(id);
  if (!handoff) return null;
  s.handoffs.delete(id);
  if (Date.now() - handoff.createdAt > HANDOFF_TTL_MS) return null;
  return handoff.refreshToken;
}
