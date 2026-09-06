'use client';

/**
 * Cold start: the homepage assembles itself out of flying characters.
 *
 * The flyers are the REAL page. Every visible character is measured where it
 * actually sits, launched from the middle of the screen, and flown to that
 * exact pixel — so when the overlay lifts, nothing moves. The alternative was
 * animating a drawing of the page, which looks identical right up to the moment
 * it hands over and everything shifts.
 *
 * Drawn on a canvas, not in the DOM. Three thousand absolutely-positioned spans
 * is a layout the browser has to solve sixty times a second; three thousand
 * fillText calls is just painting. Characters that have landed are baked into a
 * second canvas once and blitted, so per-frame cost is bounded by how many are
 * in the air rather than by the size of the page.
 *
 * It stays atmospheric and never load-bearing: once per tab, about two seconds,
 * skipped entirely under prefers-reduced-motion, dismissed by any key or click,
 * and it gates no network request — everything behind it is already live.
 */

import { useEffect, useRef, useState } from 'react';
import { collectPageGlyphs, type PageGlyph } from '@/lib/ascii/pageGlyphs';

/** Debris shown while a character is still in the air. */
const NOISE = '.:-=+*#%@/\\|<>_';

const FLIGHT_MS = 620;
/** Spread of launch times across the page. */
const STAGGER_MS = 900;
/** Beat after the last character lands, before handing over. */
const HOLD_MS = 260;
const FADE_MS = 380;

/** Give up and get out of the way if the page never becomes measurable. */
const GIVE_UP_MS = 2500;

interface Flyer extends PageGlyph {
  sx: number;
  sy: number;
  delay: number;
  seed: number;
  landed: boolean;
}

const easeOut = (t: number): number => 1 - (1 - t) ** 3;

export function AsciiBoot({ onDone }: { onDone: () => void }): React.JSX.Element | null {
  const [visible, setVisible] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /*
     * Read the "already booted" flag here, but do NOT write it here. React
     * mounts effects twice in development; writing on mount meant the second
     * run read the flag the first had just set and skipped the animation, so it
     * was never once visible while developing. It is written on completion.
     */
    let seen = false;
    try {
      seen = sessionStorage.getItem('sofiafm.booted') === '1';
    } catch {
      /* storage blocked — just show it */
    }

    if (reduced || seen) {
      /*
       * Both inputs — the media query and sessionStorage — exist only in a
       * browser, so this cannot be decided while rendering: the server has no
       * answer, and guessing one produces a hydration mismatch on exactly the
       * element that covers the whole page. An effect is the earliest honest
       * moment to know, and this runs once, before paint.
       */
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVisible(false);
      onDone();
      return undefined;
    }

    const host = hostRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!host || !canvas || !ctx) {
      setVisible(false);
      onDone();
      return undefined;
    }

    let raf = 0;
    let bail = 0;
    let finished = false;
    let flyers: Flyer[] = [];
    let settled: HTMLCanvasElement | null = null;
    let settledCtx: CanvasRenderingContext2D | null = null;
    let dpr = 1;
    let total = FLIGHT_MS + STAGGER_MS;
    let start = 0;

    const finish = (): void => {
      if (finished) return;
      finished = true;
      window.clearTimeout(bail);
      cancelAnimationFrame(raf);
      try {
        sessionStorage.setItem('sofiafm.booted', '1');
      } catch {
        /* storage blocked — it will simply play again next time */
      }
      setLeaving(true);
      window.setTimeout(() => {
        setVisible(false);
        onDone();
      }, FADE_MS);
    };

    /** Measure the page and build the flight plan. False if there is nothing yet. */
    const prepare = (): boolean => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      if (width < 1 || height < 1) return false;

      const glyphs = collectPageGlyphs(document.body, { skip: [host] });
      // A handful of characters is not an opening; wait for a real render.
      if (glyphs.length < 40) return false;

      dpr = Math.min(2, window.devicePixelRatio || 1);
      settled = document.createElement('canvas');
      for (const surface of [canvas, settled]) {
        surface.width = Math.round(width * dpr);
        surface.height = Math.round(height * dpr);
      }
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      settledCtx = settled.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (settledCtx) {
        settledCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        settledCtx.textAlign = 'center';
        settledCtx.textBaseline = 'middle';
      }

      const cx = width / 2;
      const cy = height / 2;
      const furthest = Math.hypot(cx, cy) || 1;

      flyers = glyphs.map((glyph, index) => {
        const dx = glyph.x - cx;
        const dy = glyph.y - cy;
        /*
         * Launch from close to the centre and expand outward. That, plus the
         * plane scaling up, is what sells "out of the back of the screen"
         * rather than "slid in from the side".
         */
        const near = 0.16 + Math.random() * 0.14;
        return {
          ...glyph,
          sx: cx + dx * near,
          sy: cy + dy * near,
          // Inner characters land first, so the page blooms outward.
          delay:
            (Math.hypot(dx, dy) / furthest) * STAGGER_MS * 0.7 +
            Math.random() * STAGGER_MS * 0.3,
          seed: index * 2654435761,
          landed: false,
        };
      });

      total = FLIGHT_MS + STAGGER_MS;
      return true;
    };

    let ready = prepare();
    start = performance.now();

    const render = (now: number): void => {
      if (!ready) {
        ready = prepare();
        if (ready) start = now;
        else if (now - start > GIVE_UP_MS) {
          finish();
          return;
        } else {
          raf = requestAnimationFrame(render);
          return;
        }
      }

      const elapsed = now - start;
      const width = canvas.width / dpr;
      const height = canvas.height / dpr;

      ctx.clearRect(0, 0, width, height);
      // Everything already home, painted once and reused.
      if (settled) ctx.drawImage(settled, 0, 0, width, height);

      let font = '';
      let fill = '';

      for (const flyer of flyers) {
        if (flyer.landed) continue;

        const t = (elapsed - flyer.delay) / FLIGHT_MS;
        if (t <= 0) continue;

        if (t >= 1) {
          // Bake it into the settled layer and stop paying for it every frame.
          if (settledCtx) {
            settledCtx.font = flyer.font;
            settledCtx.fillStyle = flyer.color;
            settledCtx.fillText(flyer.ch, flyer.x, flyer.y);
          }
          flyer.landed = true;
          continue;
        }

        const e = easeOut(t);
        if (font !== flyer.font) {
          ctx.font = flyer.font;
          font = flyer.font;
        }
        if (fill !== flyer.color) {
          ctx.fillStyle = flyer.color;
          fill = flyer.color;
        }
        ctx.globalAlpha = Math.min(1, 0.25 + e);
        const ch =
          t > 0.8
            ? flyer.ch
            : (NOISE[Math.abs((flyer.seed ^ Math.floor(elapsed / 60)) % NOISE.length)] ??
              '.');
        ctx.fillText(
          ch,
          flyer.sx + (flyer.x - flyer.sx) * e,
          flyer.sy + (flyer.y - flyer.sy) * e,
        );
      }
      ctx.globalAlpha = 1;

      // The plane comes forward as the characters arrive.
      const progress = Math.min(1, elapsed / total);
      canvas.style.transform = `scale(${(0.9 + easeOut(progress) * 0.1).toFixed(4)})`;

      if (elapsed < total + HOLD_MS) {
        raf = requestAnimationFrame(render);
        return;
      }
      finish();
    };

    raf = requestAnimationFrame(render);

    /*
     * A wall-clock guarantee that this always gets out of the way. The sequence
     * is driven by requestAnimationFrame, which does not fire in a tab that is
     * not compositing — backgrounded, throttled, or a pane the browser has
     * decided not to paint — and without this the overlay would sit there
     * forever with the interface unusable behind it.
     */
    bail = window.setTimeout(finish, total + HOLD_MS + GIVE_UP_MS);

    const skip = (): void => finish();
    window.addEventListener('keydown', skip, { once: true });
    window.addEventListener('pointerdown', skip, { once: true });

    return () => {
      finished = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(bail);
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
    };
  }, [onDone]);

  if (!visible) return null;

  return (
    <div
      ref={hostRef}
      className={`boot${leaving ? ' boot--leaving' : ''}`}
      aria-hidden="true"
    >
      <canvas className="boot__canvas" ref={canvasRef} />
      <span className="boot__hint t-dimmer">PRESS ANY KEY TO SKIP</span>
    </div>
  );
}
