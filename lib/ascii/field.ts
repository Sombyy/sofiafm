/**
 * The backdrop's character field.
 *
 * Pure, so the part with actual behaviour can be tested. The component around
 * it only owns a requestAnimationFrame loop and a <pre>, and rAF cannot be
 * exercised in a test — or, as it turns out, in a throttled browser pane.
 *
 * WHAT MAKES IT MOVE. Four layers, each doing a different job:
 *
 *   1. THREE INTERFERENCE WAVES at different angles and speeds. One reads as
 *      stripes and two as a grid; three never quite line up again, which is
 *      what stops the pattern looking tiled.
 *   2. DOMAIN WARP — the coordinates are themselves displaced by slower waves
 *      before the pattern is sampled. This is the difference between a ripple
 *      and something that curls and folds, and it costs two extra sines.
 *   3. SLOW ROTATION of the whole plane, so the structure never settles into a
 *      fixed orientation you can start ignoring.
 *   4. A RADIAL BREATH from the centre, which gives the eye somewhere to rest.
 *
 * Louder music widens the warp and deepens the breath, so the field does not
 * merely brighten with volume — it moves differently.
 */

/** Light to dark. The portrait's alphabet, so the two read as one picture. */
export const FIELD_RAMP = ' ..---===+++***##%%@';

/** How long an expanding beat ring lives. */
export const RING_MS = 1500;

/** The line box the backdrop is rendered with. */
export const LINE_HEIGHT = 1.02;

/**
 * Fallback monospace advance as a fraction of font size.
 *
 * Only a fallback: the component measures the real advance, because assuming
 * this is exactly what left a bare strip down the right-hand edge when the font
 * in use turned out to be even slightly narrower than 0.6em.
 */
export const CHAR_ASPECT = 0.6;

export interface FieldRing {
  /** performance.now() when the beat landed. */
  born: number;
  /** Origin, in grid columns / rows. */
  x: number;
  y: number;
}

export interface FieldOptions {
  cols: number;
  rows: number;
  /** Seconds, for the drifting interference. */
  timeSec: number;
  /** Smoothed loudness, 0..1. */
  level: number;
  rings: readonly FieldRing[];
  /** performance.now(), for ring ages. */
  nowMs: number;
  /** Cell width divided by cell height. Circles need this to stay round. */
  aspect?: number;
  /**
   * How much to hold the field back over the left of the screen, 0..1, where
   * the portrait lives. Nothing on the page should compete with the face.
   */
  leftGuard?: number;
}

export function renderField({
  cols,
  rows,
  timeSec,
  level,
  rings,
  nowMs,
  aspect = CHAR_ASPECT / LINE_HEIGHT,
  leftGuard = 0,
}: FieldOptions): string {
  const lastIndex = FIELD_RAMP.length - 1;
  const spread = Math.max(cols * aspect, rows) * 0.85;
  const cx = (cols * aspect) / 2;
  const cy = rows / 2;

  // Per-frame constants, hoisted out of the inner loop.
  const t = timeSec;
  const angle = t * 0.045;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const warp = 2.4 + level * 3.6;
  const breath = 0.75 + level * 0.55;
  const gain = 0.72 + level * 0.85;

  const out: string[] = [];

  for (let y = 0; y < rows; y += 1) {
    let line = '';
    const oy = y - cy;

    for (let x = 0; x < cols; x += 1) {
      const fx = x * aspect;
      const ox = fx - cx;

      // Rotate the sampling plane about the centre.
      const rx = ox * cosA - oy * sinA + cx;
      const ry = ox * sinA + oy * cosA + cy;

      // Warp the coordinates before sampling, so the waves fold into each other.
      const wx = rx + warp * Math.sin(ry * 0.075 + t * 0.23);
      const wy = ry + warp * Math.cos(rx * 0.062 - t * 0.19);

      let v =
        Math.sin(wx * 0.135 + t * 0.5) +
        Math.sin(wy * 0.175 - t * 0.38) +
        Math.sin((wx + wy) * 0.1 + t * 0.26);

      const d = Math.sqrt(ox * ox + oy * oy);
      v += Math.sin(d * 0.15 - t * 0.9) * breath;

      v = (v + 4.3) / 8.6;

      for (let i = 0; i < rings.length; i += 1) {
        const ring = rings[i];
        if (!ring) continue;
        const age = (nowMs - ring.born) / RING_MS;
        if (age < 0 || age >= 1) continue;
        const dx = fx - ring.x * aspect;
        const dy = y - ring.y;
        const band = Math.sqrt(dx * dx + dy * dy) - age * spread;
        // A travelling crest that sharpens the field as it passes and fades out.
        v += Math.exp(-(band * band) / 7) * (1 - age) * 1.05;
      }

      /*
       * Hold the field back over the portrait. A smoothstep rather than a hard
       * edge, because a visible seam down the middle of the screen would be a
       * worse artefact than the competition it is there to prevent.
       */
      let damp = 1;
      if (leftGuard > 0) {
        const e = Math.min(1, Math.max(0, (x / cols - 0.34) / 0.28));
        damp = 1 - leftGuard * (1 - e * e * (3 - 2 * e));
      }

      /*
       * Gain, not a plain multiply. Scaling the value directly squashes a quiet
       * room into the first two rungs of the ramp, and a screen of uniform dots
       * is not a picture of anything. Lifting the gain and subtracting a floor
       * keeps the pattern's structure legible at any volume — the music changes
       * how far up the ramp it reaches, and how much is lit at all.
       */
      const lit = (v - 0.16) * gain * damp;
      const index = Math.round(Math.min(1, Math.max(0, lit)) * lastIndex);
      line += FIELD_RAMP[index] ?? ' ';
    }
    out.push(line);
  }
  return out.join('\n');
}

/** Mean ramp position of a rendered field, 0..1. Used by the tests. */
export function fieldDensity(text: string): number {
  const lastIndex = FIELD_RAMP.length - 1;
  let total = 0;
  let n = 0;
  for (const ch of text) {
    if (ch === '\n') continue;
    total += FIELD_RAMP.indexOf(ch);
    n += 1;
  }
  return n === 0 ? 0 : total / n / lastIndex;
}
