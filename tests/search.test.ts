/**
 * Unit tests for the search brain: intent detection, ranking, confidence and
 * the command grammar. No network — synthetic candidates only, so these assert
 * the *logic* rather than whatever the catalogues happen to return today.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectIntent, needsSemanticHelp } from '@/lib/search/intent';
import { computeConfidence, rankCandidates } from '@/lib/search/score';
import { aggregate, prefilter } from '@/lib/search/aggregate';
import { parseCommand, parseTimecode } from '@/lib/commands';
import { makeTrack } from '@/services/track';
import type { ProviderId, Track, VersionTag } from '@/types';

/* ─────────────────────────────  helpers  ──────────────────────────────── */

function track(
  artist: string,
  title: string,
  options: {
    provider?: ProviderId;
    rank?: number;
    popularity?: number;
    durationMs?: number;
    album?: string;
    year?: number;
  } = {},
): Track {
  const {
    provider = 'deezer',
    rank = 0,
    popularity,
    durationMs = 200_000,
    album,
    year,
  } = options;
  return makeTrack({
    title,
    artist,
    durationMs,
    releaseYear: year,
    album: album ? { name: album } : undefined,
    source: {
      provider,
      id: `${artist}-${title}`,
      url: 'https://example.invalid',
      rank,
      popularity,
    },
  });
}

const EMPTY_LYRICS = new Map<string, number>();

function rank(query: string, tracks: Track[], providersQueried = 2) {
  return rankCandidates(tracks, {
    intent: detectIntent(query),
    hypotheses: [],
    lyricMatches: EMPTY_LYRICS,
    providersQueried,
  });
}

/* ────────────────────────────────  intent  ────────────────────────────── */

describe('detectIntent', () => {
  it('reads a plain title', () => {
    const intent = detectIntent('blinding lights');
    assert.equal(intent.kind, 'title');
    assert.equal(intent.title, 'blinding lights');
    assert.equal(intent.artist, undefined);
  });

  it('reads "title by artist"', () => {
    const intent = detectIntent('bohemian rhapsody by queen');
    assert.equal(intent.artist, 'queen');
    assert.equal(intent.title, 'bohemian rhapsody');
    assert.equal(intent.kind, 'artist-title');
  });

  it('reads the possessive form "that <artist> song"', () => {
    const intent = detectIntent('that weeknd song that goes like i said ooh');
    assert.equal(intent.artist, 'weeknd');
    assert.equal(intent.kind, 'lyric');
    assert.ok(intent.lyricFragment?.includes('i said ooh'));
  });

  it('extracts a lyric fragment after a marker', () => {
    const intent = detectIntent('the song that goes im blinded by the lights');
    assert.equal(intent.kind, 'lyric');
    assert.equal(intent.lyricFragment, 'im blinded by the lights');
  });

  it('extracts a year without leaving it in the title', () => {
    const intent = detectIntent('take on me a-ha 1985');
    assert.equal(intent.year, 1985);
    assert.ok(!intent.title?.includes('1985'));
  });

  it('detects version hints and removes them from the title', () => {
    const intent = detectIntent('bohemian rhapsody live');
    assert.deepEqual(intent.versionHints, ['live' as VersionTag]);
    // Leaving "live" in the title would depress similarity against every track.
    assert.equal(intent.title, 'bohemian rhapsody');
  });

  it('strips conversational filler', () => {
    const intent = detectIntent('play blinding lights');
    assert.ok(!intent.normalized.startsWith('play'));
  });

  it('always produces at least one provider query', () => {
    for (const q of ['x', 'nirvana', 'that song from the advert', '???']) {
      assert.ok(detectIntent(q).searchQueries.length > 0, `no queries for "${q}"`);
    }
  });

  it('only asks for AI help on genuinely vague input', () => {
    assert.equal(needsSemanticHelp(detectIntent('billie eilish bad guy')), false);
    assert.equal(
      needsSemanticHelp(detectIntent('that song from stranger things with kate bush')),
      true,
    );
  });
});

/* ────────────────────────────────  ranking  ───────────────────────────── */

describe('rankCandidates', () => {
  it('prefers the popular original over a same-titled unknown', () => {
    // The real failure this guards against: iTunes ranks a soundalike first.
    const results = rank('blinding lights', [
      track('Teddy Swims', 'Blinding Lights', { rank: 0, popularity: 0.1 }),
      track('The Weeknd', 'Blinding Lights', { rank: 4, popularity: 0.96 }),
    ]);
    assert.equal(results[0]?.track.artist, 'The Weeknd');
  });

  it('prefers the studio version when no version was requested', () => {
    const results = rank('blinding lights', [
      track('The Weeknd', 'Blinding Lights (Major Lazer Remix)', { popularity: 0.9 }),
      track('The Weeknd', 'Blinding Lights', { popularity: 0.9 }),
    ]);
    assert.equal(results[0]?.track.versionTags.length, 0);
  });

  it('prefers the live version when one was requested', () => {
    const results = rank('bohemian rhapsody live', [
      track('Queen', 'Bohemian Rhapsody', { popularity: 0.95 }),
      track('Queen', 'Bohemian Rhapsody (Live at Wembley)', { popularity: 0.8 }),
    ]);
    assert.ok(results[0]?.track.versionTags.includes('live'));
  });

  it('buries karaoke and tribute versions', () => {
    const results = rank('smells like teen spirit', [
      track('Karaoke Kings', 'Smells Like Teen Spirit (Karaoke Version)', {
        popularity: 0.7,
      }),
      track('Nirvana', 'Smells Like Teen Spirit', { popularity: 0.95 }),
    ]);
    assert.equal(results[0]?.track.artist, 'Nirvana');
    assert.ok((results[1]?.score ?? 1) < 0.5, 'karaoke should score far below');
  });

  it('uses an artist named anywhere in the query', () => {
    const results = rank('queen bohemian rapsody', [
      track('Panic! At The Disco', 'Bohemian Rhapsody', { popularity: 0.8 }),
      track('Queen', 'Bohemian Rhapsody', { popularity: 0.8 }),
    ]);
    assert.equal(results[0]?.track.artist, 'Queen');
  });

  it('rewards agreement between independent catalogues', () => {
    const both = aggregate([
      [track('Nirvana', 'Lithium', { provider: 'itunes', popularity: 0.8 })],
      [track('Nirvana', 'Lithium', { provider: 'deezer', popularity: 0.8 })],
    ]);
    const one = [track('Someone Else', 'Lithium', { provider: 'itunes', popularity: 0.8 })];
    const results = rank('lithium', [...both, ...one]);
    assert.equal(results[0]?.track.artist, 'Nirvana');
  });

  it('respects a year hint', () => {
    const results = rank('take on me 1985', [
      track('a-ha', 'Take On Me', { popularity: 0.8, year: 2015 }),
      track('a-ha', 'Take On Me', { popularity: 0.8, year: 1985 }),
    ]);
    assert.equal(results[0]?.track.releaseYear, 1985);
  });

  it('is deterministic', () => {
    const input = [
      track('A', 'Song One', { popularity: 0.5 }),
      track('B', 'Song One', { popularity: 0.5 }),
    ];
    assert.equal(rank('song one', input)[0]?.track.id, rank('song one', input)[0]?.track.id);
  });
});

/* ───────────────────────────────  confidence  ─────────────────────────── */

describe('computeConfidence', () => {
  it('is high for a clear winner', () => {
    const results = rank('billie eilish bad guy', [
      track('Billie Eilish', 'bad guy', { popularity: 0.97 }),
      track('Some Coverband', 'Bad Guy', { popularity: 0.05 }),
    ]);
    const confidence = computeConfidence(results);
    assert.ok(confidence.value > 0.8, `expected >0.8, got ${confidence.value.toFixed(2)}`);
    assert.equal(confidence.autoSelect, true);
  });

  it('refuses to auto-select when two candidates are neck and neck', () => {
    const results = rank('lights', [
      track('Artist One', 'Lights', { popularity: 0.7 }),
      track('Artist Two', 'Lights', { popularity: 0.7 }),
    ]);
    const confidence = computeConfidence(results);
    assert.ok(confidence.margin < 0.06);
    assert.equal(confidence.autoSelect, false, 'ambiguity must reach the DID YOU MEAN screen');
  });

  it('reports zero for an empty result set', () => {
    const confidence = computeConfidence([]);
    assert.equal(confidence.value, 0);
    assert.equal(confidence.autoSelect, false);
  });
});

/* ──────────────────────────────  aggregation  ─────────────────────────── */

describe('aggregate / prefilter', () => {
  it('merges the same song from two providers into one row', () => {
    const merged = aggregate([
      [track('The Weeknd', 'Blinding Lights', { provider: 'itunes' })],
      [track('The Weeknd', 'Blinding Lights', { provider: 'deezer' })],
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.sources.length, 2);
  });

  it('keeps a remix distinct from the original', () => {
    const merged = aggregate([
      [
        track('The Weeknd', 'Blinding Lights', { provider: 'itunes' }),
        track('The Weeknd', 'Blinding Lights (Remix)', { provider: 'itunes' }),
      ],
    ]);
    assert.equal(merged.length, 2);
  });

  it('drops sub-25s interludes', () => {
    const kept = prefilter([
      track('Artist', 'Intro', { durationMs: 12_000 }),
      track('Artist', 'Real Song', { durationMs: 200_000 }),
    ]);
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.baseTitle, 'Real Song');
  });
});

/* ────────────────────────────────  commands  ──────────────────────────── */

describe('parseCommand', () => {
  it('parses the transport verbs', () => {
    assert.deepEqual(parseCommand('pause'), { kind: 'pause' });
    assert.deepEqual(parseCommand('next'), { kind: 'next' });
    assert.deepEqual(parseCommand('play 3'), { kind: 'play', index: 2 });
    assert.deepEqual(parseCommand('vol 40'), { kind: 'volume', value: 0.4 });
    assert.deepEqual(parseCommand('queue add 2'), { kind: 'queue-add', index: 1 });
  });

  it('accepts a leading colon from the prompt', () => {
    assert.deepEqual(parseCommand(': pause'), { kind: 'pause' });
  });

  it('treats unknown input as a search', () => {
    assert.deepEqual(parseCommand('blinding lights'), {
      kind: 'search',
      query: 'blinding lights',
    });
    // "play <words>" means "find this and play it".
    assert.deepEqual(parseCommand('play blinding lights'), {
      kind: 'search',
      query: 'blinding lights',
    });
  });

  it('rejects out-of-range arguments', () => {
    assert.equal(parseCommand('vol 900').kind, 'error');
    assert.equal(parseCommand('seek banana').kind, 'error');
    assert.equal(parseCommand('theme neon').kind, 'error');
  });

  it('parses timecodes', () => {
    assert.equal(parseTimecode('2:14'), 134);
    assert.equal(parseTimecode('90'), 90);
    assert.equal(parseTimecode('nope'), null);
  });
});
