/**
 * The rating model.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampScore,
  formatAgo,
  overallFromCriteria,
  sanitizeCriteria,
  formatWait,
  nextRatingAllowedAt,
  scoreHearts,
  summarise,
  RATING_COOLDOWN_MS,
  RATING_MAX,
  RATING_MIN,
  type TrackRating,
} from '@/lib/ratings';

const rating = (over: Partial<TrackRating> = {}): TrackRating => ({
  trackId: 'daft punk::one more time',
  title: 'One More Time',
  artist: 'Daft Punk',
  overall: 8,
  criteria: {},
  at: 1_000_000,
  by: 'VELVET-01',
  ...over,
});

describe('clampScore', () => {
  it('holds the scale', () => {
    assert.equal(clampScore(0), RATING_MIN);
    assert.equal(clampScore(99), RATING_MAX);
    assert.equal(clampScore(7.44), 7.4);
  });

  it('rejects what is not a number', () => {
    for (const bad of [null, undefined, 'abc', NaN, Infinity, {}]) {
      assert.equal(clampScore(bad), null, `accepted ${JSON.stringify(bad)}`);
    }
  });
});

describe('sanitizeCriteria', () => {
  it('keeps known criteria and drops everything else', () => {
    const out = sanitizeCriteria({ beat: 9, mood: 4, nonsense: 10, vocals: 'x' });
    assert.deepEqual(out, { beat: 9, mood: 4 });
  });

  it('survives junk input without throwing', () => {
    for (const bad of [null, undefined, 42, 'nope', []]) {
      assert.deepEqual(sanitizeCriteria(bad), {});
    }
  });
});

describe('overallFromCriteria', () => {
  it('averages what was actually filled in', () => {
    assert.equal(overallFromCriteria({ beat: 10, mood: 5 }), 7.5);
  });

  it('treats a blank criterion as no opinion, not as a zero', () => {
    // If blanks counted as the bottom of the scale, this would be 2.0.
    assert.equal(overallFromCriteria({ beat: 10 }), 10);
  });

  it('is null when nothing was given, so the caller can ask for an overall', () => {
    assert.equal(overallFromCriteria({}), null);
  });
});

describe('summarise', () => {
  it('is null with nothing to summarise', () => {
    assert.equal(summarise([]), null);
  });

  it('averages overalls and each criterion independently', () => {
    const summary = summarise([
      rating({ overall: 8, criteria: { beat: 8, mood: 6 }, at: 10 }),
      rating({ overall: 6, criteria: { beat: 6 }, at: 20 }),
    ]);
    assert.equal(summary?.count, 2);
    assert.equal(summary?.overall, 7);
    // `mood` was only rated once; it must not be dragged down by the rating
    // that had no opinion about it.
    assert.equal(summary?.criteria.beat, 7);
    assert.equal(summary?.criteria.mood, 6);
  });

  it('reports when it was last rated, and takes the newest naming', () => {
    const summary = summarise([
      rating({ at: 10, title: 'Old Title' }),
      rating({ at: 900, title: 'One More Time' }),
      rating({ at: 400 }),
    ]);
    assert.equal(summary?.lastRatedAt, 900);
    assert.equal(summary?.title, 'One More Time');
  });
});

describe('formatAgo', () => {
  const now = 1_000_000_000_000;
  const ago = (ms: number): string => formatAgo(now - ms, now);

  it('reads naturally across the scale', () => {
    assert.equal(ago(5_000), 'just now');
    assert.equal(ago(60_000), '1 minute ago');
    assert.equal(ago(5 * 60_000), '5 minutes ago');
    assert.equal(ago(3 * 3_600_000), '3 hours ago');
    assert.equal(ago(24 * 3_600_000), 'yesterday');
    assert.equal(ago(5 * 86_400_000), '5 days ago');
    assert.equal(ago(60 * 86_400_000), '2 months ago');
    assert.equal(ago(400 * 86_400_000), '1 year ago');
  });

  it('never reports the future as a negative age', () => {
    assert.equal(formatAgo(now + 60_000, now), 'just now');
  });
});

describe('scoreHearts', () => {
  it('fills proportionally and always returns a fixed width', () => {
    assert.equal(scoreHearts(10, 5), '♥♥♥♥♥');
    assert.equal(scoreHearts(1, 5), '♡♡♡♡♡');
    assert.equal(scoreHearts(6, 5), '♥♥♥♡♡');
    for (let s = RATING_MIN; s <= RATING_MAX; s += 0.5) {
      assert.equal(scoreHearts(s, 5).length, 5, `width broke at ${s}`);
    }
  });
});

describe('one rating per day', () => {
  const now = 1_000_000_000_000;
  const HOUR = 3_600_000;
  const track = 'daft punk::one more time';

  it('lets a stranger rate a track nobody has locked', () => {
    assert.equal(nextRatingAllowedAt([], track, 'rater-a', now), null);
  });

  it('blocks the same rater inside the window, and says when', () => {
    const rows = [rating({ rater: 'rater-a', at: now - 2 * HOUR })];
    const until = nextRatingAllowedAt(rows, track, 'rater-a', now);
    assert.ok(until !== null, 'a rater got straight back in');
    assert.equal(until, now - 2 * HOUR + RATING_COOLDOWN_MS);
  });

  it('lets them back in once the window has passed', () => {
    const rows = [rating({ rater: 'rater-a', at: now - 25 * HOUR })];
    assert.equal(nextRatingAllowedAt(rows, track, 'rater-a', now), null);
  });

  it('does not block a DIFFERENT rater', () => {
    const rows = [rating({ rater: 'rater-a', at: now - HOUR })];
    assert.equal(nextRatingAllowedAt(rows, track, 'rater-b', now), null);
  });

  it('does not block a different TRACK', () => {
    const rows = [rating({ rater: 'rater-a', at: now - HOUR, trackId: 'other::song' })];
    assert.equal(nextRatingAllowedAt(rows, track, 'rater-a', now), null);
  });

  it('counts the rater id, not the room handle', () => {
    // Handles are reassigned every session; counting those would let one person
    // re-rate all afternoon simply by reloading.
    const rows = [rating({ rater: 'rater-a', by: 'VELVET-01', at: now - HOUR })];
    assert.ok(nextRatingAllowedAt(rows, track, 'rater-a', now) !== null);
    assert.equal(nextRatingAllowedAt(rows, track, 'rater-z', now), null);
  });

  it('ignores rows from before the rule existed', () => {
    // No rater id: cannot belong to anyone, so it must not lock out a stranger.
    const rows = [rating({ at: now - HOUR })];
    assert.equal(nextRatingAllowedAt(rows, track, 'rater-a', now), null);
  });

  it('uses the NEWEST rating when a rater has several', () => {
    const rows = [
      rating({ rater: 'rater-a', at: now - 40 * HOUR }),
      rating({ rater: 'rater-a', at: now - 1 * HOUR }),
    ];
    assert.equal(
      nextRatingAllowedAt(rows, track, 'rater-a', now),
      now - HOUR + RATING_COOLDOWN_MS,
    );
  });

  it('phrases the wait forwards', () => {
    assert.equal(formatWait(now + 30 * 60_000, now), 'in 30 minutes');
    assert.equal(formatWait(now + 5 * HOUR, now), 'in 5 hours');
    assert.equal(formatWait(now + 60 * 60_000, now), 'in 1 hour');
  });
});
