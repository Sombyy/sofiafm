/**
 * YouTube engine — the official IFrame Player API.
 *
 * COMPLIANCE NOTES (these are requirements, not preferences):
 *  - We load https://www.youtube.com/iframe_api and drive the real player.
 *  - The player element is rendered VISIBLE and at least 200x200 CSS pixels, as
 *    YouTube's Terms require. Nothing overlays or shrinks it. See `.yt-stage`.
 *  - We never extract, proxy, download or cache the media stream, never remove
 *    ads, and never use a non-official endpoint.
 *
 * Consequences we live with: no access to raw audio samples (the iframe is
 * cross-origin), so `getSpectrum()` returns null and the visualiser falls back
 * to its animated mode. Autoplay may also be refused by the browser until the
 * user interacts, which we surface as a "press play" state rather than
 * pretending playback started.
 */

import type { PlaybackAdapter, PlaybackOption } from '@/types';

/* ── minimal typings for the bits of the IFrame API we actually use ────── */

interface YtLoadRequest {
  videoId: string;
  startSeconds?: number;
}

interface YtPlayer {
  loadVideoById(request: string | YtLoadRequest): void;
  cueVideoById(request: string | YtLoadRequest): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

interface YtPlayerEvent {
  target: YtPlayer;
  data?: number;
}

interface YtNamespace {
  Player: new (
    element: HTMLElement | string,
    config: {
      videoId?: string;
      host?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: YtPlayerEvent) => void;
        onStateChange?: (event: YtPlayerEvent) => void;
        onError?: (event: YtPlayerEvent) => void;
      };
    },
  ) => YtPlayer;
  PlayerState: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YtNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const API_SRC = 'https://www.youtube.com/iframe_api';
let apiPromise: Promise<YtNamespace> | null = null;

/** Load the IFrame API exactly once per page. */
function loadYouTubeApi(): Promise<YtNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('no window'));
  }
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise<YtNamespace>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('youtube api timeout'));
    }, 12_000);

    // The API only ever calls this global; chain any existing handler.
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = (): void => {
      previous?.();
      clearTimeout(timeout);
      if (window.YT) resolve(window.YT);
      else reject(new Error('youtube api missing'));
    };

    if (!document.querySelector(`script[src="${API_SRC}"]`)) {
      const script = document.createElement('script');
      script.src = API_SRC;
      script.async = true;
      script.onerror = (): void => {
        clearTimeout(timeout);
        reject(new Error('youtube api blocked'));
      };
      document.head.appendChild(script);
    }
  });

  return apiPromise;
}

/** YouTube error codes that mean "this video will never play here". */
const FATAL_ERRORS: Record<number, string> = {
  2: 'That video id was rejected.',
  5: 'The HTML5 player could not load this video.',
  100: 'That video has been removed or made private.',
  101: 'The owner does not allow this video to be embedded.',
  150: 'The owner does not allow this video to be embedded.',
};

export interface YouTubeCallbacks {
  onTime: (position: number, duration: number) => void;
  onEnded: () => void;
  onError: (message: string, fatal: boolean) => void;
  onPlayingChange: (playing: boolean) => void;
  onReady: (duration: number) => void;
  onBuffering: () => void;
}

export class YouTubeAdapter implements PlaybackAdapter {
  readonly kind = 'youtube' as const;

  #player: YtPlayer | null = null;
  #host: HTMLElement;
  #callbacks: YouTubeCallbacks;
  #ticker: number | null = null;
  #pendingVideoId: string | null = null;
  #pendingStartAt = 0;
  #autoplayPending = false;
  #volume = 80;
  #muted = false;
  #destroyed = false;
  /**
   * True when this player is a picture, not the music.
   *
   * A YouTube embed carries ONE stream: muting it mutes the song. So the mute
   * cannot be a global setting — it has to follow the player's role. When some
   * other engine is carrying the audio this instance is mounted purely for the
   * video and its subtitles, and is silenced. When it IS the audio, it plays.
   */
  #silent = false;

  constructor(host: HTMLElement, callbacks: YouTubeCallbacks, options?: { silent?: boolean }) {
    this.#host = host;
    this.#callbacks = callbacks;
    this.#silent = options?.silent === true;
  }

  /** True when this player is showing picture only and making no sound. */
  get silent(): boolean {
    return this.#silent;
  }

  #startTicker(): void {
    if (this.#ticker !== null) return;
    this.#ticker = window.setInterval(() => {
      const player = this.#player;
      if (!player) return;
      try {
        const position = player.getCurrentTime();
        const duration = player.getDuration();
        if (Number.isFinite(position) && Number.isFinite(duration) && duration > 0) {
          this.#callbacks.onTime(position, duration);
        }
      } catch {
        /* the player can briefly be mid-teardown */
      }
    }, 250);
  }

  #stopTicker(): void {
    if (this.#ticker === null) return;
    window.clearInterval(this.#ticker);
    this.#ticker = null;
  }

  /**
   * Build the player, WITH its first video.
   *
   * Constructing a YT.Player without a `videoId` yields an embed URL of
   * ".../embed/?" — no video — and that player never becomes usable: onReady
   * does not arrive, so every load awaited it forever and the UI sat on
   * "LOADING". The id is always known by the time we get here, so pass it.
   */
  async #ensurePlayer(videoId: string, startSeconds: number): Promise<YtPlayer> {
    if (this.#player) return this.#player;

    const YT = await loadYouTubeApi();

    // The API replaces this node, so give it a dedicated child to consume.
    const mount = document.createElement('div');
    this.#host.appendChild(mount);

    return new Promise<YtPlayer>((resolve, reject) => {
      // onReady can still be lost if the embed is blocked; never hang on it.
      const readyTimeout = setTimeout(() => {
        reject(new Error('youtube player never became ready'));
      }, 12_000);

      const player = new YT.Player(mount, {
        // The privacy-enhanced host sets no cookies until playback begins.
        host: 'https://www.youtube-nocookie.com',
        videoId,
        playerVars: {
          autoplay: 0,
          /*
           * No controls of its own. Playback here belongs to the ROOM — pausing
           * or seeking inside the iframe would move this listener alone and
           * desync them from everyone else, with nothing in the interface
           * explaining why. The stage is also covered by a click shield (see
           * `.yt-stage__shield`), because hiding the controls does not stop a
           * double-tap seeking or a click pausing.
           */
          controls: 0,
          disablekb: 1,
          fs: 0,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          iv_load_policy: 3,
          // Show captions when the video has them.
          cc_load_policy: 1,
          start: Math.max(0, Math.floor(startSeconds)),
          origin: window.location.origin,
        },
        events: {
          onReady: (event) => {
            clearTimeout(readyTimeout);
            if (this.#destroyed) {
              event.target.destroy();
              reject(new Error('destroyed'));
              return;
            }
            this.#player = event.target;
            if (this.#silent) {
              event.target.mute();
              event.target.setVolume(0);
            } else {
              event.target.setVolume(this.#muted ? 0 : this.#volume);
            }
            this.#startTicker();

            // The constructor already loaded `videoId`; only act if the room
            // moved on to a different track while we were initialising.
            if (this.#pendingVideoId && this.#pendingVideoId !== videoId) {
              const request: YtLoadRequest = {
                videoId: this.#pendingVideoId,
                startSeconds: this.#pendingStartAt,
              };
              if (this.#autoplayPending) event.target.loadVideoById(request);
              else event.target.cueVideoById(request);
            } else if (this.#autoplayPending) {
              event.target.playVideo();
            }
            this.#pendingVideoId = null;
            this.#pendingStartAt = 0;
            resolve(event.target);
          },
          onStateChange: (event) => {
            const state = event.data;
            if (state === YT.PlayerState.PLAYING) {
              this.#callbacks.onPlayingChange(true);
              try {
                this.#callbacks.onReady(event.target.getDuration());
              } catch {
                /* ignore */
              }
            } else if (state === YT.PlayerState.PAUSED) {
              this.#callbacks.onPlayingChange(false);
            } else if (state === YT.PlayerState.ENDED) {
              this.#callbacks.onPlayingChange(false);
              this.#callbacks.onEnded();
            } else if (state === YT.PlayerState.BUFFERING) {
              this.#callbacks.onBuffering();
            }
          },
          onError: (event) => {
            clearTimeout(readyTimeout);
            const code = event.data ?? 0;
            this.#callbacks.onError(
              FATAL_ERRORS[code] ?? 'YouTube refused to play this video.',
              true,
            );
          },
        },
      });
      void player;
    });
  }

  async load(
    option: PlaybackOption,
    autoplay: boolean,
    startAtSec = 0,
  ): Promise<void> {
    if (this.#destroyed) return;
    this.#pendingVideoId = option.id;
    this.#pendingStartAt = Math.max(0, startAtSec);
    this.#autoplayPending = autoplay;

    try {
      const player = await this.#ensurePlayer(option.id, this.#pendingStartAt);
      // A player that already existed did not consume the pending id.
      if (this.#pendingVideoId) {
        const request: YtLoadRequest = {
          videoId: this.#pendingVideoId,
          startSeconds: this.#pendingStartAt,
        };
        this.#pendingVideoId = null;
        this.#pendingStartAt = 0;
        if (autoplay) player.loadVideoById(request);
        else player.cueVideoById(request);
      }
    } catch {
      this.#callbacks.onError(
        'The YouTube player could not be loaded. An extension or network policy may be blocking it.',
        true,
      );
    }
  }

  async play(): Promise<void> {
    // Never construct a player here: without a video id it would be the very
    // broken state this class exists to avoid. load() always comes first.
    if (!this.#player) return;
    try {
      this.#player.playVideo();
    } catch {
      this.#callbacks.onError('The YouTube player is not ready yet.', false);
    }
  }

  pause(): void {
    try {
      this.#player?.pauseVideo();
    } catch {
      /* ignore */
    }
  }

  seek(seconds: number): void {
    try {
      this.#player?.seekTo(Math.max(0, seconds), true);
    } catch {
      /* ignore */
    }
  }

  setVolume(volume: number): void {
    this.#volume = Math.round(Math.max(0, Math.min(1, volume)) * 100);
    // Remembered but not applied when this player is only a picture, so the
    // room's volume control cannot quietly give the video a voice.
    if (this.#silent) return;
    try {
      this.#player?.setVolume(this.#muted ? 0 : this.#volume);
    } catch {
      /* ignore */
    }
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    if (this.#silent) {
      // Un-muting is not on offer for a picture-only player.
      try {
        this.#player?.mute();
      } catch {
        /* ignore */
      }
      return;
    }
    try {
      if (muted) this.#player?.mute();
      else {
        this.#player?.unMute();
        this.#player?.setVolume(this.#volume);
      }
    } catch {
      /* ignore */
    }
  }

  getPosition(): number | null {
    try {
      const value = this.#player?.getCurrentTime();
      return value !== undefined && Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }

  getDuration(): number | null {
    try {
      const value = this.#player?.getDuration();
      return value !== undefined && Number.isFinite(value) && value > 0 ? value : null;
    } catch {
      return null;
    }
  }

  /** Cross-origin iframe: raw audio is not reachable. By design, not a bug. */
  getSpectrum(): Uint8Array | null {
    return null;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#stopTicker();
    try {
      this.#player?.destroy();
    } catch {
      /* ignore */
    }
    this.#player = null;
    this.#host.replaceChildren();
  }
}
