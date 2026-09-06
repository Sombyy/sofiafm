/**
 * Daily-quota state for providers that ration us. SERVER ONLY.
 *
 * This lives in its own module rather than inside services/youtube so that
 * lib/env can report it without the two importing each other in a cycle.
 *
 * WHY IT EXISTS. YouTube's Data API grants 10,000 units a day and every
 * `search.list` costs 100 — a hundred song resolutions, then nothing until the
 * reset. When the tin is empty the app kept asking anyway: each search paid the
 * full network round trip to be told 429, then quietly fell back to a
 * 30-second preview. The status panel meanwhile went on reporting YOUTUBE as
 * online, because it only ever checked whether an API key was present.
 *
 * The result was a room full of previews with no stated cause. Remembering the
 * exhaustion turns that into something the listener can actually read.
 */

/** Epoch ms at which the quota is believed to roll over; 0 when it has not. */
let youtubeExhaustedUntil = 0;

/**
 * The next midnight in America/Los_Angeles, which is when YouTube resets daily
 * quota. The zone's UTC offset changes twice a year, so it is read from the
 * runtime rather than assumed.
 */
export function nextPacificMidnight(from: number = Date.now()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(from));

  const field = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);

  // Intl emits hour 24 for midnight in some ICU versions.
  const hour = field('hour') % 24;
  const elapsedMs = ((hour * 60 + field('minute')) * 60 + field('second')) * 1000;
  const DAY_MS = 86_400_000;

  return from - elapsedMs + DAY_MS;
}

/** Called when YouTube itself reports the daily allowance is gone. */
export function markYouTubeQuotaExhausted(at: number = Date.now()): void {
  youtubeExhaustedUntil = nextPacificMidnight(at);
}

export interface QuotaState {
  exhausted: boolean;
  /** Epoch ms of the expected reset, when exhausted. */
  resetsAt: number | null;
}

export function youtubeQuotaState(now: number = Date.now()): QuotaState {
  if (youtubeExhaustedUntil > now) {
    return { exhausted: true, resetsAt: youtubeExhaustedUntil };
  }
  youtubeExhaustedUntil = 0;
  return { exhausted: false, resetsAt: null };
}

/** Test seam. Never called by application code. */
export function resetQuotaStateForTests(): void {
  youtubeExhaustedUntil = 0;
}
