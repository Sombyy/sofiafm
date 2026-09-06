/**
 * Decides when the portrait advances a frame.
 *
 * Split out of the component because it is the only part with real behaviour:
 * the rest is a <pre> and a requestAnimationFrame loop, and rAF cannot be
 * exercised in a test (or, as it turns out, in a throttled browser pane). Here
 * it is a pure function of the beat level and the clock, so it can be.
 *
 * The rules it encodes:
 *
 *   - Advance on the RISING EDGE of a beat, not while the beat is high. The
 *     beat decays over several frames, so reacting to the level itself would
 *     step four or five times per kick.
 *   - Never advance faster than MIN_STEP_MS, however busy the track.
 *   - Advance anyway after IDLE_STEP_MS. YouTube and Spotify decode
 *     cross-origin and expose no samples, so on those sources there is no real
 *     onset to find — without this the face would simply freeze mid-song.
 */

/** A beat has to cross this to count as an onset. */
export const BEAT_ON = 0.45;
/** Floor on the gap between frames. */
export const MIN_STEP_MS = 130;
/** With no usable onsets, keep breathing at roughly this rate. */
export const IDLE_STEP_MS = 620;

export interface PortraitClock {
  /** Beat level at the previous tick, for edge detection. */
  previousBeat: number;
  /** When the frame last changed. */
  lastStepAt: number;
}

export function createPortraitClock(now: number): PortraitClock {
  return { previousBeat: 0, lastStepAt: now };
}

/**
 * Advance the clock one tick. Mutates `clock` and returns whether the caller
 * should move to the next frame.
 */
export function tickPortraitClock(
  clock: PortraitClock,
  beat: number,
  now: number,
): boolean {
  const onset = beat >= BEAT_ON && clock.previousBeat < BEAT_ON;
  const stalled = now - clock.lastStepAt >= IDLE_STEP_MS;
  const ready = now - clock.lastStepAt >= MIN_STEP_MS;

  clock.previousBeat = beat;
  if (!ready || (!onset && !stalled)) return false;

  clock.lastStepAt = now;
  return true;
}
