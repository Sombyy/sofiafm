'use client';

/**
 * NOW PLAYING — the room's, not yours.
 *
 * Transport controls here do not touch the local engine. They post an action to
 * the room, the server changes the truth, and every listener (including this
 * one) follows. That is why pause looks slightly "remote": it is.
 *
 * The YouTube panel is rendered visible and at least 200x200px, as YouTube's
 * terms require for an embedded player.
 */

import { clockMs, heartMeter } from '@/lib/ascii';
import type {
  NowPlaying,
  PlaybackKind,
  Settings,
} from '@/types';
import type { SyncStatus } from '@/hooks/useSyncedPlayer';
import { Frame, Rule } from './Frame';
import { AsciiProgressBar, AsciiVolume } from './AsciiProgressBar';
import { AsciiVisualizer } from './AsciiVisualizer';
import { AsciiBeatingHeart } from './AsciiHearts';

const STATUS_LABEL: Record<SyncStatus, string> = {
  idle: 'STANDBY',
  tuning: 'TUNING IN',
  loading: 'LOADING',
  playing: 'PLAYING',
  paused: 'PAUSED',
  buffering: 'BUFFERING',
  error: 'FAULT',
};

const SOURCE_LABEL: Record<PlaybackKind, string> = {
  youtube: 'YOUTUBE',
  spotify: 'SPOTIFY',
  preview: 'PREVIEW',
};

export interface AsciiPlayerProps {
  nowPlaying: NowPlaying | null;
  position: number;
  status: SyncStatus;
  paused: boolean;
  settings: Settings;
  listeners: number;
  you: string;
  queueLength: number;
  drift: number;
  activeKind: PlaybackKind | null;
  usingFallback: boolean;
  /** Why the playing source is not the preferred one, when it is not. */
  sourceNotice: string | null;
  volume: number;
  muted: boolean;
  getSpectrum: () => Uint8Array | null;
  ytHostRef: React.RefObject<HTMLDivElement | null>;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (seconds: number) => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onOpenQueue: () => void;
  onResync: () => void;
}

export function AsciiPlayer({
  nowPlaying,
  position,
  status,
  paused,
  settings,
  listeners,
  you,
  queueLength,
  drift,
  activeKind,
  usingFallback,
  sourceNotice,
  volume,
  muted,
  getSpectrum,
  ytHostRef,
  onTogglePlay,
  onNext,
  onPrevious,
  onSeek,
  onVolume,
  onToggleMute,
  onOpenQueue,
  onResync,
}: AsciiPlayerProps): React.JSX.Element {
  const track = nowPlaying?.track ?? null;
  const isPlaying = status === 'playing';
  /*
   * Derive the stage from the ROOM's source, not from `activeKind`.
   *
   * `activeKind` is set while the engine is being built, which created a race:
   * the IFrame player mounted into a display:none element, came up 0x0, and
   * never fired onReady — so load() hung and the UI sat on "LOADING" forever.
   * The room's choice is known before any of that, so keying off it removes the
   * race completely.
   */
  const roomUsesYouTube = nowPlaying?.option.kind === 'youtube';
  const stageActive = roomUsesYouTube || activeKind === 'youtube';
  // The toggle controls SIZE, never visibility: YouTube's terms require an
  // embedded player to stay visible and at least 200x200 while it plays.
  const largeVideo = settings.showVideo;
  const isPreview = nowPlaying?.option.full === false;
  const outOfSync = Math.abs(drift) > 2.5;

  /* The stage must stay mounted whenever YouTube is the source, because the
     IFrame API needs a sized element to mount into before playback starts. */
  const videoStage = (
    <div hidden={!stageActive} aria-hidden={!stageActive}>
      <div className="mb-1 flex items-center justify-between text-[10px]">
        <span className="label">♥ VIDEO FEED</span>
        <span className="t-dimmer">youtube-nocookie.com</span>
      </div>
      <div className={largeVideo ? 'yt-stage' : 'yt-stage yt-stage--mini'}>
        <div ref={ytHostRef} />
        {/* Swallows every pointer event so the room's transport is the only
            way to change what is playing. See .yt-stage__shield. */}
        <div className="yt-stage__shield" aria-hidden="true" />
      </div>
    </div>
  );

  if (!track || !nowPlaying) {
    return (
      <Frame label="NOW PLAYING" as="section">
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <AsciiBeatingHeart playing={false} />
          <p className="m-0 t-dim text-sm">THE ROOM IS QUIET</p>
          <p className="m-0 t-dimmer text-xs">
            Search for a song — whatever you pick starts playing for everyone here.
          </p>
        </div>
        {videoStage}
      </Frame>
    );
  }

  return (
    <Frame
      label="NOW PLAYING ♥ FOR EVERYONE"
      variant="accent"
      className={isPlaying ? 'frame--live' : ''}
      meta={`${listeners} ${listeners === 1 ? 'HEART' : 'HEARTS'}`}
    >
      <div className="flex flex-col gap-3">
        {/* ── identity ─────────────────────────────────────────────────── */}
        <div className="flex items-start gap-3">
          <div className="hidden sm:block shrink-0">
            <AsciiBeatingHeart playing={isPlaying} />
          </div>

          {track.artwork ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={track.artwork}
              alt=""
              width={56}
              height={56}
              loading="lazy"
              decoding="async"
              className="hidden sm:block shrink-0"
              style={{ border: '1px solid var(--rule)' }}
            />
          ) : null}

          <div className="min-w-0 grow">
            <p className="m-0 clip text-sm sm:text-base t-accent glow-soft">
              {track.artist.toUpperCase()}
            </p>
            <p
              className={`m-0 clip text-base sm:text-xl ${isPlaying ? 'beat-glow' : 'glow'}`}
              style={{ color: 'var(--fg)', letterSpacing: '0.02em' }}
            >
              {track.title.toUpperCase()}
            </p>
            <p className="m-0 mt-0.5 clip text-xs t-dim">
              {[track.album?.name, track.releaseYear ? String(track.releaseYear) : null]
                .filter(Boolean)
                .join(' · ') || '—'}
            </p>
            <p className="m-0 mt-1 text-[11px] t-dimmer">
              <span aria-hidden="true">♥ </span>
              put on by{' '}
              <span className="t-dim">
                {nowPlaying.startedBy === you ? 'you' : nowPlaying.startedBy}
              </span>
            </p>
          </div>
        </div>

        {videoStage}

        <AsciiVisualizer
          getSpectrum={getSpectrum}
          status={isPlaying ? 'playing' : 'paused'}
          position={position}
          rows={2}
        />

        <AsciiProgressBar
          position={position}
          duration={nowPlaying.durationSec}
          onSeek={onSeek}
          disabled={status === 'loading'}
        />

        {/* ── transport ────────────────────────────────────────────────── */}
        <div className="transport">
          <button
            type="button"
            className="tbtn transport__step"
            onClick={onPrevious}
            aria-label="Restart this track for everyone"
          >
            <span aria-hidden="true">|◀◀</span>
          </button>

          <button
            type="button"
            className="tbtn tbtn--primary transport__play"
            onClick={onTogglePlay}
            aria-label={paused ? 'Resume for everyone' : 'Pause for everyone'}
            aria-pressed={!paused}
          >
            <span aria-hidden="true">{paused ? '▶  PLAY' : '❚❚ PAUSE'}</span>
          </button>

          <button
            type="button"
            className="tbtn transport__step"
            onClick={onNext}
            aria-label="Skip to the next track for everyone"
          >
            <span aria-hidden="true">▶▶|</span>
          </button>

          <AsciiVolume
            volume={volume}
            muted={muted}
            onChange={onVolume}
            onToggleMute={onToggleMute}
          />
        </div>

        <Rule />

        {/*
          ── readout ──────────────────────────────────────────────────────
          A fixed grid rather than a wrapping row of label/value pairs. The old
          flex-wrap put four to six items on one line at some widths and two
          ragged lines at others, so nothing ever sat under the same thing
          twice and the eye had to re-find every value. Cells of equal width
          give each fact one place to be, at every size.
        */}
        <dl className="readout">
          <div className="readout__cell">
            <dt className="readout__label">ROOM</dt>
            <dd className="readout__value">
              <span className="t-primary beat-scale" aria-hidden="true">
                {heartMeter(Math.min(1, listeners / 8), 5)}
              </span>{' '}
              <span className="t-dim">{listeners}</span>
            </dd>
          </div>

          <div className="readout__cell">
            <dt className="readout__label">SOURCE</dt>
            <dd className="readout__value">
              <span className={isPreview ? 't-warn' : 't-dim'}>
                {activeKind ? SOURCE_LABEL[activeKind] : '—'}
              </span>
              {usingFallback ? (
                <span className="readout__note t-warn">fallback for you</span>
              ) : null}
            </dd>
          </div>

          <div className="readout__cell">
            <dt className="readout__label">STATUS</dt>
            <dd
              className={`readout__value ${
                status === 'error' ? 't-error' : isPlaying ? 't-primary glow-soft' : 't-dim'
              }`}
              role="status"
            >
              {STATUS_LABEL[status]}
            </dd>
          </div>

          <div className="readout__cell">
            <dt className="readout__label">SYNC</dt>
            <dd className="readout__value">
              {outOfSync ? (
                <button type="button" className="tbtn readout__action" onClick={onResync}>
                  <span className="t-warn">
                    {drift > 0 ? '+' : ''}
                    {drift.toFixed(1)}s RESYNC
                  </span>
                </button>
              ) : (
                <span className="t-primary">
                  <span aria-hidden="true">♥ </span>IN TIME
                </span>
              )}
            </dd>
          </div>

          <div className="readout__cell">
            <dt className="readout__label">LENGTH</dt>
            <dd className="readout__value t-dim tabular-nums">
              {track.durationMs ? clockMs(track.durationMs) : '—'}
            </dd>
          </div>

          <div className="readout__cell">
            <dt className="readout__label">QUEUE</dt>
            <dd className="readout__value">
              <button type="button" className="tbtn readout__action" onClick={onOpenQueue}>
                <span className="t-dim">{queueLength} WAITING</span>
              </button>
            </dd>
          </div>
        </dl>

        {/*
         * Why the source above is not the one that was asked for. Choosing
         * SPOTIFY used to do nothing at all and say nothing at all; the screen
         * just kept reading PREVIEW as though the setting had never been
         * touched. Silence about it was the actual bug.
         */}
        {sourceNotice ? (
          <p className="m-0 text-[11px] t-warn" role="status">
            <span aria-hidden="true">♥ </span>
            {sourceNotice}
          </p>
        ) : null}

        <div className="openrow">
          <span className="label openrow__label">OPEN IN</span>
          <div className="openrow__links">
            {/*
              One link per PROVIDER. A track routinely carries several ids from
              the same catalogue — different pressings, singles and album cuts
              all match — and rendering them raw produced a row reading
              "ITUNES ITUNES ITUNES ITUNES DEEZER DEEZER", which tells the
              reader nothing and looks broken.
            */}
            {track.sources
              .filter(
                (source, index, all) =>
                  all.findIndex((other) => other.provider === source.provider) === index,
              )
              .map((source) => (
                <a
                  key={source.provider}
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tbtn openrow__link"
                >
                  {source.provider.toUpperCase()} <span aria-hidden="true">↗</span>
                </a>
              ))}
          </div>
        </div>
      </div>
    </Frame>
  );
}
