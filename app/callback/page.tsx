'use client';

/**
 * Spotify OAuth landing page.
 *
 * Reads `code` and `state` from the redirect, hands them to the server for the
 * PKCE exchange, then returns the user to wherever they started. The `state`
 * value is checked against the one we generated, so a forged redirect cannot
 * complete a sign-in.
 */

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSpotifyAuth } from '@/hooks/useSpotifyAuth';

type Phase = 'working' | 'done' | 'error';

function CallbackInner(): React.JSX.Element {
  const router = useRouter();
  const params = useSearchParams();
  const { completeCallback } = useSpotifyAuth();

  const [phase, setPhase] = useState<Phase>('working');
  const [message, setMessage] = useState('EXCHANGING AUTHORISATION CODE…');
  // React 18+ mounts effects twice in dev; the code is single-use.
  const startedRef = useRef(false);

  /*
   * The whole exchange is one single-use side effect: the authorisation code is
   * valid exactly once, so it cannot be re-run by a render that React decides
   * to throw away. The synchronous branches below report the outcome of reading
   * that same one-shot input, and belong with it rather than split into a
   * derived value that would then have to be reconciled with the async result.
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    const denied = params.get('error');
    if (denied) {
      setPhase('error');
      setMessage(
        denied === 'access_denied'
          ? 'Sign-in was cancelled. YouTube and preview playback still work.'
          : 'Spotify declined the sign-in request.',
      );
      return;
    }

    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) {
      setPhase('error');
      setMessage('That callback was missing its authorisation code.');
      return;
    }

    void completeCallback(code, state)
      .then(({ handoff, returnTo }) => {
        setPhase('done');
        setMessage('CONNECTED. RETURNING TO TERMINAL…');
        window.setTimeout(() => {
          /*
           * Spotify forces this callback onto 127.0.0.1, but YouTube will not
           * embed rights-managed music there. Hop back to localhost, carrying a
           * single-use handoff id — the cookie just set on THIS origin is
           * invisible over there, so the session has to travel in the URL.
           */
          const back = new URL(returnTo || '/', window.location.origin);
          if (back.hostname === '127.0.0.1') back.hostname = 'localhost';

          /*
           * The session cookie was just set on THIS origin, so it only needs to
           * travel if we are leaving. On a deployed site we are not: the
           * callback lands on the same host the app runs on, and putting a
           * handoff id in the URL there would send the app to claim a session
           * out of server memory for no reason — which is precisely what broke
           * on multi-instance hosts.
           */
          const crossOrigin = back.origin !== window.location.origin;
          if (crossOrigin && handoff) back.searchParams.set('sp', handoff);

          if (crossOrigin) {
            window.location.replace(back.toString());
          } else {
            router.replace(back.pathname + back.search);
          }
        }, 550);
      })
      .catch((cause: unknown) => {
        setPhase('error');
        setMessage(
          cause instanceof Error ? cause.message : 'The Spotify sign-in could not be completed.',
        );
      });
  }, [completeCallback, params, router]);
  /* eslint-enable react-hooks/set-state-in-effect */

  return (
    <main className="crt-scanlines crt-vignette flex min-h-dvh items-center justify-center px-4">
      <div
        className="w-full max-w-lg border p-5 text-sm"
        style={{
          borderColor: phase === 'error' ? 'var(--error)' : 'var(--rule)',
          background: 'var(--bg-raise)',
        }}
        role="status"
        aria-live="polite"
      >
        <p className="m-0 label">SPOTIFY / OAUTH 2.0 PKCE</p>
        <p
          className={`m-0 mt-2 ${phase === 'error' ? 't-error' : 't-primary glow-soft'}`}
        >
          {phase === 'working' ? (
            <>
              <span className="cursor-blink" aria-hidden="true">
                █
              </span>{' '}
            </>
          ) : null}
          {message}
        </p>

        {phase === 'error' ? (
          <button
            type="button"
            className="tbtn tbtn--primary mt-4 text-sm"
            onClick={() => router.replace('/')}
          >
            <span className="kbd">ENTER</span> RETURN TO TERMINAL
          </button>
        ) : null}
      </div>
    </main>
  );
}

export default function SpotifyCallbackPage(): React.JSX.Element {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-dvh items-center justify-center">
          <p className="t-dim text-sm">LOADING…</p>
        </main>
      }
    >
      <CallbackInner />
    </Suspense>
  );
}
