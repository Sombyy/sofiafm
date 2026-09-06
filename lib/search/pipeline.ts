/**
 * The search pipeline.
 *
 *   raw query
 *      -> normalise + intent detection            (deterministic, no network)
 *      -> provider fan-out                        (parallel, per-provider timeout)
 *      -> semantic hypotheses                     (parallel, optional, advisory)
 *      -> hypothesis-driven follow-up searches
 *      -> aggregation + de-duplication
 *      -> lyric verification of the shortlist     (only for fragment queries)
 *      -> weighted ranking + confidence
 *      -> playback resolution for the winner
 *
 * Every stage reports a real, measured duration through `onStage`, which the
 * route handler streams to the terminal as it happens. Nothing is padded or
 * simulated: if iTunes answers in 90ms, the log says 90ms.
 *
 * Degradation is per-provider. A dead or unconfigured provider produces a
 * `skip`/`fail` trace line and the pipeline continues with what it has.
 */

import { getConfig } from '@/lib/env';
import { ProviderError } from '@/lib/errors';
import { youtubeQuotaState } from '@/lib/quota';
import { semanticProvider } from '@/services/ai';
import { deezerProvider } from '@/services/deezer';
import { itunesProvider } from '@/services/itunes';
import { lrclibProvider, lyricFragmentMatch } from '@/services/lyrics/lrclib';
import { spotifyProvider, spotifyResolver } from '@/services/spotify';
import { wikidataResolver } from '@/services/wikidata';
import {
  alternateYouTubeOptions,
  youtubeProvider,
  youtubeResolver,
} from '@/services/youtube';
import type { MusicProvider } from '@/services/types';
import type {
  AiHypothesis,
  ProviderId,
  SearchResult,
  Track,
  TraceEvent,
} from '@/types';
import { aggregate, prefilter } from './aggregate';
import { detectIntent, needsSemanticHelp } from './intent';
import { computeConfidence, rankCandidates } from './score';

export type StageReporter = (event: TraceEvent) => void;

export interface PipelineOptions {
  signal?: AbortSignal;
  onStage?: StageReporter;
  /** Cap on candidates handed back to the client. */
  limit?: number;
  /** Skip the YouTube resolve step (used by cheap/preview-only callers). */
  resolvePlayback?: boolean;
}

const ALL_PROVIDERS: readonly MusicProvider[] = [
  itunesProvider,
  deezerProvider,
  spotifyProvider,
  youtubeProvider,
];

/** Keyless catalogues are cheap enough to ask several phrasings of a query. */
const CHEAP_PROVIDERS: ReadonlySet<ProviderId> = new Set(['itunes', 'deezer']);

interface ProviderRun {
  provider: ProviderId;
  tracks: Track[];
  ms: number;
  error?: ProviderError;
}

async function runProvider(
  provider: MusicProvider,
  query: string,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<ProviderRun> {
  const started = performance.now();
  try {
    const tracks = await provider.search(query, { limit, signal });
    return { provider: provider.id, tracks, ms: performance.now() - started };
  } catch (cause) {
    return {
      provider: provider.id,
      tracks: [],
      ms: performance.now() - started,
      error:
        cause instanceof ProviderError
          ? cause
          : new ProviderError('E_PROVIDER_DOWN', 'provider failed'),
    };
  }
}

function statusForError(error: ProviderError | undefined): TraceEvent['status'] {
  if (!error) return 'ok';
  return error.code === 'E_QUOTA' || error.code === 'E_BAD_KEY' ? 'warn' : 'fail';
}

/**
 * What actually went wrong, in the words the trace panel shows.
 *
 * "unreachable" used to be the answer to every failure that was not a quota or
 * a key problem, which made a provider that answered promptly with an HTTP
 * error indistinguishable from one that never answered at all. ProviderError
 * now carries the upstream status, so the panel can say which.
 */
function detailForError(error: ProviderError): string {
  switch (error.code) {
    case 'E_QUOTA':
      return 'daily quota spent';
    case 'E_BAD_KEY':
      return 'credentials rejected';
    case 'E_RATE_LIMIT':
      return 'rate limited';
    case 'E_ABORTED':
      return 'timed out';
    case 'E_NETWORK':
      return 'no connection';
    default:
      return error.status ? `refused (${error.status})` : 'no response';
  }
}

export async function runSearch(
  rawQuery: string,
  options: PipelineOptions = {},
): Promise<SearchResult> {
  const { signal, onStage, limit = 12, resolvePlayback = true } = options;
  const cfg = getConfig();
  const startedAt = performance.now();
  const trace: TraceEvent[] = [];

  const report = (event: TraceEvent): void => {
    trace.push(event);
    onStage?.(event);
  };

  /* ── 1. intent ─────────────────────────────────────────────────────── */
  const intentStart = performance.now();
  const intent = detectIntent(rawQuery);
  const intentBits = [
    intent.artist ? `artist="${intent.artist}"` : null,
    intent.title ? `title="${intent.title}"` : null,
    intent.lyricFragment ? 'lyric fragment' : null,
    intent.year ? `year=${intent.year}` : null,
    intent.versionHints.length > 0 ? intent.versionHints.join('/') : null,
  ].filter(Boolean);

  report({
    stage: 'PARSE QUERY',
    status: 'ok',
    detail: intentBits.length > 0 ? intentBits.join(' ') : `kind=${intent.kind}`,
    ms: performance.now() - intentStart,
  });

  /* ── 2. provider fan-out + semantic layer, all in parallel ─────────── */
  const primary = intent.searchQueries[0] ?? intent.raw;
  const followups = intent.searchQueries.slice(1, 3);

  const searchTasks: Array<Promise<ProviderRun>> = [];
  const skipped: MusicProvider[] = [];

  for (const provider of ALL_PROVIDERS) {
    if (!provider.isConfigured()) {
      skipped.push(provider);
      continue;
    }
    if (provider.id === 'youtube' && !cfg.youtube.inPipeline) {
      skipped.push(provider);
      continue;
    }

    searchTasks.push(runProvider(provider, primary, 25, signal));

    if (CHEAP_PROVIDERS.has(provider.id)) {
      for (const followup of followups) {
        searchTasks.push(runProvider(provider, followup, 12, signal));
      }
    }
  }

  const wantsAi = semanticProvider.isConfigured() && needsSemanticHelp(intent);
  const aiStart = performance.now();
  const aiTask: Promise<AiHypothesis[]> = wantsAi
    ? semanticProvider.interpret(intent.raw, { signal })
    : Promise.resolve([]);

  const [runs, hypotheses] = await Promise.all([
    Promise.all(searchTasks),
    aiTask,
  ]);

  /* Collapse the multiple queries per provider into one trace line each. */
  const perProvider = new Map<ProviderId, ProviderRun>();
  for (const run of runs) {
    const existing = perProvider.get(run.provider);
    if (!existing) {
      perProvider.set(run.provider, { ...run });
      continue;
    }
    existing.tracks = [...existing.tracks, ...run.tracks];
    existing.ms = Math.max(existing.ms, run.ms);
    existing.error = existing.error ?? run.error;
  }

  for (const provider of ALL_PROVIDERS) {
    const run = perProvider.get(provider.id);
    if (!run) {
      /*
       * Say why, accurately.
       *
       * YouTube is skipped at SEARCH time by design — a search.list costs 100
       * of a 10,000/day allowance, so it is spent at RESOLVE time on the one
       * track somebody actually plays. That is a different thing from the
       * allowance being gone, and the panel used to print the same line for
       * both, which made a healthy key look broken.
       */
      let reason: string;
      if (!provider.isConfigured()) {
        reason = 'no API key';
      } else if (provider.id === 'youtube') {
        const quota = youtubeQuotaState();
        reason = quota.exhausted
          ? 'daily quota spent — resets midnight PT'
          : 'not searched — quota spent at resolve time';
      } else {
        reason = 'not configured';
      }
      report({ stage: `SEARCH ${provider.label}`, status: 'skip', detail: reason });
      continue;
    }
    report({
      stage: `SEARCH ${provider.label}`,
      status: statusForError(run.error),
      detail: run.error
        ? detailForError(run.error)
        : `${run.tracks.length} result${run.tracks.length === 1 ? '' : 's'}`,
      ms: run.ms,
    });
  }
  void skipped;

  if (wantsAi) {
    report({
      stage: 'SEMANTIC INTENT',
      status: hypotheses.length > 0 ? 'ok' : 'warn',
      detail:
        hypotheses.length > 0
          ? hypotheses
              .slice(0, 2)
              .map((h) => [h.artist, h.title].filter(Boolean).join(' - '))
              .join(' | ')
          : 'no confident hypothesis',
      ms: performance.now() - aiStart,
    });
  } else if (semanticProvider.isConfigured()) {
    report({ stage: 'SEMANTIC INTENT', status: 'skip', detail: 'query already precise' });
  } else {
    report({ stage: 'SEMANTIC INTENT', status: 'skip', detail: 'no AI key configured' });
  }

  /* ── 3. follow-up searches driven by the hypotheses ────────────────── */
  const hypothesisRuns: ProviderRun[] = [];
  if (hypotheses.length > 0) {
    const followupStart = performance.now();
    const queries = hypotheses
      .slice(0, 2)
      .map((h) => [h.artist, h.title].filter(Boolean).join(' ').trim())
      .filter((q) => q.length > 1);

    const tasks: Array<Promise<ProviderRun>> = [];
    for (const query of queries) {
      for (const provider of ALL_PROVIDERS) {
        if (!provider.isConfigured()) continue;
        if (provider.id === 'youtube') continue; // never spend quota on a guess
        tasks.push(runProvider(provider, query, 10, signal));
      }
    }
    hypothesisRuns.push(...(await Promise.all(tasks)));

    const found = hypothesisRuns.reduce((sum, r) => sum + r.tracks.length, 0);
    report({
      stage: 'VERIFY HYPOTHESES',
      status: found > 0 ? 'ok' : 'warn',
      detail: found > 0 ? `${found} corroborating results` : 'no catalogue support',
      ms: performance.now() - followupStart,
    });
  }

  /* ── 4. aggregate ──────────────────────────────────────────────────── */
  const aggStart = performance.now();
  const groups = [
    ...[...perProvider.values()].map((r) => r.tracks),
    ...hypothesisRuns.map((r) => r.tracks),
  ];
  const totalRaw = groups.reduce((sum, g) => sum + g.length, 0);
  const pool = prefilter(aggregate(groups));

  report({
    stage: 'AGGREGATE',
    status: pool.length > 0 ? 'ok' : 'fail',
    detail: `${totalRaw} rows -> ${pool.length} unique`,
    ms: performance.now() - aggStart,
  });

  const providersQueried = perProvider.size;

  if (pool.length === 0) {
    report({ stage: 'RANK', status: 'fail', detail: 'nothing to rank' });
    return {
      query: rawQuery,
      intent,
      candidates: [],
      best: null,
      confidence: { value: 0, level: 'low', margin: 0, autoSelect: false },
      trace,
      ai: hypotheses,
      tookMs: performance.now() - startedAt,
    };
  }

  /* ── 5. lyric verification (fragment queries only) ─────────────────── */
  const lyricMatches = new Map<string, number>();
  if (intent.lyricFragment) {
    const lyricStart = performance.now();

    // Rank once without lyric data to pick a shortlist worth verifying.
    const preliminary = rankCandidates(pool, {
      intent,
      hypotheses,
      lyricMatches,
      providersQueried,
    });
    const shortlist = preliminary.slice(0, 6).map((c) => c.track);

    const checks = await Promise.all(
      shortlist.map(async (track) => {
        const lyrics = await lrclibProvider.lyricsFor(track.artist, track.baseTitle, {
          signal,
        });
        if (!lyrics) return { id: track.id, score: 0 };
        return {
          id: track.id,
          score: lyricFragmentMatch(intent.lyricFragment ?? '', lyrics),
        };
      }),
    );

    let confirmed = 0;
    for (const check of checks) {
      if (check.score > 0) {
        lyricMatches.set(check.id, check.score);
        confirmed += 1;
      }
    }

    report({
      stage: 'VERIFY LYRICS',
      status: confirmed > 0 ? 'ok' : 'warn',
      detail:
        confirmed > 0
          ? `${confirmed}/${shortlist.length} contain the fragment`
          : 'fragment not found in shortlist',
      ms: performance.now() - lyricStart,
    });
  }

  /* ── 6. rank ───────────────────────────────────────────────────────── */
  const rankStart = performance.now();
  const ranked = rankCandidates(pool, {
    intent,
    hypotheses,
    lyricMatches,
    providersQueried,
  });
  // A lyric query is only "identified" if the real lyrics confirmed it AND the
  // semantic layer agreed, or the lyric match is unambiguous. Otherwise we show
  // a best guess and let the user decide.
  const lyricUnconfirmed =
    Boolean(intent.lyricFragment) && hypotheses.length === 0 && lyricMatches.size !== 1;
  const confidence = computeConfidence(ranked, {
    uncorroboratedLyric: lyricUnconfirmed,
  });
  report({
    stage: 'RANK CANDIDATES',
    status: 'ok',
    detail: `${ranked.length} scored`,
    ms: performance.now() - rankStart,
  });

  const candidates = ranked.slice(0, limit);
  const best = candidates[0] ?? null;

  /* ── 7. resolve playback for the winner ────────────────────────────── */
  if (best && resolvePlayback) {
    const resolveStart = performance.now();
    const resolved = await attachPlayback(best.track, signal);
    report({
      stage: 'RESOLVE SOURCE',
      status: resolved.length > 0 ? 'ok' : 'warn',
      detail:
        resolved.length > 0
          ? resolved.join(' + ')
          : 'no full source found — preview or links only',
      ms: performance.now() - resolveStart,
    });
  }

  report({
    stage: 'BEST MATCH',
    status: best ? (confidence.level === 'low' ? 'warn' : 'ok') : 'fail',
    detail: best
      ? `${best.track.artist} - ${best.track.baseTitle} @ ${Math.round(
          confidence.value * 100,
        )}%${confidence.autoSelect ? '' : ' (confirm below)'}`
      : 'none',
  });

  return {
    query: rawQuery,
    intent,
    candidates,
    best,
    confidence,
    trace,
    ai: hypotheses,
    tookMs: performance.now() - startedAt,
  };
}

/**
 * Give a track everything it needs to actually play. Mutates in place (the
 * object is freshly built per request) and returns the labels of the sources
 * that were attached, for the trace log.
 */
export async function attachPlayback(
  track: Track,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const attached: string[] = [];

  /*
   * Full-length playback, best source first.
   *
   * 1. YouTube Data API — widest coverage, but needs a key and burns 100 quota
   *    units per search.
   * 2. Wikidata — no key at all. The IFrame player only needs a video id, and
   *    Wikidata publishes verified official ids as CC0 open data. This is what
   *    makes full songs work out of the box.
   * 3. Whatever 30-second preview the catalogues already gave us.
   */
  const [openData, spotify] = await Promise.all([
    // Wikidata FIRST. It is free and unlimited, whereas every YouTube
    // search.list costs 100 of a 10,000/day quota — about 100 songs before the
    // whole room silently drops to 30-second previews for the rest of the day.
    // Its ids were briefly written off as unplayable, but that was the
    // 127.0.0.1 origin bug: on localhost all of them play.
    wikidataResolver.resolve(track, { signal }).catch(() => null),
    spotifyResolver.isConfigured()
      ? spotifyResolver.resolve(track, { signal }).catch(() => null)
      : Promise.resolve(null),
  ]);

  let youtube = openData;
  let viaOpenData = youtube !== null;

  // Only spend quota when the free route came up empty — typically obscure or
  // very recent tracks that Wikidata has no P1651 statement for.
  if (!youtube && youtubeResolver.isConfigured()) {
    youtube = await youtubeResolver.resolve(track, { signal }).catch(() => null);
    viaOpenData = false;
  }

  if (youtube && !track.playback.some((p) => p.kind === 'youtube')) {
    track.playback.push(youtube);
    attached.push(viaOpenData ? 'YOUTUBE (open data)' : 'YOUTUBE');

    // Carry the runners-up so a blocked top pick does not drop the listener all
    // the way to a 30-second preview.
    for (const alternate of alternateYouTubeOptions(track).slice(0, 2)) {
      if (!track.playback.some((p) => p.kind === 'youtube' && p.id === alternate.id)) {
        track.playback.push(alternate);
      }
    }
  }
  if (spotify && !track.playback.some((p) => p.kind === 'spotify')) {
    track.playback.push(spotify);
    attached.push('SPOTIFY');
  }
  if (track.playback.some((p) => p.kind === 'preview')) attached.push('PREVIEW');

  // Best options first: full playback before previews.
  track.playback.sort((a, b) => Number(b.full) - Number(a.full));

  return attached;
}
