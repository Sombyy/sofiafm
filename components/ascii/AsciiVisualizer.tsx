'use client';

/**
 * The ASCII spectrum analyser.
 *
 * TWO MODES, and the UI says which one is running:
 *
 *   LIVE       Real frequency magnitudes from a Web Audio AnalyserNode. Only
 *              possible on the preview engine, and only when the provider CDN
 *              sends CORS headers. This is genuine audio data.
 *
 *   SYNTHETIC  YouTube and Spotify both play inside cross-origin contexts that
 *              expose no audio samples. Rather than fake a spectrum and call it
 *              real, we render a clearly-labelled animated pattern driven by
 *              playhead position.
 *
 * Drawn straight into a <pre> as block glyphs — no canvas, no library.
 */

import { useEffect, useRef, useState } from 'react';
import { useLatest } from '@/hooks/useLatest';
import { blockFor } from '@/lib/ascii';
import type { PlaybackStatus } from '@/types';

const MIN_COLUMNS = 16;
const MAX_COLUMNS = 96;

export interface AsciiVisualizerProps {
  getSpectrum: () => Uint8Array | null;
  status: PlaybackStatus;
  position: number;
  rows?: number;
}

export function AsciiVisualizer({
  getSpectrum,
  status,
  position,
  rows = 2,
}: AsciiVisualizerProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const [columns, setColumns] = useState(48);
  const [mode, setMode] = useState<'live' | 'synthetic' | 'idle'>('idle');

  const levelsRef = useRef<number[]>([]);
  const frameRef = useRef<number | null>(null);
  const positionRef = useLatest(position);
  const statusRef = useLatest(status);

  /* Column count follows the container width, measured in real characters. */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const measure = (): void => {
      const probe = document.createElement('span');
      probe.style.cssText =
        'position:absolute;visibility:hidden;white-space:pre;font:inherit;letter-spacing:inherit';
      probe.textContent = '0'.repeat(50);
      host.appendChild(probe);
      const charWidth = probe.getBoundingClientRect().width / 50;
      host.removeChild(probe);
      if (charWidth <= 0) return;
      const fit = Math.floor(host.clientWidth / charWidth);
      setColumns(Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, fit)));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  /* The animation loop. Writes textContent directly rather than going through
     React state, so a 60fps visualiser never triggers a re-render. */
  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let smoothed: number[] = new Array(columns).fill(0);
    levelsRef.current = smoothed;
    let tick = 0;

    const render = (): void => {
      const node = preRef.current;
      if (!node) return;

      const active = statusRef.current === 'playing';
      const spectrum = active ? getSpectrum() : null;
      let nextMode: 'live' | 'synthetic' | 'idle';

      if (!active) {
        nextMode = 'idle';
        smoothed = smoothed.map((value) => value * 0.86);
      } else if (spectrum && spectrum.length > 0) {
        nextMode = 'live';
        // Log-ish bucketing: give the low end more columns, as ears expect.
        const usable = Math.floor(spectrum.length * 0.72);
        for (let i = 0; i < columns; i += 1) {
          const t = i / Math.max(1, columns - 1);
          const from = Math.floor(usable * t ** 1.6);
          const to = Math.max(from + 1, Math.floor(usable * ((i + 1) / columns) ** 1.6));
          let sum = 0;
          let count = 0;
          for (let b = from; b < to && b < spectrum.length; b += 1) {
            sum += spectrum[b] ?? 0;
            count += 1;
          }
          const level = count > 0 ? sum / count / 255 : 0;
          const boosted = Math.min(1, level * (1 + t * 1.4));
          const previous = smoothed[i] ?? 0;
          smoothed[i] = boosted > previous ? boosted : previous * 0.82 + boosted * 0.18;
        }
      } else {
        nextMode = 'synthetic';
        tick += reduced ? 0 : 1;
        const phase = positionRef.current * 2.1 + tick * 0.055;
        for (let i = 0; i < columns; i += 1) {
          const t = i / Math.max(1, columns - 1);
          // Three detuned sines + an envelope: organic without being random.
          const wave =
            Math.sin(phase + t * 7.1) * 0.42 +
            Math.sin(phase * 1.63 + t * 13.7) * 0.3 +
            Math.sin(phase * 0.47 + t * 3.1) * 0.28;
          const envelope = 0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, t * 1.05));
          const value = Math.max(0, Math.min(1, (wave * 0.5 + 0.5) * envelope));
          const previous = smoothed[i] ?? 0;
          smoothed[i] = previous * 0.55 + value * 0.45;
        }
      }

      setMode((current) => (current === nextMode ? current : nextMode));

      let out = '';
      for (let row = rows - 1; row >= 0; row -= 1) {
        const floor = row / rows;
        for (let i = 0; i < columns; i += 1) {
          const level = smoothed[i] ?? 0;
          out += blockFor(Math.max(0, Math.min(1, (level - floor) * rows)));
        }
        if (row > 0) out += '\n';
      }
      node.textContent = out;

      frameRef.current = window.requestAnimationFrame(render);
    };

    frameRef.current = window.requestAnimationFrame(render);
    return () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [columns, getSpectrum, positionRef, rows, statusRef]);

  return (
    <div ref={hostRef} className="w-full overflow-hidden">
      <pre
        ref={preRef}
        className={`viz m-0 ${mode === 'idle' ? 'viz--idle' : 'glow-soft'}`}
        style={{ fontSize: 'clamp(9px, 1.5vw, 14px)' }}
        aria-hidden="true"
      />
      <div className="mt-1 flex items-center gap-2 text-[10px]">
        <span className="label">ANALYSER</span>
        <span
          className={mode === 'live' ? 't-primary' : mode === 'synthetic' ? 't-dim' : 't-dimmer'}
        >
          {mode === 'live'
            ? 'LIVE FFT'
            : mode === 'synthetic'
              ? 'SYNTHETIC (embedded player exposes no audio data)'
              : 'STANDBY'}
        </span>
      </div>
    </div>
  );
}
