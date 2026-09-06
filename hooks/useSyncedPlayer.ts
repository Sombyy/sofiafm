'use client';

/**
 * Follows the room.
 *
 * This hook owns no opinion about what should play — the server decides that.
 * Its whole job is to keep one local playback engine matching the room:
 *
 *   1. Room track changed        -> load it, starting at the room's position
 *   2. Room paused / resumed     -> pause / play locally
 *   3. Every couple of seconds   -> if we have drifted past the tolerance, seek
 *
 * Volume, mute and the video panel stay local, because sharing those between
 * strangers would be obnoxious.
 *
 * AUTOPLAY: browsers refuse to start audio without a gesture, so nothing plays
 * until the listener presses TUNE IN. That is a real constraint, surfaced as a
 * deliberate part of the UI rather than a silent failure.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLatest } from './useLatest';
import { appError } from '@/lib/errors';
import { PreviewAdapter } from '@/lib/player/preview';
import { SpotifyAdapter } from '@/lib/player/spotify';
import {
  buildSourceChain,
  spotifySkipMessage,
  type SpotifyAvailability,
} from '@/lib/player/sourceChain';
import { YouTubeAdapter } from '@/lib/player/youtube';
import {
  SYNC_TOLERANCE_SEC,
  type AppError,
  type PlaybackKind,
  type PlaybackOption,
  type RoomSnapshot,
  type SourcePreference,
} from '@/types';

type Engine = PreviewAdapter | YouTubeAdapter | SpotifyAdapter;

export type SyncStatus =
  | 'idle'
  | 'tuning'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'error';

export interface SyncedPlayer {
  status: SyncStatus;
  /** true once the listener has granted the gesture that lets audio start. */
  tunedIn: boolean;
  tuneIn: () => void;
  volume: number;
  muted: boolean;
  setVolume: (value: number) => void;
  nudgeVolume: (delta: number) => void;
  toggleMute: () => void;
  error: AppError | null;
  dismissError: () => void;
  ytHostRef: React.RefObject<HTMLDivElement | null>;
  getSpectrum: () => Uint8Array | null;
  /** The source this browser is actually using right now. */
  activeKind: PlaybackKind | null;
  /**
   * True when THIS listener had to drop to a lesser source than the room's —
   * usually because the video is not embeddable in their country. They stay in
   * sync; they just hear a different rendition of the same moment.
   */
  usingFallback: boolean;
  /**
   * Why the source playing is not the one that was asked for — a free Spotify
   * account, no sign-in, no Spotify match for this track, or a player that
   * failed mid-song. Null when the preference was honoured. This is shown, not
   * thrown: the room stays audible either way.
   */
  sourceNotice: string | null;
  /** How far this listener is from the room, in seconds. */
  drift: number;
  resync: () => void;
}

/**
 * Wait for the browser to paint what React just committed — but never forever.
 *
 * requestAnimationFrame does NOT fire in a backgrounded or throttled tab. The
 * player mounts after this await, so without the timeout a listener whose tab
 * was not focused when a song started would sit on "LOADING" indefinitely and
 * never hear anything. The timeout makes the wait best-effort: we prefer a
 * painted frame, we accept a few milliseconds instead.
 */
function nextPaint(timeoutMs = 300): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    requestAnimationFrame(() => requestAnimationFrame(finish));
    setTimeout(finish, timeoutMs);
  });
}

interface SpotifyAccess extends SpotifyAvailability {
  getToken: () => Promise<string | null>;
}

export function useSyncedPlayer(
  snapshot: RoomSnapshot | null,
  getRoomPosition: () => number,
  spotify: SpotifyAccess,
  sourcePreference: SourcePreference,
): SyncedPlayer {
  const [status, setStatus] = useState<SyncStatus>('idle');
  const [tunedIn, setTunedIn] = useState(false);
  const [volume, setVolumeState] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [activeKind, setActiveKind] = useState<PlaybackKind | null>(null);
  const [drift, setDrift] = useState(0);
  /** How far down the local fallback chain this listener has had to go. */
  const [fallbackIndex, setFallbackIndex] = useState(0);
  /**
   * Why the source actually playing is not the one that was asked for. Kept
   * apart from `error` because it is information, not a fault: the room is
   * still audible and still in time.
   */
  const [runtimeNotice, setRuntimeNotice] = useState<string | null>(null);

  const ytHostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<Engine | null>(null);
  const engineKindRef = useRef<PlaybackKind | null>(null);
  const loadedKeyRef = useRef<string | null>(null);
  const loadingRef = useRef(false);
  const volumeRef = useRef(0.8);
  const mutedRef = useRef(false);
  const tunedInRef = useRef(false);
  const localPositionRef = useRef(0);
  /** Whether another source exists below the one currently being attempted. */
  /** The YouTube id currently being attempted, for failure reporting. */
  const currentVideoIdRef = useRef<string | null>(null);
  /**
   * A silent YouTube player mounted purely for the picture.
   *
   * A YouTube embed carries one stream, so a muted video and audible music can
   * only both be true when something ELSE is carrying the audio. When that
   * happens — the listener prefers Spotify, or fell back to a preview — this
   * puts the video and its subtitles back on screen with no sound of their own.
   */
  const companionRef = useRef<YouTubeAdapter | null>(null);
  const companionKeyRef = useRef<string | null>(null);

  const spotifyRef = useLatest(spotify);
  const getRoomPositionRef = useLatest(getRoomPosition);

  const nowPlaying = snapshot?.nowPlaying ?? null;
  const nowPlayingRef = useLatest(nowPlaying);
  const roomTrackKey = nowPlaying
    ? `${nowPlaying.track.id}::${nowPlaying.startedAt}`
    : null;

  /**
   * Every source this browser could use for the current track, best first.
   *
   * Embeddability is regional and can only be discovered by trying: YouTube
   * refuses some official videos in some countries, and no API can tell us that
   * in advance. So we keep a chain and walk down it when one fails, rather than
   * dead-ending on an error the listener cannot act on.
   */
  const { chain: optionChain, spotifySkipped } = useMemo(
    () =>
      nowPlaying
        ? buildSourceChain(
            nowPlaying.track.playback,
            nowPlaying.option,
            sourcePreference,
            spotify,
          )
        : { chain: [] as PlaybackOption[], spotifySkipped: null },
    [nowPlaying, sourcePreference, spotify],
  );

  const option: PlaybackOption | null =
    optionChain[Math.min(fallbackIndex, Math.max(0, optionChain.length - 1))] ?? null;

  /*
   * The chain's own identity, not just the track's. It changes when the
   * listener switches preferred source, and when their Spotify session finishes
   * restoring and Premium turns out to be available — both of which shift every
   * index, so a stale fallbackIndex would land on the wrong entry.
   */
  const chainKey = optionChain.map((o) => `${o.kind}:${o.id}`).join('|');

  // Read from the adapters' error callbacks, which fire long after commit.
  const hasFallbackRef = useLatest(fallbackIndex + 1 < optionChain.length);

  /* ── engine construction ───────────────────────────────────────────── */
  const buildEngine = useCallback((kind: PlaybackKind): Engine | null => {
    const onTime = (position: number): void => {
      localPositionRef.current = position;
    };
    const onPlayingChange = (playing: boolean): void => {
      setStatus((current) =>
        current === 'error' ? current : playing ? 'playing' : 'paused',
      );
    };
    const onReady = (): void => undefined;
    // The SERVER advances the queue; a client doing it would race everyone else.
    const onEnded = (): void => undefined;

    if (kind === 'preview') {
      return new PreviewAdapter({
        onTime,
        /*
         * The room now runs for the whole song even when this listener only has
         * a 30-second preview, so their audio stops well before the track does.
         * Say so, rather than leaving them staring at a progress bar that keeps
         * moving over silence.
         */
        onEnded: () => {
          const playing = nowPlayingRef.current;
          if (playing && playing.durationSec > 35) {
            setRuntimeNotice(
              'The preview ended — the room is still playing the rest of this song.',
            );
          }
        },
        onPlayingChange,
        onReady,
        onError: (message) => {
          setStatus('error');
          setError(appError('E_PLAYBACK', { message }));
        },
      });
    }

    if (kind === 'youtube') {
      const host = ytHostRef.current;
      if (!host) return null;
      return new YouTubeAdapter(host, {
        onTime,
        onEnded,
        onPlayingChange,
        onReady,
        onBuffering: () =>
          setStatus((current) => (current === 'playing' ? 'buffering' : current)),
        onError: (message, fatal) => {
          if (fatal) {
            // Tell the room, so nobody else wastes time on this video.
            const blockedId = currentVideoIdRef.current;
            if (blockedId) {
              void fetch('/api/room/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ type: 'report-unplayable', videoId: blockedId }),
              }).catch(() => undefined);
            }
          }
          if (fatal && hasFallbackRef.current) {
            // Not embeddable here. Slide down to the next source; the listener
            // keeps the room's position and hears the same moment.
            setFallbackIndex((current) => current + 1);
            return;
          }
          setStatus('error');
          setError(appError('E_PLAYBACK', { message }));
        },
      });
    }

    return new SpotifyAdapter(spotifyRef.current.getToken, {
      onTime,
      onEnded,
      onPlayingChange,
      onReady,
      onError: (message, reason) => {
        /*
         * Spotify used to be the one engine that dead-ended: any failure left
         * the listener on a permanent error with silence, even though the
         * room's own source sat next in the chain. Slide down to it and explain
         * what happened instead — losing Spotify is a reason to hear the song
         * differently, not a reason to stop hearing it.
         */
        if (hasFallbackRef.current) {
          setRuntimeNotice(message);
          setFallbackIndex((current) => current + 1);
          return;
        }
        setStatus('error');
        setError(
          reason === 'premium'
            ? appError('E_PREMIUM_REQUIRED')
            : reason === 'auth'
              ? appError('E_AUTH_REQUIRED')
              : appError('E_PLAYBACK', { message }),
        );
      },
    });
  }, [hasFallbackRef, nowPlayingRef, spotifyRef]);

  const destroyEngine = useCallback(() => {
    engineRef.current?.destroy();
    engineRef.current = null;
    engineKindRef.current = null;
    loadedKeyRef.current = null;
  }, []);

  const destroyCompanion = useCallback(() => {
    companionRef.current?.destroy();
    companionRef.current = null;
    companionKeyRef.current = null;
  }, []);

  useEffect(
    () => () => {
      destroyEngine();
      destroyCompanion();
    },
    [destroyEngine, destroyCompanion],
  );

  /*
   * A new track — or a changed set of sources — deserves a fresh attempt at the
   * listener's preferred source.
   *
   * Adjusted during render rather than in an effect. An effect would commit one
   * frame in which the NEW track is paired with the OLD fallback index, and the
   * "follow the room's track" effect below runs in that same commit — so it
   * could start loading source #3 of the previous track's chain before the
   * reset ever lands. Setting state during render makes React re-run this
   * component immediately and commit only the corrected result; it is the
   * documented way to derive state from a change in inputs.
   */
  const attemptKey = `${roomTrackKey ?? '-'}::${chainKey}`;
  const [lastAttemptKey, setLastAttemptKey] = useState(attemptKey);
  if (lastAttemptKey !== attemptKey) {
    setLastAttemptKey(attemptKey);
    setFallbackIndex(0);
    setRuntimeNotice(null);
  }

  /* ── follow the room's track ───────────────────────────────────────── */
  useEffect(() => {
    if (!tunedIn) return;

    // Room went silent.
    if (!option || !nowPlaying) {
      if (loadedKeyRef.current !== null) {
        destroyEngine();
        setActiveKind(null);
        setStatus('idle');
      }
      return;
    }

    const key = `${nowPlaying.track.id}::${option.kind}::${option.id}::${nowPlaying.startedAt}`;
    if (loadedKeyRef.current === key || loadingRef.current) return;

    loadingRef.current = true;
    loadedKeyRef.current = key;
    setStatus('loading');
    setError(null);

    void (async () => {
      try {
        /*
         * Publish the source BEFORE building the engine. The YouTube stage is
         * only un-hidden once `activeKind === 'youtube'`, and an IFrame player
         * mounted into a display:none element is created at 0x0 and never
         * recovers — it just sits on "loading" forever.
         */
        setActiveKind(option.kind);

        if (engineKindRef.current !== option.kind) {
          destroyEngine();
          // Let that render commit and paint before we mount into the stage.
          if (option.kind === 'youtube') await nextPaint();
          let engine = buildEngine(option.kind);
          if (!engine) {
            await nextPaint();
            engine = buildEngine(option.kind);
          }
          if (!engine) {
            setStatus('error');
            setError(
              appError('E_PLAYBACK', {
                message: 'The player surface was not ready. Press TUNE IN again.',
              }),
            );
            loadedKeyRef.current = null;
            return;
          }
          engineRef.current = engine;
          engineKindRef.current = option.kind;
        }

        const engine = engineRef.current;
        if (!engine) return;

        currentVideoIdRef.current = option.kind === 'youtube' ? option.id : null;

        engine.setVolume(volumeRef.current);
        engine.setMuted(mutedRef.current);

        // Join wherever the room already is.
        const startAt = Math.max(0, getRoomPositionRef.current());
        const shouldPlay = nowPlaying.pausedAt === null;
        await engine.load(option, shouldPlay, startAt);
        setStatus(shouldPlay ? 'playing' : 'paused');
      } finally {
        loadingRef.current = false;
      }
    })();
  }, [buildEngine, destroyEngine, getRoomPositionRef, nowPlaying, option, tunedIn]);

  /* ── follow the room's play/pause ──────────────────────────────────── */
  useEffect(() => {
    if (!tunedIn || !nowPlaying || loadingRef.current) return;
    const engine = engineRef.current;
    if (!engine) return;

    if (nowPlaying.pausedAt !== null) engine.pause();
    else void engine.play();
  }, [nowPlaying, nowPlaying?.pausedAt, tunedIn]);

  /* ── silent video companion ────────────────────────────────────────── */

  /*
   * Put the picture back when the music is coming from somewhere else.
   *
   * A YouTube embed has exactly one stream, so "muted video, audible music" is
   * a contradiction while YouTube IS the music. It stops being a contradiction
   * the moment another engine has the audio — a Premium Spotify stream, or a
   * preview — and then the video and its subtitles can play silently alongside.
   *
   * Only ever one YouTube player exists in the stage at a time: this mounts
   * only when the audio engine is not itself YouTube.
   */
  const companionVideoId = useMemo(() => {
    if (!nowPlaying) return null;
    if (option?.kind === 'youtube') return null;
    const video = nowPlaying.track.playback.find((p) => p.kind === 'youtube');
    return video?.id ?? null;
  }, [nowPlaying, option]);

  useEffect(() => {
    if (!tunedIn || !companionVideoId || !nowPlaying) {
      destroyCompanion();
      return undefined;
    }

    const key = `${companionVideoId}::${nowPlaying.startedAt}`;
    if (companionKeyRef.current === key) return undefined;

    let cancelled = false;
    void (async () => {
      destroyCompanion();
      await nextPaint();
      const host = ytHostRef.current;
      if (cancelled || !host) return;

      const companion = new YouTubeAdapter(
        host,
        {
          onTime: () => undefined,
          onEnded: () => undefined,
          onPlayingChange: () => undefined,
          onReady: () => undefined,
          onBuffering: () => undefined,
          /*
           * Swallow its failures. This player is decoration; if the video will
           * not embed here the listener still has their music, and an error
           * panel about a picture they did not ask for would be noise.
           */
          onError: () => undefined,
        },
        { silent: true },
      );

      companionRef.current = companion;
      companionKeyRef.current = key;

      const video = nowPlaying.track.playback.find(
        (p) => p.kind === 'youtube' && p.id === companionVideoId,
      );
      if (!video) return;

      await companion
        .load(video, nowPlaying.pausedAt === null, Math.max(0, getRoomPositionRef.current()))
        .catch(() => undefined);
    })();

    return () => {
      cancelled = true;
    };
  }, [companionVideoId, destroyCompanion, getRoomPositionRef, nowPlaying, tunedIn]);

  /* The picture follows the room's play/pause exactly as the audio does. */
  useEffect(() => {
    const companion = companionRef.current;
    if (!companion || !nowPlaying) return;
    if (nowPlaying.pausedAt !== null) companion.pause();
    else void companion.play();
  }, [nowPlaying, nowPlaying?.pausedAt]);

  /* ── drift correction ──────────────────────────────────────────────── */
  useEffect(() => {
    if (!tunedIn) return undefined;

    const timer = setInterval(() => {
      const engine = engineRef.current;
      const playing = snapshot?.nowPlaying;
      if (!engine || !playing || loadingRef.current) return;
      if (playing.pausedAt !== null) return;

      const roomPosition = getRoomPositionRef.current();
      const local = engine.getPosition() ?? localPositionRef.current;
      if (!Number.isFinite(local)) return;

      const delta = roomPosition - local;
      setDrift(delta);

      // Re-seek only when we are audibly out of step; small deltas are normal
      // and correcting them constantly would stutter.
      if (Math.abs(delta) > SYNC_TOLERANCE_SEC) {
        engine.seek(roomPosition);
      }

      // The silent picture drifts on its own clock; hold it to the room as well.
      const companion = companionRef.current;
      if (companion) {
        const videoAt = companion.getPosition();
        if (videoAt !== null && Math.abs(roomPosition - videoAt) > SYNC_TOLERANCE_SEC) {
          companion.seek(roomPosition);
        }
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [getRoomPositionRef, snapshot?.nowPlaying, tunedIn]);

  /* ── local controls ────────────────────────────────────────────────── */
  const tuneIn = useCallback(() => {
    tunedInRef.current = true;
    setTunedIn(true);
    setStatus('tuning');
    // A silent play() inside the gesture unlocks audio for later programmatic
    // starts in Safari and iOS.
    void engineRef.current?.play();
  }, []);

  const setVolume = useCallback((value: number) => {
    const clamped = Math.max(0, Math.min(1, value));
    volumeRef.current = clamped;
    engineRef.current?.setVolume(clamped);
    setVolumeState(clamped);
    if (clamped > 0 && mutedRef.current) {
      mutedRef.current = false;
      engineRef.current?.setMuted(false);
      setMuted(false);
    }
  }, []);

  const nudgeVolume = useCallback(
    (delta: number) => setVolume(volumeRef.current + delta),
    [setVolume],
  );

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    engineRef.current?.setMuted(next);
    setMuted(next);
  }, []);

  const dismissError = useCallback(() => {
    setError(null);
    setStatus((current) => (current === 'error' ? 'paused' : current));
  }, []);

  const resync = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.seek(getRoomPositionRef.current());
    setDrift(0);
  }, [getRoomPositionRef]);

  const getSpectrum = useCallback(
    (): Uint8Array | null => engineRef.current?.getSpectrum() ?? null,
    [],
  );

  return {
    status,
    tunedIn,
    tuneIn,
    volume,
    muted,
    setVolume,
    nudgeVolume,
    toggleMute,
    error,
    dismissError,
    ytHostRef,
    getSpectrum,
    activeKind,
    usingFallback: fallbackIndex > 0,
    sourceNotice:
      runtimeNotice ?? (spotifySkipped ? spotifySkipMessage(spotifySkipped) : null),
    drift,
    resync,
  };
}
