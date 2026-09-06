/**
 * When the portrait advances a frame.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createPortraitClock,
  tickPortraitClock,
  IDLE_STEP_MS,
  MIN_STEP_MS,
} from '@/lib/ascii/portraitClock';

describe('portrait clock', () => {
  it('advances on the rising edge of a beat', () => {
    const clock = createPortraitClock(0);
    assert.equal(tickPortraitClock(clock, 0, MIN_STEP_MS), false);
    assert.equal(tickPortraitClock(clock, 1, MIN_STEP_MS + 16), true);
  });

  it('does not advance again while the beat stays high', () => {
    const clock = createPortraitClock(0);
    tickPortraitClock(clock, 1, MIN_STEP_MS);
    // The beat decays over several frames; each of these is the same kick.
    let extra = 0;
    for (let t = MIN_STEP_MS + 16; t < MIN_STEP_MS + 120; t += 16) {
      if (tickPortraitClock(clock, 0.9, t)) extra += 1;
    }
    assert.equal(extra, 0, 'one kick advanced the portrait more than once');
  });

  it('advances again once the beat drops and returns', () => {
    const clock = createPortraitClock(0);
    tickPortraitClock(clock, 1, 200);
    tickPortraitClock(clock, 0, 260);
    assert.equal(tickPortraitClock(clock, 1, 400), true);
  });

  it('never advances faster than the floor, however dense the beats', () => {
    const clock = createPortraitClock(0);
    let steps = 0;
    // A beat on every single frame at 60fps.
    for (let t = 0; t <= 1000; t += 16) {
      if (tickPortraitClock(clock, t % 32 === 0 ? 1 : 0, t)) steps += 1;
    }
    assert.ok(
      steps <= Math.ceil(1000 / MIN_STEP_MS),
      `advanced ${steps} times in a second, faster than the floor allows`,
    );
  });

  it('keeps breathing when the source exposes no samples at all', () => {
    // YouTube and Spotify decode cross-origin: beat is flat zero forever.
    const clock = createPortraitClock(0);
    let steps = 0;
    for (let t = 0; t <= 3000; t += 16) {
      if (tickPortraitClock(clock, 0, t)) steps += 1;
    }
    assert.ok(steps >= 3, `only advanced ${steps} times in 3s with no beat`);
    assert.ok(steps <= 3000 / IDLE_STEP_MS + 1, `advanced too eagerly: ${steps}`);
  });
});
