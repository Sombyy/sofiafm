'use client';

/**
 * The TUNE IN gate.
 *
 * Browsers refuse to start audio without a user gesture, and a shared room
 * makes that unusually visible: the music is already playing for everyone else
 * while this tab sits silent. Rather than failing quietly, we ask for the
 * gesture explicitly and say what is already going on behind it.
 */

import { HEART_LARGE } from '@/lib/ascii';
import type { RoomSnapshot } from '@/types';
import { Frame } from './Frame';

export function AsciiTuneIn({
  snapshot,
  listeners,
  connected,
  onTuneIn,
}: {
  snapshot: RoomSnapshot | null;
  listeners: number;
  connected: boolean;
  onTuneIn: () => void;
}): React.JSX.Element {
  const playing = snapshot?.nowPlaying ?? null;

  return (
    <div className="tune-in">
      <div className="w-full" style={{ maxWidth: '34rem' }}>
        <Frame label="SOFIAFM ♥ LIVE" variant="accent" as="div">
          <div className="flex flex-col items-center gap-4 py-2 text-center">
            <pre
              className="ascii m-0 t-primary throb glow"
              style={{ fontSize: 'clamp(6px, 1.6vw, 11px)' }}
              aria-hidden="true"
            >
              {HEART_LARGE.join('\n')}
            </pre>

            <div>
              <p className="m-0 text-sm t-accent glow-soft">
                {playing ? 'ALREADY PLAYING IN THE ROOM' : 'THE ROOM IS QUIET'}
              </p>
              {playing ? (
                <p className="m-0 mt-1 text-base" style={{ color: 'var(--fg)' }}>
                  {playing.track.artist.toUpperCase()}
                  <span className="t-rule"> — </span>
                  {playing.track.title.toUpperCase()}
                </p>
              ) : (
                <p className="m-0 mt-1 text-xs t-dim">
                  Search for something and it starts playing for everyone.
                </p>
              )}
            </div>

            <button
              type="button"
              className="tbtn tbtn--primary text-base px-6"
              onClick={onTuneIn}
              autoFocus
            >
              <span aria-hidden="true">♥</span>
              <span>TUNE IN</span>
              <span aria-hidden="true">♥</span>
            </button>

            <p className="m-0 text-xs t-dimmer">
              Your browser needs one tap before it will play sound. After this you
              are in sync with everyone else, to the second.
            </p>

            <div className="flex items-center gap-3 text-xs">
              <span className={connected ? 't-primary' : 't-warn'}>
                <span aria-hidden="true">{connected ? '♥' : '♡'}</span>{' '}
                {connected ? 'CONNECTED' : 'CONNECTING…'}
              </span>
              <span className="t-rule" aria-hidden="true">
                │
              </span>
              <span className="t-dim">
                {listeners} {listeners === 1 ? 'LISTENER' : 'LISTENERS'}
              </span>
            </div>
          </div>
        </Frame>
      </div>
    </div>
  );
}
