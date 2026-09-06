/**
 * Spotify engine — the official Web Playback SDK.
 *
 * THE HARD PLATFORM LIMITS, stated plainly:
 *   - The SDK requires a USER access token carrying the `streaming` scope.
 *   - `streaming` only functions for SPOTIFY PREMIUM accounts. A free account
 *     connects successfully and then fails with an `account_error`. There is no
 *     legitimate way around this, so we detect it and say so.
 *   - Playback is started by asking Spotify's own `/me/player/play` endpoint to
 *     target the SDK's device id. We never touch an audio stream ourselves.
 *
 * If any of that is unavailable, the app falls back to YouTube or to the
 * official Spotify embed — it never claims to be playing when it is not.
 */

import type { PlaybackAdapter, PlaybackOption } from '@/types';

/* ── minimal typings for the SDK surface we use ────────────────────────── */

interface SpotifyPlayerState {
  paused: boolean;
  position: number;
  duration: number;
  track_window?: { current_track?: { id?: string; uri?: string } };
}

interface SpotifyPlayerInstance {
  connect(): Promise<boolean>;
  disconnect(): void;
  addListener(event: string, cb: (payload: never) => void): boolean;
  removeListener(event: string): boolean;
  getCurrentState(): Promise<SpotifyPlayerState | null>;
  setVolume(volume: number): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(positionMs: number): Promise<void>;
}

interface SpotifyNamespace {
  Player: new (config: {
    name: string;
    getOAuthToken: (cb: (token: string) => void) => void;
    volume?: number;
  }) => SpotifyPlayerInstance;
}

declare global {
  interface Window {
    Spotify?: SpotifyNamespace;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

const SDK_SRC = 'https://sdk.scdn.co/spotify-player.js';
let sdkPromise: Promise<SpotifyNamespace> | null = null;

function loadSpotifySdk(): Promise<SpotifyNamespace> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.Spotify?.Player) return Promise.resolve(window.Spotify);
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise<SpotifyNamespace>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('spotify sdk timeout')), 12_000);

    const previous = window.onSpotifyWebPlaybackSDKReady;
    window.onSpotifyWebPlaybackSDKReady = (): void => {
      previous?.();
      clearTimeout(timeout);
      if (window.Spotify) resolve(window.Spotify);
      else reject(new Error('spotify sdk missing'));
    };

    if (!document.querySelector(`script[src="${SDK_SRC}"]`)) {
      const script = document.createElement('script');
      script.src = SDK_SRC;
      script.async = true;
      script.onerror = (): void => {
        clearTimeout(timeout);
        reject(new Error('spotify sdk blocked'));
      };
      document.head.appendChild(script);
    }
  });

  return sdkPromise;
}

export interface SpotifyCallbacks {
  onTime: (position: number, duration: number) => void;
  onEnded: () => void;
  /** `premium` distinguishes "you need Premium" from a generic failure. */
  onError: (message: string, kind: 'premium' | 'auth' | 'playback') => void;
  onPlayingChange: (playing: boolean) => void;
  onReady: (duration: number) => void;
}

export class SpotifyAdapter implements PlaybackAdapter {
  readonly kind = 'spotify' as const;

  #player: SpotifyPlayerInstance | null = null;
  #deviceId: string | null = null;
  #getToken: () => Promise<string | null>;
  #callbacks: SpotifyCallbacks;
  #ticker: number | null = null;
  #volume = 0.8;
  #muted = false;
  #destroyed = false;
  #endedFired = false;
  /**
   * The first accurate failure the SDK reported, if any.
   *
   * The SDK announces the real problem within a second or two and then keeps
   * retrying silently for another ten. Without this, `connect()` eventually
   * resolved false and the catch-all below replaced a correct diagnosis with a
   * generic "Premium and a current sign-in are required" — measured at 1.4s for
   * the true cause versus 11.1s for the message the listener actually saw.
   */
  #fatal: { message: string; kind: 'premium' | 'auth' | 'playback' } | null = null;

  constructor(getToken: () => Promise<string | null>, callbacks: SpotifyCallbacks) {
    this.#getToken = getToken;
    this.#callbacks = callbacks;
  }

  async #ensurePlayer(): Promise<SpotifyPlayerInstance> {
    if (this.#player && this.#deviceId) return this.#player;

    const Spotify = await loadSpotifySdk();
    this.#fatal = null;

    const player = new Spotify.Player({
      name: 'SofiaFM Terminal',
      volume: this.#muted ? 0 : this.#volume,
      getOAuthToken: (cb) => {
        void this.#getToken().then((token) => {
          if (token) cb(token);
        });
      },
    });

    /*
     * Abandon the wait the moment the SDK tells us something terminal, rather
     * than sitting through its retry loop and then reporting the wrong reason.
     */
    let abandon: ((error: Error) => void) | null = null;
    const fail = (message: string, kind: 'premium' | 'auth' | 'playback'): void => {
      if (this.#fatal) return; // first diagnosis is the accurate one
      this.#fatal = { message, kind };
      this.#callbacks.onError(message, kind);
      abandon?.(new Error(kind));
    };

    player.addListener('initialization_error', (() => {
      fail(
        'This browser will not play Spotify audio. The Spotify player needs protected-content (DRM) playback, which is off or unavailable here.',
        'playback',
      );
    }) as never);

    player.addListener('authentication_error', (() => {
      fail('Your Spotify session expired. Reconnect to keep using Spotify.', 'auth');
    }) as never);

    // This is the Premium gate. It is the expected outcome for free accounts.
    player.addListener('account_error', (() => {
      fail('Spotify only allows in-browser playback for Premium accounts.', 'premium');
    }) as never);

    player.addListener('playback_error', (() => {
      this.#callbacks.onError('Spotify could not play this track.', 'playback');
    }) as never);

    player.addListener('player_state_changed', ((state: SpotifyPlayerState | null) => {
      if (!state) return;
      this.#callbacks.onPlayingChange(!state.paused);
      this.#callbacks.onTime(state.position / 1000, state.duration / 1000);
      if (state.duration > 0) this.#callbacks.onReady(state.duration / 1000);

      // The SDK signals end-of-track as paused at position 0 with the track
      // still loaded; guard so it only fires once.
      if (state.paused && state.position === 0 && state.duration > 0) {
        if (!this.#endedFired) {
          this.#endedFired = true;
          this.#callbacks.onEnded();
        }
      } else {
        this.#endedFired = false;
      }
    }) as never);

    const ready = new Promise<string>((resolve, reject) => {
      if (this.#fatal) {
        reject(new Error(this.#fatal.kind));
        return;
      }
      const timeout = setTimeout(() => reject(new Error('spotify device timeout')), 15_000);
      abandon = (error: Error): void => {
        clearTimeout(timeout);
        reject(error);
      };
      player.addListener('ready', ((payload: { device_id: string }) => {
        clearTimeout(timeout);
        resolve(payload.device_id);
      }) as never);
      player.addListener('not_ready', (() => {
        this.#deviceId = null;
      }) as never);
    });

    /*
     * connect() can grind for eleven seconds before resolving false, so it is
     * not awaited on its own — `ready` settles first on a device id, on a
     * terminal listener event, or on the timeout.
     */
    void player
      .connect()
      .then((ok) => {
        if (!ok) abandon?.(new Error('spotify connect refused'));
      })
      .catch(() => abandon?.(new Error('spotify connect refused')));

    try {
      this.#deviceId = await ready;
    } catch (cause) {
      // Otherwise the abandoned player keeps its retry loop alive, asking for a
      // fresh OAuth token every few seconds for the rest of the session.
      try {
        player.disconnect();
      } catch {
        /* already gone */
      }
      throw cause;
    }

    this.#player = player;
    this.#startTicker();
    return player;
  }

  #startTicker(): void {
    if (this.#ticker !== null) return;
    this.#ticker = window.setInterval(() => {
      void this.#player?.getCurrentState().then((state) => {
        if (!state || state.paused) return;
        this.#callbacks.onTime(state.position / 1000, state.duration / 1000);
      });
    }, 500);
  }

  #stopTicker(): void {
    if (this.#ticker === null) return;
    window.clearInterval(this.#ticker);
    this.#ticker = null;
  }

  async load(
    option: PlaybackOption,
    autoplay: boolean,
    startAtSec = 0,
  ): Promise<void> {
    if (this.#destroyed) return;

    let deviceId: string;
    try {
      await this.#ensurePlayer();
      if (!this.#deviceId) throw new Error('no device');
      deviceId = this.#deviceId;
    } catch {
      // A listener already reported the real reason; saying anything more here
      // would only overwrite an accurate message with a vaguer one.
      if (!this.#fatal) {
        this.#callbacks.onError(
          'The Spotify player did not come online. Premium and a current sign-in are required.',
          'auth',
        );
      }
      return;
    }

    const token = await this.#getToken();
    if (!token) {
      this.#callbacks.onError('Connect your Spotify account first.', 'auth');
      return;
    }

    const uri = option.id.startsWith('spotify:') ? option.id : `spotify:track:${option.id}`;

    const response = await fetch(
      `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          uris: [uri],
          position_ms: Math.max(0, Math.round(startAtSec * 1000)),
        }),
      },
    ).catch(() => null);

    if (!response) {
      this.#callbacks.onError('Could not reach Spotify.', 'playback');
      return;
    }
    if (response.status === 403) {
      this.#callbacks.onError(
        'Spotify only allows in-browser playback for Premium accounts.',
        'premium',
      );
      return;
    }
    if (response.status === 401) {
      this.#callbacks.onError('Your Spotify session expired.', 'auth');
      return;
    }
    if (response.status === 404) {
      // NO_ACTIVE_DEVICE: the browser player dropped off between connecting and
      // playing. Rebuilding it on the next attempt is the only cure.
      this.#deviceId = null;
      this.#callbacks.onError(
        'The Spotify browser player disconnected before the track could start.',
        'playback',
      );
      return;
    }
    if (!response.ok && response.status !== 204) {
      this.#callbacks.onError('Spotify refused to start this track.', 'playback');
      return;
    }

    if (!autoplay) await this.#player?.pause().catch(() => undefined);
  }

  async play(): Promise<void> {
    await this.#player?.resume().catch(() => {
      this.#callbacks.onError('Spotify could not resume.', 'playback');
    });
  }

  pause(): void {
    void this.#player?.pause().catch(() => undefined);
  }

  seek(seconds: number): void {
    void this.#player?.seek(Math.max(0, seconds) * 1000).catch(() => undefined);
  }

  setVolume(volume: number): void {
    this.#volume = Math.max(0, Math.min(1, volume));
    void this.#player?.setVolume(this.#muted ? 0 : this.#volume).catch(() => undefined);
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    void this.#player?.setVolume(muted ? 0 : this.#volume).catch(() => undefined);
  }

  getPosition(): number | null {
    return null; // delivered through onTime instead
  }

  getDuration(): number | null {
    return null;
  }

  /** The SDK owns its own audio graph; raw samples are not exposed. */
  getSpectrum(): Uint8Array | null {
    return null;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#stopTicker();
    try {
      this.#player?.disconnect();
    } catch {
      /* ignore */
    }
    this.#player = null;
    this.#deviceId = null;
  }
}
