'use client';

/** Settings: appearance, playback source, Spotify connection, and privacy. */

import type { Settings, SourcePreference, SystemStatus, ThemeId } from '@/types';
import type { SpotifyAuthState } from '@/hooks/useSpotifyAuth';
import { Rule } from './Frame';
import { Modal } from './Modal';

const THEMES: ReadonlyArray<readonly [ThemeId, string]> = [
  ['rose', 'ROSE ♥'],
  ['phosphor', 'PHOSPHOR P1'],
  ['amber', 'AMBER P3'],
  ['ice', 'ICE CRT'],
  ['paper', 'PAPER (HIGH CONTRAST)'],
];

const SOURCES: ReadonlyArray<readonly [SourcePreference, string]> = [
  ['auto', 'AUTO'],
  ['youtube', 'YOUTUBE'],
  ['spotify', 'SPOTIFY'],
  ['preview', 'PREVIEW'],
];

function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <label
      className={`flex items-start gap-3 ${disabled ? 'opacity-45' : 'cursor-pointer'}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="sr-only"
      />
      <span className="t-primary shrink-0 select-none" aria-hidden="true">
        [{checked ? 'X' : ' '}]
      </span>
      <span className="min-w-0">
        <span className={checked ? 't-primary' : ''}>{label}</span>
        {description ? (
          <span className="block text-xs t-dimmer">{description}</span>
        ) : null}
      </span>
    </label>
  );
}

function Choice<T extends string>({
  legend,
  options,
  value,
  onChange,
}: {
  legend: string;
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (next: T) => void;
}): React.JSX.Element {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="label mb-1 p-0">{legend}</legend>
      <div className="flex flex-wrap gap-1">
        {options.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="tbtn text-xs"
            aria-pressed={value === id}
            onClick={() => onChange(id)}
          >
            <span aria-hidden="true">{value === id ? '(•)' : '( )'}</span>
            {label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export interface AsciiSettingsProps {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  toggle: (key: keyof Settings) => void;
  status: SystemStatus | null;
  spotify: SpotifyAuthState & {
    connect: () => Promise<void>;
    disconnect: () => Promise<void>;
  };
  historyCount: number;
}

export function AsciiSettings({
  open,
  onClose,
  settings,
  setSetting,
  toggle,
  status,
  spotify,
  historyCount,
}: AsciiSettingsProps): React.JSX.Element | null {
  return (
    <Modal open={open} title="SETTINGS" onClose={onClose}>
      <div className="flex flex-col gap-4 text-sm">
        <Choice
          legend="PALETTE"
          options={THEMES}
          value={settings.theme}
          onChange={(theme) => setSetting('theme', theme)}
        />

        <Rule label="DISPLAY" />
        <div className="grid gap-2 sm:grid-cols-2">
          <Toggle
            label="SCANLINES"
            checked={settings.scanlines}
            onChange={() => toggle('scanlines')}
          />
          <Toggle label="PHOSPHOR GLOW" checked={settings.glow} onChange={() => toggle('glow')} />
          <Toggle label="SIGNAL NOISE" checked={settings.noise} onChange={() => toggle('noise')} />
          <Toggle
            label="CRT FLICKER"
            checked={settings.crtFlicker}
            onChange={() => toggle('crtFlicker')}
          />
          <Toggle
            label="LARGE VIDEO PANEL"
            description="Off shrinks it to 220x200. YouTube requires the embedded player to stay visible while it plays, so it is never hidden entirely."
            checked={settings.showVideo}
            onChange={() => toggle('showVideo')}
          />
        </div>
        <p className="m-0 text-xs t-dimmer">
          All motion is disabled automatically if your system asks for reduced motion.
        </p>

        <Rule label="PLAYBACK" />
        <Choice
          legend="PREFERRED SOURCE"
          options={SOURCES}
          value={settings.sourcePreference}
          onChange={(source) => setSetting('sourcePreference', source)}
        />
        <Toggle
          label="AUTOPLAY THE BEST MATCH"
          description="Only when confidence is high. Otherwise you always get to choose."
          checked={settings.autoplayBestMatch}
          onChange={() => toggle('autoplayBestMatch')}
        />

        <Rule label="SPOTIFY" />
        {!spotify.configured ? (
          <p className="m-0 t-dim text-xs">
            Not configured on this deployment. Add SPOTIFY_CLIENT_ID,
            SPOTIFY_CLIENT_SECRET and NEXT_PUBLIC_SPOTIFY_CLIENT_ID to enable it.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="label">ACCOUNT</span>
              <span className={spotify.connected ? 't-primary' : 't-dim'}>
                {spotify.status === 'checking'
                  ? 'CHECKING…'
                  : spotify.connected
                    ? `${spotify.displayName ?? 'CONNECTED'}${spotify.premium ? ' · PREMIUM' : ' · FREE'}`
                    : 'NOT CONNECTED'}
              </span>
              <button
                type="button"
                className="tbtn text-xs"
                onClick={() => {
                  if (spotify.connected) void spotify.disconnect();
                  else void spotify.connect();
                }}
              >
                {spotify.connected ? 'DISCONNECT' : 'CONNECT SPOTIFY'}
              </button>
            </div>
            {spotify.message ? (
              <p className="m-0 text-xs t-warn">{spotify.message}</p>
            ) : (
              <p className="m-0 text-xs t-dimmer">
                Spotify permits in-browser playback only for Premium accounts, through
                their Web Playback SDK. Free accounts get the official embed instead.
              </p>
            )}
          </div>
        )}

        <Rule label="HISTORY" />
        <div className="flex flex-col gap-2">
          <p className="m-0 text-xs t-dim">
            Every search and every song put on is recorded automatically to{' '}
            <span className="t-primary">data/history.json</span> on the server. It is
            a log of what the room listened to, so there is nothing here to switch
            off and nothing to erase.
          </p>
          <Toggle
            label="LET PAST PICKS INFLUENCE RANKING"
            description="Applied on your device, after results arrive."
            checked={settings.personalizeRanking}
            onChange={() => toggle('personalizeRanking')}
          />
          <span className="text-xs t-dimmer">{historyCount} entries recorded</span>
        </div>

        {status ? (
          <>
            <Rule label="SUBSYSTEMS" />
            <ul className="m-0 list-none p-0 text-xs">
              {status.subsystems.map((subsystem) => (
                <li key={subsystem.id} className="flex items-baseline gap-2">
                  <span className={subsystem.online ? 't-primary' : 't-dimmer'}>
                    [{subsystem.online ? '•' : ' '}]
                  </span>
                  <span style={{ minWidth: '9ch' }}>{subsystem.label}</span>
                  <span className="t-dim">{subsystem.detail}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
