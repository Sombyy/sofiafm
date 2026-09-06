'use client';

/**
 * The ASCII field behind everything.
 *
 * This is drawn, not decorated. Every frame the whole viewport is evaluated as
 * a scalar field and mapped through the same character ramp the portrait uses,
 * so the background is made of the same alphabet as the rest of the interface
 * rather than sitting behind it as unrelated texture. The field maths lives in
 * lib/ascii/field.ts, where it can be tested.
 *
 * WHAT IT REACTS TO. `useAudioReactive` writes `--level` and `--beat` to the
 * document element sixty times a second. This reads them directly — not through
 * React state, which would re-render the tree on every frame:
 *
 *   - LEVEL raises the density, widens the coordinate warp and deepens the
 *     radial breath, so loud music does not merely brighten the field, it makes
 *     it move differently.
 *   - BEAT spawns a ring that expands outward from a point, one per onset.
 *   - Time drifts and slowly rotates the pattern regardless, so the field is
 *     alive but calm when the room is silent.
 *
 * COST. One string assignment per frame at a bounded cell count and a capped
 * frame rate, and the cost of recent frames is measured so a slow device
 * quietly drops to a coarser grid instead of dragging the page down with it.
 */

import { useEffect, useRef } from 'react';
import {
  renderField,
  CHAR_ASPECT,
  LINE_HEIGHT,
  RING_MS,
  type FieldRing,
} from '@/lib/ascii/field';

/** Columns to aim for. Fewer on narrow screens, where cells would be tiny. */
const TARGET_COLS_WIDE = 168;
const TARGET_COLS_NARROW = 80;

/** Below this width the split layout collapses and the portrait moves behind. */
const SPLIT_WIDTH = 1100;

/** How hard to hold the field back over the portrait, either side of that. */
const GUARD_SPLIT = 0.6;
const GUARD_STACKED = 0.2;

/** Redraw cap. The field is atmosphere; it does not need 60fps. */
const TARGET_FPS = 30;

/** No more than this many rings run at once. */
const MAX_RINGS = 6;

/** A beat has to cross this to spawn a ring. */
const BEAT_ON = 0.45;

export function AsciiBackdrop(): React.JSX.Element {
  const fieldRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const pre = fieldRef.current;
    if (!pre) return undefined;

    const root = document.documentElement;
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

    let cols = 0;
    let rows = 0;
    let aspect = CHAR_ASPECT / LINE_HEIGHT;
    let leftGuard = 0;
    let raf = 0;
    let disposed = false;

    /* Coarseness backs off if frames get expensive. 1 = full resolution. */
    let coarse = 1;
    let slowRuns = 0;

    const rings: FieldRing[] = [];
    let previousBeat = 0;

    /**
     * Measure the real character advance instead of assuming one.
     *
     * THIS IS WHY THE RIGHT-HAND EDGE WAS BARE. A monospace advance is usually
     * 0.6em, but "usually" is not "always" — and until the webfont finishes
     * loading the browser is laying the field out in a fallback face whose
     * advance is different again. Any error multiplies by the column count, so
     * a two percent miss leaves a visible strip of nothing down one side.
     */
    const measureAspect = (): number => {
      const probe = document.createElement('span');
      probe.textContent = 'M'.repeat(200);
      probe.style.cssText =
        'position:absolute;visibility:hidden;white-space:pre;font-size:100px;line-height:1';
      pre.appendChild(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      const ratio = width / 200 / 100;
      // Guard against a zero-size or otherwise nonsense measurement.
      return ratio > 0.2 && ratio < 1.5 ? ratio : CHAR_ASPECT;
    };

    /**
     * Size the grid to the element, not the window.
     *
     * Measuring the window breaks in any context where the page is laid out
     * before it is shown — a collapsed pane, a hidden tab, an embed sized after
     * load — where innerWidth reads 0 and the field collapses to a zero pixel
     * font that never recovers.
     */
    const layout = (): boolean => {
      const box = pre.getBoundingClientRect();
      const width = box.width || window.innerWidth;
      const height = box.height || window.innerHeight;
      if (width < 1 || height < 1) return false;

      const advance = measureAspect();
      const target = Math.round(
        (width >= 900 ? TARGET_COLS_WIDE : TARGET_COLS_NARROW) / coarse,
      );
      const fontSize = width / (target * advance);

      // Round UP and add a column, so the last cell always overhangs the edge
      // rather than stopping short of it.
      cols = Math.ceil(width / (fontSize * advance)) + 1;
      rows = Math.ceil(height / (fontSize * LINE_HEIGHT)) + 1;
      aspect = advance / LINE_HEIGHT;
      leftGuard = width >= SPLIT_WIDTH ? GUARD_SPLIT : GUARD_STACKED;
      pre.style.fontSize = `${fontSize}px`;
      return true;
    };

    const render = (nowMs: number): string =>
      renderField({
        cols,
        rows,
        timeSec: nowMs / 1000,
        level: Number.parseFloat(root.style.getPropertyValue('--level')) || 0,
        rings,
        nowMs,
        aspect,
        leftGuard,
      });

    /* Reduced motion: draw one calm frame and stop. */
    if (motionQuery.matches) {
      if (layout()) pre.textContent = render(0);
      return () => {
        disposed = true;
      };
    }

    /*
     * Paint once immediately. requestAnimationFrame does not fire in a
     * backgrounded or non-compositing tab, and without this the field would sit
     * empty until the tab was looked at.
     */
    let sized = layout();
    if (sized) pre.textContent = render(performance.now());

    let lastDraw = 0;
    let costSum = 0;
    let costCount = 0;
    const minGap = 1000 / TARGET_FPS;

    const loop = (nowMs: number): void => {
      if (disposed) return;
      raf = requestAnimationFrame(loop);

      const beat = Number.parseFloat(root.style.getPropertyValue('--beat')) || 0;
      if (beat >= BEAT_ON && previousBeat < BEAT_ON) {
        if (rings.length >= MAX_RINGS) rings.shift();
        rings.push({
          born: nowMs,
          // Off-centre and varied, so repeated beats do not stack identically.
          x: cols * (0.15 + Math.random() * 0.7),
          y: rows * (0.15 + Math.random() * 0.7),
        });
      }
      previousBeat = beat;

      if (nowMs - lastDraw < minGap) return;
      lastDraw = nowMs;

      // Dimensions may only arrive once the pane is actually shown.
      if (!sized) {
        sized = layout();
        if (!sized) return;
      }

      while (rings.length > 0 && nowMs - (rings[0]?.born ?? 0) > RING_MS) rings.shift();

      const started = performance.now();
      pre.textContent = render(nowMs);
      costSum += performance.now() - started;
      costCount += 1;

      /*
       * Back off on slow hardware rather than making the whole page stutter.
       * Judged over a run of frames so one unlucky GC pause cannot demote the
       * field permanently.
       */
      if (costCount >= 30) {
        const mean = costSum / costCount;
        costSum = 0;
        costCount = 0;
        if (mean > 7 && coarse < 2.5) {
          slowRuns += 1;
          if (slowRuns >= 2) {
            coarse *= 1.4;
            slowRuns = 0;
            layout();
          }
        } else {
          slowRuns = 0;
        }
      }
    };

    raf = requestAnimationFrame(loop);

    /*
     * Re-fit on every signal that can change the metrics. ResizeObserver is the
     * accurate one, but its callbacks arrive with the rendering steps, so a tab
     * that never composites never gets them; the window event is coarser and
     * arrives anyway; and the font load matters because a grid measured against
     * a fallback face is the wrong grid.
     */
    const refit = (): void => {
      sized = layout();
      if (sized) pre.textContent = render(performance.now());
    };

    const observer = new ResizeObserver(refit);
    observer.observe(pre);
    window.addEventListener('resize', refit);
    void document.fonts?.ready.then(refit).catch(() => undefined);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('resize', refit);
    };
  }, []);

  return (
    <div className="ascii-backdrop" aria-hidden="true">
      <pre className="ascii-backdrop__field" ref={fieldRef} />
    </div>
  );
}
