/**
 * The backdrop field — specifically, that it actually reacts to the music.
 *
 * "Responsive to the music" is easy to claim and easy to get wrong in a way
 * nobody notices, so the reaction is asserted numerically rather than eyeballed.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fieldDensity,
  renderField,
  FIELD_RAMP,
  RING_MS,
  type FieldRing,
} from '@/lib/ascii/field';

const base = { cols: 80, rows: 40, timeSec: 3.5, rings: [] as FieldRing[], nowMs: 0 };

describe('backdrop field', () => {
  it('fills exactly the grid it was asked for', () => {
    const lines = renderField({ ...base, level: 0.5 }).split('\n');
    assert.equal(lines.length, 40);
    for (const line of lines) assert.equal(line.length, 80);
  });

  it('only ever emits characters from the ramp', () => {
    const text = renderField({ ...base, level: 0.7 });
    for (const ch of text) {
      if (ch === '\n') continue;
      assert.ok(FIELD_RAMP.includes(ch), `unexpected glyph ${JSON.stringify(ch)}`);
    }
  });

  /* ── the reaction ────────────────────────────────────────────────────── */

  it('gets denser as the music gets louder', () => {
    const quiet = fieldDensity(renderField({ ...base, level: 0 }));
    const mid = fieldDensity(renderField({ ...base, level: 0.5 }));
    const loud = fieldDensity(renderField({ ...base, level: 1 }));
    assert.ok(quiet < mid, `quiet ${quiet} was not below mid ${mid}`);
    assert.ok(mid < loud, `mid ${mid} was not below loud ${loud}`);
    // And the difference has to be visible, not a rounding artefact.
    assert.ok(loud - quiet > 0.08, `range too small to see: ${loud - quiet}`);
  });

  it('still shows structure when the room is silent', () => {
    const text = renderField({ ...base, level: 0 });
    const glyphs = new Set(text.replace(/\n/g, ''));
    assert.ok(
      glyphs.size >= 4,
      `a silent room collapsed to ${glyphs.size} glyph(s) — that is a flat wash, not a field`,
    );
  });

  /* ── beats ───────────────────────────────────────────────────────────── */

  it('a beat brightens the field', () => {
    const ring: FieldRing = { born: 0, x: 40, y: 20 };
    const without = fieldDensity(renderField({ ...base, level: 0.3, nowMs: 400 }));
    const withRing = fieldDensity(
      renderField({ ...base, level: 0.3, rings: [ring], nowMs: 400 }),
    );
    assert.ok(withRing > without, `ring did not brighten anything: ${withRing} vs ${without}`);
  });

  it('the beat ring travels outward from where it landed', () => {
    const ring: FieldRing = { born: 0, x: 40, y: 20 };
    const radiusOf = (nowMs: number): number => {
      const text = renderField({ ...base, level: 0.2, rings: [ring], nowMs });
      const plain = renderField({ ...base, level: 0.2, nowMs });
      const lines = text.split('\n');
      const flat = plain.split('\n');
      // Mean distance from the origin of the cells the ring lit up.
      let sum = 0;
      let n = 0;
      for (let y = 0; y < lines.length; y += 1) {
        for (let x = 0; x < 80; x += 1) {
          const a = FIELD_RAMP.indexOf(lines[y]?.[x] ?? ' ');
          const b = FIELD_RAMP.indexOf(flat[y]?.[x] ?? ' ');
          if (a - b > 2) {
            sum += Math.hypot(x - ring.x, y - ring.y);
            n += 1;
          }
        }
      }
      return n === 0 ? 0 : sum / n;
    };

    const early = radiusOf(RING_MS * 0.2);
    const later = radiusOf(RING_MS * 0.6);
    assert.ok(early > 0, 'the ring lit nothing early on');
    assert.ok(later > early, `ring did not expand: ${early} then ${later}`);
  });

  it('a spent ring leaves no trace', () => {
    const ring: FieldRing = { born: 0, x: 40, y: 20 };
    const after = renderField({ ...base, level: 0.3, rings: [ring], nowMs: RING_MS + 1 });
    const plain = renderField({ ...base, level: 0.3, nowMs: RING_MS + 1 });
    assert.equal(after, plain);
  });

  /* ── it has to be stable frame to frame ──────────────────────────────── */

  it('is deterministic, so a still frame does not shimmer', () => {
    const a = renderField({ ...base, level: 0.42 });
    const b = renderField({ ...base, level: 0.42 });
    assert.equal(a, b);
  });

  it('drifts over time even with no music at all', () => {
    const a = renderField({ ...base, timeSec: 0, level: 0 });
    const b = renderField({ ...base, timeSec: 4, level: 0 });
    assert.notEqual(a, b);
  });

  it('keeps moving over a long run rather than settling into a loop', () => {
    // Four layers at unrelated speeds should not repeat a frame within a minute.
    const seen = new Set<string>();
    for (let s = 0; s < 60; s += 1.5) {
      seen.add(renderField({ ...base, timeSec: s, level: 0.4 }));
    }
    assert.equal(seen.size, 40, 'the field repeated itself');
  });

  /* ── the portrait must stay the loudest thing on the page ────────────── */

  it('holds the field back over the portrait when asked', () => {
    const halfOf = (text: string, side: 'left' | 'right'): number => {
      const lines = text.split('\n');
      const slice = lines
        .map((l) => (side === 'left' ? l.slice(0, 24) : l.slice(56)))
        .join('\n');
      return fieldDensity(slice);
    };

    const guarded = renderField({ ...base, level: 0.6, leftGuard: 0.55 });
    assert.ok(
      halfOf(guarded, 'left') < halfOf(guarded, 'right') * 0.75,
      'the guarded side was not meaningfully quieter',
    );
  });

  it('leaves both sides alone when no guard is asked for', () => {
    const plain = renderField({ ...base, level: 0.6, leftGuard: 0 });
    const guarded = renderField({ ...base, level: 0.6, leftGuard: 0.55 });
    assert.notEqual(plain, guarded);
    // Right of the guard band the two must be identical.
    const rightOf = (t: string): string =>
      t.split('\n').map((l) => l.slice(70)).join('\n');
    assert.equal(rightOf(plain), rightOf(guarded));
  });

  it('respects a caller-supplied cell aspect', () => {
    const a = renderField({ ...base, level: 0.5, aspect: 0.4 });
    const b = renderField({ ...base, level: 0.5, aspect: 0.8 });
    assert.notEqual(a, b);
  });
});
