/**
 * Unit tests for the text layer — normalisation, title parsing and similarity.
 *
 * These are the functions the ranker's correctness rests on, and they are pure,
 * so they get real assertions rather than snapshots.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canonicalKey,
  detectVersionTags,
  foldDiacritics,
  looksLikeCoverAct,
  normalizeText,
  parseTitle,
  phoneticKey,
  splitArtistTitle,
  splitArtists,
} from '@/lib/text/normalize';
import {
  coverage,
  diceCoefficient,
  editDistance,
  jaroWinkler,
  similarity,
  tokenContainment,
  tokenSetRatio,
} from '@/lib/text/similarity';

describe('normalizeText', () => {
  it('folds diacritics and flattens punctuation', () => {
    assert.equal(foldDiacritics('Beyoncé'), 'Beyonce');
    assert.equal(normalizeText('AC/DC - T.N.T.'), 'ac dc t n t');
    assert.equal(normalizeText('Sigur Rós – Hoppípolla'), 'sigur ros hoppipolla');
  });

  it('expands ampersands and drops apostrophes', () => {
    assert.equal(normalizeText("Guns N' Roses"), 'guns n roses');
    assert.equal(normalizeText('Simon & Garfunkel'), 'simon and garfunkel');
  });
});

describe('parseTitle', () => {
  it('strips a trailing remaster clause', () => {
    const parsed = parseTitle('Bohemian Rhapsody - Remastered 2011');
    assert.equal(parsed.baseTitle, 'Bohemian Rhapsody');
    assert.ok(parsed.versionTags.includes('remaster'));
  });

  it('strips platform noise from video titles', () => {
    const parsed = parseTitle('Blinding Lights (Official Video)');
    assert.equal(parsed.baseTitle, 'Blinding Lights');
    assert.equal(parsed.versionTags.length, 0);
  });

  it('extracts featured artists', () => {
    const parsed = parseTitle('Levitating (feat. DaBaby)');
    assert.equal(parsed.baseTitle, 'Levitating');
    assert.equal(parsed.featured, 'DaBaby');
  });

  it('recognises live recordings with long venue clauses', () => {
    const parsed = parseTitle('Bohemian Rhapsody (Live At Wembley Stadium / July 1986)');
    assert.equal(parsed.baseTitle, 'Bohemian Rhapsody');
    assert.ok(parsed.versionTags.includes('live'));
  });

  it('keeps a plain title untouched', () => {
    assert.equal(parseTitle('bad guy').baseTitle, 'bad guy');
  });
});

describe('canonicalKey', () => {
  it('matches the same song across providers', () => {
    assert.equal(
      canonicalKey('The Weeknd', 'Blinding Lights'),
      canonicalKey('the weeknd', 'blinding lights'),
    );
  });

  it('keeps a remix separate from the studio original', () => {
    // Regression: without the version discriminator these collided, and the
    // studio recording vanished from results by absorbing the remix's tags.
    assert.notEqual(
      canonicalKey('The Weeknd', 'Blinding Lights', []),
      canonicalKey('The Weeknd', 'Blinding Lights', ['remix']),
    );
  });
});

describe('detectVersionTags', () => {
  it('finds the tags that matter for ranking', () => {
    assert.deepEqual(detectVersionTags('Take On Me (Live at Oslo)'), ['live']);
    assert.ok(detectVersionTags('Song (Karaoke Version)').includes('karaoke'));
    assert.ok(detectVersionTags('Song - Acoustic').includes('acoustic'));
    assert.deepEqual(detectVersionTags('Come Together'), []);
  });
});

describe('looksLikeCoverAct', () => {
  it('flags catalogue-filler acts', () => {
    assert.equal(looksLikeCoverAct('Vitamin String Quartet'), true);
    assert.equal(looksLikeCoverAct('Bossa Nova Covers'), true);
    assert.equal(looksLikeCoverAct('Karaoke Kings'), true);
    assert.equal(looksLikeCoverAct('Rockabye Baby!'), true);
  });

  it('does not flag legitimate artists', () => {
    assert.equal(looksLikeCoverAct('The Weeknd'), false);
    assert.equal(looksLikeCoverAct('Nirvana'), false);
    assert.equal(looksLikeCoverAct('Kronos Quartet'), false);
    // Word boundaries matter: "Discovery" must not trip the "cover" pattern.
    assert.equal(looksLikeCoverAct('Discovery'), false);
    assert.equal(looksLikeCoverAct('The Cooltrane Quartet'), false);
  });
});

describe('splitArtists / splitArtistTitle', () => {
  it('splits collaborations', () => {
    assert.deepEqual(splitArtists('Calvin Harris & Dua Lipa'), ['Calvin Harris', 'Dua Lipa']);
    assert.deepEqual(splitArtists('Eminem feat. Rihanna'), ['Eminem', 'Rihanna']);
  });

  it('reads "Artist - Title" and "Title by Artist"', () => {
    assert.deepEqual(splitArtistTitle('Queen - Bohemian Rhapsody'), {
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
    assert.deepEqual(splitArtistTitle('Bohemian Rhapsody by Queen'), {
      artist: 'Queen',
      title: 'Bohemian Rhapsody',
    });
  });

  it('returns undefined when there is no trustworthy separator', () => {
    assert.equal(splitArtistTitle('blinding lights'), undefined);
  });
});

describe('similarity metrics', () => {
  it('editDistance counts transpositions as one edit', () => {
    assert.equal(editDistance('rapsody', 'rhapsody'), 1);
    assert.equal(editDistance('teh', 'the'), 1);
    assert.equal(editDistance('same', 'same'), 0);
  });

  it('jaroWinkler rewards shared prefixes', () => {
    assert.ok(jaroWinkler('blinding light', 'blinding lights') > 0.97);
    assert.ok(jaroWinkler('nirvana', 'metallica') < 0.6);
  });

  it('diceCoefficient tolerates scrambled letters', () => {
    assert.ok(diceCoefficient('shpae of you', 'shape of you') > 0.7);
  });

  it('tokenSetRatio ignores extra words', () => {
    assert.ok(tokenSetRatio('queen bohemian rhapsody', 'bohemian rhapsody') > 0.95);
  });

  it('tokenContainment survives one typo per token', () => {
    assert.ok(tokenContainment('stariway to heaven', 'Stairway to Heaven') > 0.85);
  });

  it('similarity handles the real misspellings people type', () => {
    const pairs: Array<[string, string, number]> = [
      ['bohemian rapsody', 'Bohemian Rhapsody', 0.9],
      ['smells like teen sprit', 'Smells Like Teen Spirit', 0.9],
      ['stariway to heaven', 'Stairway to Heaven', 0.88],
      ['blinding light', 'Blinding Lights', 0.93],
      ['harder better', 'Harder, Better, Faster, Stronger', 0.55],
    ];
    for (const [a, b, floor] of pairs) {
      const score = similarity(a, b);
      assert.ok(score >= floor, `similarity("${a}","${b}") = ${score.toFixed(3)} < ${floor}`);
    }
  });

  it('similarity separates different songs', () => {
    assert.ok(similarity('blinding lights', 'northern lights') < 0.8);
    assert.ok(similarity('bad guy', 'bad romance') < 0.8);
  });

  it('coverage rewards a query contained in a longer title', () => {
    assert.ok(coverage('harder better', 'Harder, Better, Faster, Stronger') > 0.9);
  });
});

describe('phoneticKey', () => {
  it('collapses sounds-alike spellings', () => {
    assert.equal(phoneticKey('rhapsody'), phoneticKey('rapsody'));
    assert.equal(phoneticKey('phone'), phoneticKey('fone'));
  });
});
