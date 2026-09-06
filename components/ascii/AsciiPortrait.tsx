'use client';

/**
 * The portrait: still while the room is quiet, animating in time with the music
 * once something is playing.
 *
 * The loop is 1 -> 2 -> 3 -> 2 -> 1 -> 2 ..., a ping-pong rather than a
 * wrap-around. Cycling 1,2,3,1,2,3 snaps hard on the 3->1 edge because frame 3
 * is the furthest pose from frame 1; bouncing back through the middle keeps
 * every transition adjacent, which is what makes three stills read as motion.
 *
 * Frames advance ON THE BEAT, not on a timer. `useAudioReactive` writes `--beat`
 * to the document element every frame, so this watches that value for a rising
 * edge — the face moves when the music does, and holds still when it stops.
 */

import { useEffect, useRef, useState } from 'react';
import { PORTRAIT_WIDTH } from '@/lib/ascii/portraitFrames';
import { PORTRAIT_FRAMES } from '@/lib/ascii/portraitFrames';
import { createPortraitClock, tickPortraitClock } from '@/lib/ascii/portraitClock';

/** Indices into PORTRAIT_FRAMES. The bounce is the point. */
const SEQUENCE = [0, 1, 2, 1] as const;

export interface AsciiPortraitProps {
  /** Animate with the music. When false the portrait holds frame one. */
  playing?: boolean;
  /**
   * Show this exact frame instead of the idle loop.
   *
   * Used by the detail animation, which drives its own four-frame sequence.
   * When set, the beat loop below stops entirely rather than fighting it for
   * control of what is on screen.
   */
  overrideFrame?: string | null;
  className?: string;
}

export function AsciiPortrait({
  playing = false,
  overrideFrame = null,
  className = '',
}: AsciiPortraitProps): React.JSX.Element {
  const [step, setStep] = useState(0);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = (): void => setReduced(query.matches);
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, []);

  /*
   * Size the art to fill its column exactly, from a MEASURED advance.
   *
   * A monospace cell is usually 0.6em, but "usually" is not "always" — here it
   * is nearer 0.55 — and the error multiplies by a hundred columns, leaving the
   * drawing inset from the box beneath it and the column looking misaligned.
   */
  const fitRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const fit = fitRef.current;
    const pre = preRef.current;
    if (!fit || !pre) return undefined;

    const measure = (): void => {
      const width = fit.getBoundingClientRect().width;
      if (width < 1) return;

      const probe = document.createElement('span');
      probe.textContent = 'M'.repeat(100);
      probe.style.cssText =
        'position:absolute;visibility:hidden;white-space:pre;font-size:100px;line-height:1';
      pre.appendChild(probe);
      const advance = probe.getBoundingClientRect().width / 100 / 100;
      probe.remove();
      if (!(advance > 0.2 && advance < 1.5)) return;

      pre.style.fontSize = `${width / (PORTRAIT_WIDTH * advance)}px`;
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(fit);
    // The webfont changes the advance when it lands.
    void document.fonts?.ready.then(measure).catch(() => undefined);
    return () => observer.disconnect();
  }, []);

  /*
   * The portrait only cycles while a song is actually driving it. An override
   * frame (the DETAIL sequence) takes the wheel completely.
   */
  const animating = playing && !reduced && overrideFrame === null;

  /*
   * Rewind whenever the animation starts or stops, so the next song opens on
   * frame one rather than wherever the last one happened to stop. Done during
   * render rather than in the effect below: the reset then lands in the same
   * commit as the change that caused it, instead of a frame later.
   */
  const [wasAnimating, setWasAnimating] = useState(animating);
  if (wasAnimating !== animating) {
    setWasAnimating(animating);
    setStep(0);
  }

  const raf = useRef(0);
  useEffect(() => {
    if (!animating) return undefined;

    const root = document.documentElement;
    const clock = createPortraitClock(performance.now());

    const tick = (): void => {
      /*
       * Read the inline custom property rather than the computed style. This
       * runs every frame, and getComputedStyle would force a style recalc sixty
       * times a second just to learn a number we wrote ourselves.
       */
      const beat = Number.parseFloat(root.style.getPropertyValue('--beat')) || 0;
      if (tickPortraitClock(clock, beat, performance.now())) {
        setStep((current) => (current + 1) % SEQUENCE.length);
      }
      raf.current = requestAnimationFrame(tick);
    };

    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [animating]);

  const frame =
    overrideFrame ??
    PORTRAIT_FRAMES[SEQUENCE[playing && !reduced ? step : 0] ?? 0] ??
    '';

  return (
    <div className={`ascii-portrait-fit ${className}`} ref={fitRef}>
      <pre
        ref={preRef}
        className={`ascii-portrait${
          playing && overrideFrame === null ? ' ascii-portrait--live' : ''
        }`}
        aria-hidden="true"
      >
        {frame}
      </pre>
    </div>
  );
}
