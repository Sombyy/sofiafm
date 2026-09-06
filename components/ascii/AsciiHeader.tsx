'use client';

/**
 * The wordmark.
 *
 * Two sizes, both real character art. Which one shows is decided in CSS, not
 * JavaScript, so the server and client markup always agree (no hydration
 * mismatch) and the correct one is painted on the very first frame.
 */

import { LOGO_LARGE, LOGO_SMALL } from '@/lib/ascii';

export function AsciiHeader({
  compact = false,
  tagline = 'INTELLIGENT MUSIC SEARCH TERMINAL',
}: {
  compact?: boolean;
  tagline?: string;
}): React.JSX.Element {
  if (compact) {
    return (
      <div className="flex items-center gap-3">
        <pre className="ascii logo-mini glow m-0" aria-hidden="true">
          {LOGO_SMALL.join('\n')}
        </pre>
        <span className="sr-only">TTY.FM</span>
      </div>
    );
  }

  return (
    <header className="flex flex-col items-center gap-3 text-center">
      <h1 className="m-0 leading-none">
        <span className="sr-only">TTY.FM — {tagline}</span>
        <pre className="ascii logo-large glow m-0" aria-hidden="true">
          {LOGO_LARGE.join('\n')}
        </pre>
      </h1>
      <p
        className="label m-0"
        style={{ letterSpacing: '0.34em', fontSize: 'clamp(8px, 1.4vw, 11px)' }}
        aria-hidden="true"
      >
        {tagline}
      </p>
    </header>
  );
}
