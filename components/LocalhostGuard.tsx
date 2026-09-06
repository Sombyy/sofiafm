'use client';

/**
 * Sends 127.0.0.1 to localhost.
 *
 * WHY THIS EXISTS — it is not cosmetic. YouTube refuses to embed
 * rights-managed music on a `127.0.0.1` origin, returning player error 150,
 * while the identical video on `localhost` plays fine. Measured in one browser,
 * same code, same videos, only the hostname different:
 *
 *     http://127.0.0.1:3000   Toto BLOCKED(150)   Nirvana BLOCKED(150)
 *     http://localhost:3000   Toto PLAYS          Nirvana PLAYS
 *
 * Non-music videos play on both, which is what made this so easy to
 * misdiagnose as "record labels block embedding".
 *
 * ONE SHOT ONLY. Some browsers and dev tools normalise `localhost` straight
 * back to `127.0.0.1`, so a naive redirect spins forever — observed doing
 * exactly that. We therefore attempt it once per tab and, if we are still on
 * 127.0.0.1 afterwards, stop redirecting and show a link instead. A visible
 * banner is a far better failure than an infinite reload.
 *
 * Spotify requires the opposite (it rejects `localhost` as a redirect URI), so
 * /callback is exempt and hops back to localhost once the exchange is done.
 */

import { useEffect, useState } from 'react';

const ATTEMPT_KEY = 'sofiafm.localhost-redirect-attempted';

export function LocalhostGuard(): React.JSX.Element | null {
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    if (window.location.hostname !== '127.0.0.1') return;
    // Let the OAuth exchange finish on the origin Spotify demands.
    if (window.location.pathname.startsWith('/callback')) return;

    let alreadyTried = false;
    try {
      alreadyTried = sessionStorage.getItem(ATTEMPT_KEY) === '1';
      sessionStorage.setItem(ATTEMPT_KEY, '1');
    } catch {
      // Storage blocked: treat as "already tried" so we can never loop.
      alreadyTried = true;
    }

    if (alreadyTried) {
      /*
       * Derived from window.location and sessionStorage, neither of which the
       * server can see. Rendering the warning from a guess would put it in the
       * prerendered HTML for everyone; an effect keeps it to the one visitor
       * whose redirect actually failed.
       */
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setStuck(true);
      return;
    }

    const target = new URL(window.location.href);
    target.hostname = 'localhost';
    window.location.replace(target.toString());
  }, []);

  if (!stuck) return null;

  const localhostUrl =
    typeof window === 'undefined'
      ? '#'
      : (() => {
          const u = new URL(window.location.href);
          u.hostname = 'localhost';
          return u.toString();
        })();

  return (
    <div
      className="fixed inset-x-0 top-0 z-[80] px-3 py-2 text-center text-xs"
      style={{
        background: 'var(--bg-raise)',
        borderBottom: '1px solid var(--warn)',
        color: 'var(--warn)',
      }}
      role="alert"
    >
      <span aria-hidden="true">♥ </span>
      Rights-managed music will not play on <strong>127.0.0.1</strong> — YouTube
      blocks music embeds on this address.{' '}
      <a href={localhostUrl} style={{ color: 'var(--primary)', fontWeight: 700 }}>
        Open on localhost instead →
      </a>
    </div>
  );
}
