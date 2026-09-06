/**
 * Song ratings — the model, shared by the browser and the server.
 *
 * Two ways in, because most people will not fill in five sliders for every
 * track:
 *
 *   OVERALL   one number, given directly. The lazy path, and the default.
 *   CRITERIA  a score per aspect. When someone bothers with these, the overall
 *             is DERIVED from them rather than asked for separately — being
 *             made to rate the parts and then the whole is the kind of form
 *             nobody finishes.
 *
 * Everything here is pure so the arithmetic can be tested. Persistence lives in
 * lib/store.ts and the API routes.
 */

export const RATING_MIN = 1;
export const RATING_MAX = 10;

export interface Criterion {
  id: string;
  /** Shown on the dial. Kept short — these sit in a small square. */
  label: string;
  /** One line of help, so nobody has to guess what "MOOD" means. */
  hint: string;
}

/**
 * What a song gets judged on.
 *
 * Deliberately five, and deliberately about listening rather than musicology:
 * these are the things people actually say about a track in a shared room.
 */
export const RATING_CRITERIA: readonly Criterion[] = [
  { id: 'beat', label: 'BEAT', hint: 'groove, rhythm, how it moves' },
  { id: 'vocals', label: 'VOCALS', hint: 'delivery and performance' },
  { id: 'lyrics', label: 'LYRICS', hint: 'what it actually says' },
  { id: 'mood', label: 'MOOD', hint: 'the feeling it leaves' },
  { id: 'replay', label: 'REPLAY', hint: 'would you put it on again' },
] as const;

const CRITERION_IDS = new Set(RATING_CRITERIA.map((c) => c.id));

export type CriteriaScores = Partial<Record<string, number>>;

export interface TrackRating {
  trackId: string;
  title: string;
  artist: string;
  /** 1..10, one decimal place. */
  overall: number;
  criteria: CriteriaScores;
  /** Epoch ms. */
  at: number;
  /** Room handle of whoever rated it. Display only — it changes per session. */
  by: string;
  /**
   * Stable, opaque id for the person who rated. This is what the once-a-day
   * rule counts, because `by` is a room handle that is reassigned every visit
   * and would let the same person rate a track all afternoon.
   */
  rater?: string;
}

export interface RatingSummary {
  trackId: string;
  title: string;
  artist: string;
  /** How many ratings are behind these numbers. */
  count: number;
  overall: number;
  criteria: CriteriaScores;
  lastRatedAt: number;
}

/**
 * Clamp to the scale and round to one decimal. Rejects nonsense outright.
 *
 * The type check is deliberate rather than a bare `Number(value)`: that coerces
 * `null`, `false`, `''` and `[]` all to 0, which would clamp up to the bottom
 * of the scale and record a real score for a request that contained none. This
 * parses network JSON, so "absent" must not become "1 out of 10".
 */
export function clampScore(value: unknown): number | null {
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return null;

  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(RATING_MAX, Math.max(RATING_MIN, n));
  return Math.round(clamped * 10) / 10;
}

/** Keep only known criteria with valid scores. */
export function sanitizeCriteria(input: unknown): CriteriaScores {
  if (typeof input !== 'object' || input === null) return {};
  const out: CriteriaScores = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!CRITERION_IDS.has(key)) continue;
    const score = clampScore(value);
    if (score !== null) out[key] = score;
  }
  return out;
}

/**
 * The overall score implied by a set of criteria, or null if none were given.
 *
 * A plain mean of whatever was filled in — partial answers are honoured rather
 * than treated as zeros, because a criterion left blank means "no opinion", and
 * scoring that as 1/10 would quietly punish the song for the rater's silence.
 */
export function overallFromCriteria(criteria: CriteriaScores): number | null {
  const scores = Object.values(criteria).filter(
    (v): v is number => typeof v === 'number',
  );
  if (scores.length === 0) return null;
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return Math.round(mean * 10) / 10;
}

/** Average every rating for one track into the numbers the UI shows. */
export function summarise(ratings: readonly TrackRating[]): RatingSummary | null {
  if (ratings.length === 0) return null;

  const first = ratings[0];
  if (!first) return null;

  let overallSum = 0;
  const sums = new Map<string, { total: number; n: number }>();
  let lastRatedAt = 0;

  for (const rating of ratings) {
    overallSum += rating.overall;
    if (rating.at > lastRatedAt) lastRatedAt = rating.at;
    for (const [key, value] of Object.entries(rating.criteria)) {
      if (typeof value !== 'number') continue;
      const bucket = sums.get(key) ?? { total: 0, n: 0 };
      bucket.total += value;
      bucket.n += 1;
      sums.set(key, bucket);
    }
  }

  const criteria: CriteriaScores = {};
  for (const [key, { total, n }] of sums) {
    criteria[key] = Math.round((total / n) * 10) / 10;
  }

  // The newest rating carries the freshest title/artist spelling.
  const newest = ratings.reduce((a, b) => (b.at > a.at ? b : a), first);

  return {
    trackId: newest.trackId,
    title: newest.title,
    artist: newest.artist,
    count: ratings.length,
    overall: Math.round((overallSum / ratings.length) * 10) / 10,
    criteria,
    lastRatedAt,
  };
}

/**
 * "4 minutes ago", "yesterday", "3 months ago".
 *
 * Coarse on purpose. The question a listener is asking is "did I rate this
 * recently or ages ago", and a precise timestamp answers a question nobody had.
 */
export function formatAgo(at: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';

  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;

  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;

  const months = Math.round(days / 30);
  if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`;

  const years = Math.round(months / 12);
  return `${years} year${years === 1 ? '' : 's'} ago`;
}

/**
 * A five-heart meter for a score, for the compact readout.
 *
 * Maps the real scale onto the meter rather than treating it as 0-based: the
 * bottom of the scale is 1, not 0, so dividing by RATING_MAX alone lights a
 * heart for the worst possible score and never lights the last one.
 */
export function scoreHearts(score: number, width = 5): string {
  const span = RATING_MAX - RATING_MIN;
  const ratio = span > 0 ? (score - RATING_MIN) / span : 0;
  const filled = Math.round(Math.min(1, Math.max(0, ratio)) * width);
  return '♥'.repeat(filled) + '♡'.repeat(width - filled);
}

/* ────────────────────────  one rating per day  ─────────────────────────── */

/** How long a rater must wait before scoring the same track again. */
export const RATING_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * When this rater may next score this track, or null if they may right now.
 *
 * Keyed on the opaque rater id rather than the room handle: handles are handed
 * out per session, so counting those would let one person re-rate a song every
 * time they reloaded the page and quietly stack a track's average.
 *
 * Ratings with no rater id at all are ignored here. They pre-date the rule, and
 * treating them as belonging to whoever asks would lock strangers out of
 * rating a song they have never touched.
 */
export function nextRatingAllowedAt(
  ratings: readonly TrackRating[],
  trackId: string,
  rater: string,
  now: number = Date.now(),
): number | null {
  if (!rater) return null;

  let newest = 0;
  for (const rating of ratings) {
    if (rating.trackId !== trackId) continue;
    if (rating.rater !== rater) continue;
    if (rating.at > newest) newest = rating.at;
  }

  if (newest === 0) return null;
  const allowedAt = newest + RATING_COOLDOWN_MS;
  return allowedAt > now ? allowedAt : null;
}

/** "in 5 hours", "in 12 minutes" — the wait, phrased forwards. */
export function formatWait(until: number, now: number = Date.now()): string {
  const minutes = Math.max(1, Math.round((until - now) / 60_000));
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  return `in ${hours} hour${hours === 1 ? '' : 's'}`;
}
