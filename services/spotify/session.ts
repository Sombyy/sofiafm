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
 * Both halves run inside the same Node process, so the server is the one place
 * that can see across the split. The verifier lives here keyed by the OAuth
 * `state`, and the finished session is passed back over the origin boundary as
 * a single-use handoff id.
 *
 * Everything is short-lived, single-use and in memory: a verifier is worthless
 * after its exchange, and a handoff is consumed the moment the app claims it.
 */

import { randomBytes, createHash, randomUUID } from 'node:crypto';

/** An unclaimed sign-in is stale within minutes. */
const PENDING_TTL_MS = 10 * 60_000;
/** The hop between origins takes milliseconds; a minute is already generous. */
const HANDOFF_TTL_MS = 60_000;

interface Pending {
  verifier: string;
  createdAt: number;
}

interface Handoff {
  refreshToken: string;
  createdAt: number;
}

interface SessionStore {
  pending: Map<string, Pending>;
  handoffs: Map<string, Handoff>;
}

/* Pinned to globalThis so Next.js hot reload does not drop a sign-in midway. */
const KEY = Symbol.for('sofiafm.spotify.session');

function store(): SessionStore {
  const g = globalThis as unknown as Record<symbol, SessionStore | undefined>;
  g[KEY] ??= { pending: new Map(), handoffs: new Map() };
  return g[KEY];
}

function sweep(): void {
  const now = Date.now();
  const s = store();
  for (const [k, v] of s.pending) {
    if (now - v.createdAt > PENDING_TTL_MS) s.pending.delete(k);
  }
  for (const [k, v] of s.handoffs) {
    if (now - v.createdAt > HANDOFF_TTL_MS) s.handoffs.delete(k);
  }
}

/* ─────────────────────────────  PKCE helpers  ──────────────────────────── */

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Begin a sign-in. Returns the `state` to send to Spotify and the S256
 * challenge derived from a verifier only the server retains.
 */
export function beginAuth(): { state: string; challenge: string } {
  sweep();
  const verifier = base64Url(randomBytes(64));
  const state = base64Url(randomBytes(24));
  const challenge = base64Url(createHash('sha256').update(verifier).digest());

  store().pending.set(state, { verifier, createdAt: Date.now() });
  return { state, challenge };
}

/**
 * Redeem the verifier for a state. Single use: a replayed callback finds
 * nothing, which is what makes the state check a real CSRF defence rather
 * than a formality.
 */
export function takeVerifier(state: string): string | null {
  sweep();
  const s = store();
  const pending = s.pending.get(state);
  if (!pending) return null;
  s.pending.delete(state);
  if (Date.now() - pending.createdAt > PENDING_TTL_MS) return null;
  return pending.verifier;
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
