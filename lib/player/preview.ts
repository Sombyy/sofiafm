/**
 * Preview engine — HTML5 <audio> over the official 30-second preview streams
 * published by iTunes and Deezer.
 *
 * We stream the provider's URL directly. Nothing is downloaded, cached,
 * re-hosted or transcoded, and no attempt is made to obtain more than the 30
 * seconds the provider offers.
 *
 * REAL SPECTRUM DATA: this is the only engine that can give us actual audio
 * frequencies, via a Web Audio AnalyserNode. That requires the media element to
 * be CORS-clean, and the preview CDNs are inconsistent about sending the
 * headers. Attaching `crossOrigin` to a host that does not send them makes the
 * load fail outright — worse than having no visualiser. So we try CORS first
 * and, on failure, transparently rebuild the element without it and retry.
 * Playback always wins; the analyser is the thing that degrades.
 */

import type { PlaybackAdapter, PlaybackOption } from '@/types';

export interface PreviewCallbacks {
  onTime: (position: number, duration: number) => void;
  onEnded: () => void;
  onError: (message: string) => void;
  onPlayingChange: (playing: boolean) => void;
  onReady: (duration: number) => void;
}

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export class PreviewAdapter implements PlaybackAdapter {
  readonly kind = 'preview' as const;

  #audio: HTMLAudioElement | null = null;
  #context: AudioContext | null = null;
  #analyser: AnalyserNode | null = null;
  #sourceNode: MediaElementAudioSourceNode | null = null;
  #spectrum: Uint8Array | null = null;
  #callbacks: PreviewCallbacks;
  #volume = 0.8;
  #muted = false;
  /** Set once we know this URL cannot be analysed, so we stop retrying. */
  #corsBlocked = false;
  #currentUrl: string | null = null;
  /** Where to begin, so a listener joining mid-song lands in the right place. */
  #startAt = 0;
  #destroyed = false;

  constructor(callbacks: PreviewCallbacks) {
    this.#callbacks = callbacks;
  }

  #createElement(url: string, withCors: boolean): HTMLAudioElement {
    const audio = new Audio();
    if (withCors) audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    audio.volume = this.#muted ? 0 : this.#volume;
    audio.src = url;
    return audio;
  }

  #attachListeners(audio: HTMLAudioElement, url: string, usedCors: boolean): void {
    const onLoaded = (): void => {
      if (this.#startAt > 0 && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.min(this.#startAt, Math.max(0, audio.duration - 0.25));
        this.#startAt = 0;
      }
      this.#callbacks.onReady(Number.isFinite(audio.duration) ? audio.duration : 30);
    };
    const onTime = (): void => {
      this.#callbacks.onTime(
        audio.currentTime,
        Number.isFinite(audio.duration) ? audio.duration : 30,
      );
    };
    const onEnded = (): void => this.#callbacks.onEnded();
    const onPlay = (): void => this.#callbacks.onPlayingChange(true);
    const onPause = (): void => this.#callbacks.onPlayingChange(false);

    const onError = (): void => {
      // A CORS-tainted load fails here. Rebuild without CORS and try once more.
      if (usedCors && !this.#corsBlocked && this.#currentUrl === url) {
        this.#corsBlocked = true;
        this.#teardownAudio();
        const plain = this.#createElement(url, false);
        this.#audio = plain;
        this.#attachListeners(plain, url, false);
        void plain.play().catch(() => {
          this.#callbacks.onError('This preview could not be played.');
        });
        return;
      }
      this.#callbacks.onError('This preview could not be played.');
    };

    audio.addEventListener('loadedmetadata', onLoaded);
    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('error', onError);
  }

  /** Wire up the analyser. Silently gives up if the element is not CORS-clean. */
  #tryAttachAnalyser(audio: HTMLAudioElement): void {
    if (this.#corsBlocked || this.#analyser) return;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return;

    try {
      this.#context ??= new Ctor();
      this.#sourceNode = this.#context.createMediaElementSource(audio);
      const analyser = this.#context.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.75;
      this.#sourceNode.connect(analyser);
      analyser.connect(this.#context.destination);
      this.#analyser = analyser;
      this.#spectrum = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      // Tainted element or an already-connected source: fall back gracefully.
      this.#analyser = null;
      this.#spectrum = null;
    }
  }

  #teardownAudio(): void {
    const audio = this.#audio;
    if (!audio) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    this.#audio = null;
    try {
      this.#sourceNode?.disconnect();
      this.#analyser?.disconnect();
    } catch {
      /* nodes may already be detached */
    }
    this.#sourceNode = null;
    this.#analyser = null;
    this.#spectrum = null;
  }

  async load(
    option: PlaybackOption,
    autoplay: boolean,
    startAtSec = 0,
  ): Promise<void> {
    if (this.#destroyed) return;
    this.#teardownAudio();
    this.#corsBlocked = false;
    this.#currentUrl = option.url;
    this.#startAt = startAtSec;

    const audio = this.#createElement(option.url, true);
    this.#audio = audio;
    this.#attachListeners(audio, option.url, true);

    if (autoplay) await this.play();
  }

  async play(): Promise<void> {
    const audio = this.#audio;
    if (!audio) return;

    // The AudioContext must be resumed from inside a user gesture.
    this.#tryAttachAnalyser(audio);
    if (this.#context?.state === 'suspended') {
      await this.#context.resume().catch(() => undefined);
    }

    try {
      await audio.play();
    } catch {
      this.#callbacks.onError('Playback needs a tap or key press to start.');
    }
  }

  pause(): void {
    this.#audio?.pause();
  }

  seek(seconds: number): void {
    const audio = this.#audio;
    if (!audio || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.max(0, Math.min(seconds, audio.duration));
  }

  setVolume(volume: number): void {
    this.#volume = Math.max(0, Math.min(1, volume));
    if (this.#audio) this.#audio.volume = this.#muted ? 0 : this.#volume;
  }

  setMuted(muted: boolean): void {
    this.#muted = muted;
    if (this.#audio) this.#audio.volume = muted ? 0 : this.#volume;
  }

  getPosition(): number | null {
    return this.#audio?.currentTime ?? null;
  }

  getDuration(): number | null {
    const duration = this.#audio?.duration;
    return duration !== undefined && Number.isFinite(duration) ? duration : null;
  }

  getSpectrum(): Uint8Array | null {
    const analyser = this.#analyser;
    const buffer = this.#spectrum;
    if (!analyser || !buffer) return null;
    // `as never` bridges the DOM lib's ArrayBufferLike generic on Uint8Array.
    analyser.getByteFrequencyData(buffer as never);
    return buffer;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#teardownAudio();
    void this.#context?.close().catch(() => undefined);
    this.#context = null;
  }
}
