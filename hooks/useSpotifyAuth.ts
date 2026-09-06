'use client';

/**
 * Spotify Authorization Code + PKCE, browser half.
 *
 * THE VERIFIER LIVES ON THE SERVER, not in this browser, and that is not
 * over-engineering — it is forced by a genuine conflict between two platforms:
 *
 *   Spotify accepts loopback redirect URIs only as `127.0.0.1`, never
 *   `localhost`. YouTube refuses to embed rights-managed music on `127.0.0.1`
 *   but plays it happily on `localhost`.
 *
 * So the app runs on one origin and OAuth completes on the other. Browsers keep
 * those strictly apart: a verifier written to sessionStorage on localhost is
 * simply absent at 127.0.0.1, which made every sign-in fail with "the reply did
 * not match this browser session". Both origins reach the same Node process, so
 * the server holds the verifier (keyed by `state`) and hands the finished
 * session back over a single-use `?sp=` id.
 *
 * The access token is still never persisted. On load we mint a fresh one from
 * the httpOnly refresh cookie; if that fails, you simply are not connected.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

/** Single-use id that carries a finished session across the origin split. */
const HANDOFF_PARAM = 'sp';
/** Where to return after the round trip. Not sensitive. */
const RETURN_KEY = 'sofiafm.sp.return';

export interface SpotifyAuthState {
  configured: boolean;
  connected: boolean;
  premium: boolean;
  displayName: string | null;
  status: 'idle' | 'checking' | 'connected' | 'error';
  message: string | null;
}

interface TokenReply {
  accessToken?: string;
  expiresInSec?: number;
  premium?: boolean;
  profile?: { displayName?: string; product?: string } | null;
  handoff?: string;
  error?: { message?: string };
}

export function useSpotifyAuth(): SpotifyAuthState & {
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  getToken: () => Promise<string | null>;
  completeCallback: (
    code: string,
    state: string,
  ) => Promise<{ handoff?: string; returnTo: string }>;
} {
  const configured = (process.env.NEXT_PUBLIC_SPOTIFY_CLIENT_ID ?? '').length > 0;

  const [auth, setAuth] = useState<SpotifyAuthState>({
    configured,
    connected: false,
    premium: false,
    displayName: null,
    status: 'idle',
    message: null,
  });

  const tokenRef = useRef<{ value: string; expiresAt: number } | null>(null);
  const refreshingRef = useRef<Promise<string | null> | null>(null);

  const applyReply = useCallback((reply: TokenReply): string | null => {
    if (!reply.accessToken) return null;
    tokenRef.current = {
      value: reply.accessToken,
      // Refresh a minute early so the SDK never sees an expired token.
      expiresAt: Date.now() + Math.max(30, (reply.expiresInSec ?? 3600) - 60) * 1000,
    };
    setAuth((previous) => ({
      ...previous,
      connected: true,
      premium: reply.premium === true,
      displayName: reply.profile?.displayName ?? null,
      status: 'connected',
      message:
        reply.premium === true
          ? null
          : 'Connected, but this account is not Premium — Spotify does not permit in-browser playback without it.',
    }));
    return reply.accessToken;
  }, []);

  const refresh = useCallback(async (): Promise<string | null> => {
    if (refreshingRef.current) return refreshingRef.current;

    const task = (async (): Promise<string | null> => {
      try {
        const response = await fetch('/api/spotify/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'refresh' }),
        });
        if (!response.ok) {
          tokenRef.current = null;
          setAuth((previous) => ({
            ...previous,
            connected: false,
            premium: false,
            displayName: null,
            status: 'idle',
          }));
          return null;
        }
        return applyReply((await response.json()) as TokenReply);
      } catch {
        return null;
      } finally {
        refreshingRef.current = null;
      }
    })();

    refreshingRef.current = task;
    return task;
  }, [applyReply]);

  /* Restore a previous session on mount, but only if a cookie exists. */
  useEffect(() => {
    if (!configured) return undefined;
    let cancelled = false;

    void (async () => {
      setAuth((previous) => ({ ...previous, status: 'checking' }));
      try {
        const probe = await fetch('/api/spotify/token');
        const info = (await probe.json()) as { connected?: boolean };
        if (cancelled) return;
        if (info.connected) await refresh();
        else setAuth((previous) => ({ ...previous, status: 'idle' }));
      } catch {
        if (!cancelled) setAuth((previous) => ({ ...previous, status: 'idle' }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [configured, refresh]);

  /**
   * Claim a session that was completed on the OTHER origin. The id arrives as
   * ?sp=... , is single-use, and is stripped from the URL immediately.
   */
  useEffect(() => {
    if (!configured) return;
    const url = new URL(window.location.href);
    const handoff = url.searchParams.get(HANDOFF_PARAM);
    if (!handoff) return;

    url.searchParams.delete(HANDOFF_PARAM);
    window.history.replaceState({}, '', url.toString());

    void (async () => {
      try {
        const response = await fetch('/api/spotify/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'adopt', handoff }),
        });
        if (response.ok) applyReply((await response.json()) as TokenReply);
      } catch {
        /* the listener can simply press connect again */
      }
    })();
  }, [applyReply, configured]);

  const getToken = useCallback(async (): Promise<string | null> => {
    const current = tokenRef.current;
    if (current && current.expiresAt > Date.now()) return current.value;
    return refresh();
  }, [refresh]);

  const connect = useCallback(async (): Promise<void> => {
    if (!configured) return;
    try {
      // The server mints verifier + challenge + state and keeps the verifier.
      const response = await fetch('/api/spotify/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'begin' }),
      });
      const data = (await response.json()) as {
        authorizeUrl?: string;
        error?: { message?: string };
      };
      if (!response.ok || !data.authorizeUrl) {
        setAuth((previous) => ({
          ...previous,
          status: 'error',
          message: data.error?.message ?? 'Could not start the Spotify sign-in.',
        }));
        return;
      }
      try {
        localStorage.setItem(RETURN_KEY, window.location.pathname);
      } catch {
        /* convenience only */
      }
      window.location.assign(data.authorizeUrl);
    } catch {
      setAuth((previous) => ({
        ...previous,
        status: 'error',
        message: 'Could not reach the server to start sign-in.',
      }));
    }
  }, [configured]);

  const disconnect = useCallback(async (): Promise<void> => {
    tokenRef.current = null;
    await fetch('/api/spotify/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    }).catch(() => undefined);
    setAuth((previous) => ({
      ...previous,
      connected: false,
      premium: false,
      displayName: null,
      status: 'idle',
      message: null,
    }));
  }, []);

  /**
   * Called by /callback on the redirect origin. Returns the handoff id the
   * app's real origin uses to claim the finished session.
   */
  const completeCallback = useCallback(
    async (
      code: string,
      state: string,
    ): Promise<{ handoff?: string; returnTo: string }> => {
      let returnTo = '/';
      try {
        returnTo = localStorage.getItem(RETURN_KEY) ?? '/';
        localStorage.removeItem(RETURN_KEY);
      } catch {
        /* fall back to the root */
      }

      // No verifier is sent: the server kept it, keyed by `state`.
      const response = await fetch('/api/spotify/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'exchange', code, state }),
      });

      const reply = (await response.json()) as TokenReply;
      if (!response.ok || !reply.accessToken) {
        throw new Error(reply.error?.message ?? 'Spotify rejected the sign-in.');
      }

      applyReply(reply);
      return { handoff: reply.handoff, returnTo };
    },
    [applyReply],
  );

  return { ...auth, connect, disconnect, getToken, completeCallback };
}
