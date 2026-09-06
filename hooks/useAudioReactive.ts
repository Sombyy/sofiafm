'use client';

/**
 * Turns the playing audio into two CSS custom properties on <html>:
 *
 *   --level  0..1  smoothed loudness
 *   --beat   0..1  an impulse that spikes on a transient and decays
 *
 * Writing to CSS variables rather than React state is deliberate: this runs at
 * 60fps, and re-rendering the tree sixty times a second to move a glow would be
 * absurd. One style write per frame drives every reactive rule in globals.css.
 *
 * HONESTY ABOUT THE SOURCE. Real beat detection needs real samples, which only
 * the preview engine can give us — YouTube and Spotify both decode inside
 * cross-origin contexts that expose nothing. When there are no samples we fall
 * back to a gentle time-based sway and report `live: false`, so the UI can say
 * so rather than implying it is hearing something it cannot.
 */

import { useEffect, useState } from 'react';
import { useLatest } from './useLatest';

/** Bass bins drive the beat; the whole spectrum drives the level. */
const BASS_BINS = 10;
const BEAT_THRESHOLD = 1.32;
const BEAT_COOLDOWN_MS = 190;
const BEAT_DECAY = 0.14;
const LEVEL_ATTACK = 0.35;
const LEVEL_RELEASE = 0.09;

export interface AudioReactive {
  /** true when the numbers come from a real analyser. */
  live: boolean;
}

export function useAudioReactive(
  getSpectrum: () => Uint8Array | null,
  playing: boolean,
  getPosition: () => number,
): AudioReactive {
  const [live, setLive] = useState(false);
  const getSpectrumRef = useLatest(getSpectrum);
  const getPositionRef = useLatest(getPosition);
  const playingRef = useLatest(playing);

  useEffect(() => {
    const root = document.documentElement;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduced) {
      root.style.setProperty('--level', '0');
      root.style.setProperty('--beat', '0');
      return undefined;
    }

    let frame = 0;
    let level = 0;
    let beat = 0;
    let bassAverage = 0;
    let lastBeatAt = 0;
    let liveNow = false;

    const render = (): void => {
      const spectrum = playingRef.current ? getSpectrumRef.current() : null;
      const now = performance.now();

      if (spectrum && spectrum.length > 0) {
        if (!liveNow) {
          liveNow = true;
          setLive(true);
        }

        let total = 0;
        for (let i = 0; i < spectrum.length; i += 1) total += spectrum[i] ?? 0;
        const overall = total / spectrum.length / 255;

        let bassTotal = 0;
        const bassCount = Math.min(BASS_BINS, spectrum.length);
        for (let i = 0; i < bassCount; i += 1) bassTotal += spectrum[i] ?? 0;
        const bass = bassTotal / bassCount / 255;

        // Asymmetric smoothing: snap up, ease down. Feels like a VU meter.
        level +=
          (overall - level) * (overall > level ? LEVEL_ATTACK : LEVEL_RELEASE);

        // Onset = bass meaningfully above its own running mean.
        bassAverage = bassAverage * 0.94 + bass * 0.06;
        if (
          bass > bassAverage * BEAT_THRESHOLD &&
          bass > 0.12 &&
          now - lastBeatAt > BEAT_COOLDOWN_MS
        ) {
          beat = 1;
          lastBeatAt = now;
        }
      } else {
        if (liveNow) {
          liveNow = false;
          setLive(false);
        }

        if (playingRef.current) {
          // No samples available. A slow, obviously-decorative sway rather
          // than a fake spectrum.
          const t = getPositionRef.current();
          const sway =
            0.28 + 0.16 * Math.sin(t * 2.4) + 0.1 * Math.sin(t * 5.1 + 1.2);
          level += (Math.max(0, sway) - level) * 0.06;
          if (now - lastBeatAt > 520) {
            beat = 0.55;
            lastBeatAt = now;
          }
        } else {
          level *= 0.94;
        }
      }

      beat = Math.max(0, beat - BEAT_DECAY);

      root.style.setProperty('--level', level.toFixed(3));
      root.style.setProperty('--beat', beat.toFixed(3));

      frame = requestAnimationFrame(render);
    };

    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      root.style.setProperty('--level', '0');
      root.style.setProperty('--beat', '0');
    };
  }, [getPositionRef, getSpectrumRef, playingRef]);

  return { live };
}
