/**
 * Daily-quota bookkeeping.
 *
 * The timezone maths here is the kind that looks obviously right and is
 * obviously wrong twice a year, so it gets real assertions.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';
import {
  markYouTubeQuotaExhausted,
  nextPacificMidnight,
  resetQuotaStateForTests,
  youtubeQuotaState,
} from '@/lib/quota';

const DAY_MS = 86_400_000;

/** What the wall clock in Los Angeles reads at a given instant. */
function pacificHour(at: number): number {
  return Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      hour: '2-digit',
    }).format(new Date(at)),
  ) % 24;
}

describe('nextPacificMidnight', () => {
  it('lands exactly on midnight in Los Angeles', () => {
    // Sample across a year so both PST and PDT are covered.
    for (let day = 0; day < 365; day += 17) {
      const from = Date.UTC(2026, 0, 1, 12, 34, 56) + day * DAY_MS;
      const reset = nextPacificMidnight(from);
      assert.equal(
        pacificHour(reset),
        0,
        `reset for ${new Date(from).toISOString()} was not Pacific midnight`,
      );
    }
  });

  it('is always in the future, and never more than a day away', () => {
    for (let hour = 0; hour < 24; hour++) {
      const from = Date.UTC(2026, 6, 15, hour, 0, 0);
      const reset = nextPacificMidnight(from);
      assert.ok(reset > from, `reset was in the past for UTC hour ${hour}`);
      assert.ok(reset - from <= DAY_MS, `reset was over a day away for UTC hour ${hour}`);
    }
  });

  it('survives the spring-forward and autumn-back transitions', () => {
    // US DST changes: 2026-03-08 and 2026-11-01.
    for (const from of [Date.UTC(2026, 2, 8, 6, 0, 0), Date.UTC(2026, 10, 1, 6, 0, 0)]) {
      const reset = nextPacificMidnight(from);
      assert.equal(pacificHour(reset), 0);
      assert.ok(reset > from);
    }
  });
});

describe('youtubeQuotaState', () => {
  beforeEach(() => resetQuotaStateForTests());

  it('reports healthy until told otherwise', () => {
    assert.deepEqual(youtubeQuotaState(), { exhausted: false, resetsAt: null });
  });

  it('reports exhausted after YouTube says the allowance is gone', () => {
    const now = Date.UTC(2026, 6, 15, 20, 0, 0);
    markYouTubeQuotaExhausted(now);
    const state = youtubeQuotaState(now);
    assert.equal(state.exhausted, true);
    assert.ok(state.resetsAt && state.resetsAt > now);
  });

  it('clears itself once the reset time passes', () => {
    const now = Date.UTC(2026, 6, 15, 20, 0, 0);
    markYouTubeQuotaExhausted(now);
    assert.equal(youtubeQuotaState(now + DAY_MS).exhausted, false);
  });
});
