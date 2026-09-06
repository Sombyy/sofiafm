'use client';

/**
 * The bottom status strip: room presence, subsystem health, analyser mode, clock.
 *
 * The clock renders a placeholder on the server and fills in after mount, so the
 * markup matches and hydration stays quiet.
 */

import { useEffect, useState } from 'react';
import type { SystemStatus } from '@/types';

function Clock(): React.JSX.Element {
  const [time, setTime] = useState<string>('--:--:--');

  useEffect(() => {
    const tick = (): void => {
      const now = new Date();
      setTime(
        [now.getHours(), now.getMinutes(), now.getSeconds()]
          .map((n) => String(n).padStart(2, '0'))
          .join(':'),
      );
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <span className="tabular-nums t-dim" suppressHydrationWarning>
      {time}
    </span>
  );
}

export interface AsciiStatusBarProps {
  status: SystemStatus | null;
  online: boolean;
  listeners: number;
  connected: boolean;
  nowPlayingLabel: string | null;
  playing: boolean;
  /** true when the visualiser is reading a real analyser rather than swaying. */
  analyserLive: boolean;
  onOpenHelp: () => void;
  onOpenSettings: () => void;
}

export function AsciiStatusBar({
  status,
  online,
  listeners,
  connected,
  nowPlayingLabel,
  playing,
  analyserLive,
  onOpenHelp,
  onOpenSettings,
}: AsciiStatusBarProps): React.JSX.Element {
  const live = online && connected;

  return (
    <footer
      className="sticky bottom-0 z-40 w-full border-t"
      style={{ borderColor: 'var(--rule)', background: 'var(--bg-sunk)' }}
      aria-label="Room and system status"
    >
      <div className="nowrap-scroll mx-auto flex w-full max-w-6xl items-center gap-3 px-3 py-1.5 text-[11px]">
        <span className="flex shrink-0 items-center gap-1.5">
          <span
            className={live ? 't-primary beat-scale' : 't-error'}
            aria-hidden="true"
          >
            {live ? '♥' : '♡'}
          </span>
          {/* Only ever says something when something is wrong. A permanent
              "IN THE ROOM" next to a lit heart was saying it twice. */}
          {!live ? (
            <span className="t-error">{!online ? 'OFFLINE' : 'RECONNECTING'}</span>
          ) : null}
        </span>

        <span className="t-rule shrink-0" aria-hidden="true">
          │
        </span>

        <span className="shrink-0 t-dim">
          {listeners} LISTENING
        </span>

        <span className="t-rule shrink-0" aria-hidden="true">
          │
        </span>

        {status ? (
          <span className="flex shrink-0 items-center gap-2">
            {status.subsystems.map((subsystem) => (
              <span
                key={subsystem.id}
                className={subsystem.online ? 't-dim' : 't-dimmer'}
                title={subsystem.detail}
              >
                {subsystem.label}
                <span className={subsystem.online ? 't-primary' : 't-dimmer'}>
                  {subsystem.online ? '+' : '-'}
                </span>
              </span>
            ))}
          </span>
        ) : (
          <span className="t-dimmer shrink-0">PROBING…</span>
        )}

        {nowPlayingLabel ? (
          <>
            <span className="t-rule shrink-0" aria-hidden="true">
              │
            </span>
            <span className="clip t-dim" style={{ maxWidth: '26ch' }}>
              {playing ? '♪ ' : '❚❚ '}
              {nowPlayingLabel.toUpperCase()}
            </span>
            <span className="shrink-0 t-dimmer" title="Visualiser source">
              [{analyserLive ? 'FFT' : 'SWAY'}]
            </span>
          </>
        ) : null}

        <span className="grow" />

        <button type="button" className="tbtn shrink-0 text-[11px]" onClick={onOpenSettings}>
          <span className="kbd">S</span>
          <span className="hidden sm:inline">SETTINGS</span>
        </button>
        <button type="button" className="tbtn shrink-0 text-[11px]" onClick={onOpenHelp}>
          <span className="kbd">?</span>
          <span className="hidden sm:inline">HELP</span>
        </button>

        <span className="t-rule shrink-0 hidden sm:inline" aria-hidden="true">
          │
        </span>
        <span className="hidden shrink-0 sm:inline">
          <Clock />
        </span>
      </div>
    </footer>
  );
}
