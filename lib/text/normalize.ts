/**
 * Text normalisation for music metadata.
 *
 * Real-world track titles are hostile: "Bohemian Rhapsody - Remastered 2011",
 * "Blinding Lights (Official Video)", "Levitating (feat. DaBaby)". Everything
 * downstream compares *normalised* strings, so this module is where the mess
 * gets tamed.
 */

import type { VersionTag } from '@/types';

// Unicode combining diacritical marks, U+0300..U+036F.
const COMBINING_MARKS = new RegExp('[\\u0300-\\u036f]', 'g');

/** "Beyoncé" -> "Beyonce" */
export function foldDiacritics(input: string): string {
  return input.normalize('NFD').replace(COMBINING_MARKS, '');
}

/**
 * Canonical comparison form: lowercase, ASCII-folded, punctuation flattened.
 * "AC/DC - T.N.T." -> "ac dc t n t"
 */
export function normalizeText(input: string): string {
  return foldDiacritics(input.toLowerCase())
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/&/g, ' and ')
    .replace(/\+/g, ' and ')
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalised whitespace-delimited tokens, empties removed. */
export function tokenize(input: string): string[] {
  const n = normalizeText(input);
  return n.length === 0 ? [] : n.split(' ');
}

/** Words that carry ~no discriminative signal in a music query. */
export const STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'of', 'and', 'or', 'to', 'in', 'on', 'at', 'is', 'it',
  'that', 'this', 'with', 'for', 'by', 'from', 'song', 'songs', 'track',
  'music', 'play', 'listen',
]);

export function contentTokens(input: string): string[] {
  return tokenize(input).filter((t) => !STOPWORDS.has(t));
}

/* ─────────────────────────  version / edition tags  ───────────────────── */

const VERSION_PATTERNS: ReadonlyArray<readonly [VersionTag, RegExp]> = [
  ['karaoke', /\b(karaoke|sing[\s-]?along|made popular by|in the style of|backing version)\b/],
  ['tribute', /\b(tribute|as made famous by|performed by the)\b/],
  ['cover', /\b(cover|covered by|cover version)\b/],
  ['live', /\b(live|unplugged at|live at|live from|live in|en vivo|concert)\b/],
  // A bare "Mix" in a title is reliably a non-canonical version; "mixtape"
  // and similar are protected by the word boundary.
  ['remix', /\b(remix|rmx|bootleg|flip|rework|mix)\b/],
  ['acoustic', /\bacoustic\b/],
  ['instrumental', /\b(instrumental|backing track|no vocals)\b/],
  ['demo', /\bdemo\b/],
  ['radio-edit', /\bradio\s?(edit|version|mix)\b/],
  ['extended', /\b(extended|long version|12\s?inch)\b/],
  ['remaster', /\b(remaster|remastered)\b/],
  ['sped-up', /\b(sped\s?up|speed\s?up|nightcore)\b/],
  ['slowed', /\b(slowed|reverb version|slowed down)\b/],
  ['unplugged', /\bunplugged\b/],
  ['orchestral', /\b(orchestral|symphonic|philharmonic)\b/],
  ['edit', /\b(short version|single edit)\b/],
];

/** Every version tag implied by a piece of text. */
export function detectVersionTags(text: string): VersionTag[] {
  const n = normalizeText(text);
  const found: VersionTag[] = [];
  for (const [tag, re] of VERSION_PATTERNS) {
    if (re.test(n) && !found.includes(tag)) found.push(tag);
  }
  return found;
}

/**
 * Tags that make a recording a DIFFERENT thing to listen to, and therefore a
 * separate candidate. Note what is absent: remaster, radio-edit, extended and
 * edit are all the same performance, so folding them into the original keeps
 * one strong candidate instead of two mutually-cannibalising ones.
 */
export const IDENTITY_TAGS: ReadonlySet<VersionTag> = new Set<VersionTag>([
  'karaoke', 'tribute', 'cover', 'instrumental', 'live', 'remix', 'demo',
  'sped-up', 'slowed', 'acoustic', 'unplugged', 'orchestral',
]);

/** Tags that mean "this is NOT the canonical studio recording". */
export const DERIVATIVE_TAGS: ReadonlySet<VersionTag> = new Set<VersionTag>([
  'karaoke', 'tribute', 'cover', 'instrumental', 'live', 'remix',
  'sped-up', 'slowed', 'demo',
]);

/* ────────────────────────────  title cleaning  ─────────────────────────── */

/** Junk that video platforms and stores staple onto titles. */
const TITLE_NOISE = [
  /\((?:official\s+)?(?:music\s+)?(?:video|audio|lyric[s]?|visuali[sz]er|version)\)/gi,
  /\[(?:official\s+)?(?:music\s+)?(?:video|audio|lyric[s]?|visuali[sz]er)\]/gi,
  /\((?:official|hd|hq|4k|8k|full\s+hd|explicit|clean|remastered?\s*\d{0,4})\)/gi,
  /\[(?:official|hd|hq|4k|8k|explicit|clean|free\s+download)\]/gi,
  /\|\s*official.*$/gi,
  /\bofficial\s+(?:music\s+)?video\b/gi,
  /\bofficial\s+audio\b/gi,
  /\blyric[s]?\s+video\b/gi,
  /\b(?:hd|hq|4k)\b\s*$/gi,
  /\bwith\s+lyrics\b/gi,
  /\s*-\s*topic\s*$/gi,
];

/** Featured-artist clause: "(feat. X)", "ft. X", "featuring X". */
const FEATURE_RE =
  /[([\-–—]*\s*\b(?:feat|ft|featuring|con|avec)\b\.?\s+([^)\]]+?)\s*[)\]]?\s*$/i;
const FEATURE_INLINE_RE = /\(\s*(?:feat|ft|featuring)\b\.?\s*([^)]+)\)/i;

export interface ParsedTitle {
  /** The title with noise, version clauses and features removed. */
  baseTitle: string;
  /** The original title with only platform junk removed. */
  cleanTitle: string;
  versionTags: VersionTag[];
  featured?: string;
}

/**
 * Split a raw title into its canonical core plus the modifiers around it.
 * "Bohemian Rhapsody - Remastered 2011" -> base "Bohemian Rhapsody", ['remaster']
 */
export function parseTitle(rawTitle: string): ParsedTitle {
  let working = rawTitle.trim();
  for (const re of TITLE_NOISE) working = working.replace(re, ' ');
  working = working.replace(/\s{2,}/g, ' ').trim();
  const cleanTitle = working.replace(/\s*[-–—|]\s*$/, '').trim();

  let featured: string | undefined;
  const inline = FEATURE_INLINE_RE.exec(working);
  if (inline?.[1]) {
    featured = inline[1].trim();
    working = working.replace(FEATURE_INLINE_RE, ' ');
  } else {
    const trailing = FEATURE_RE.exec(working);
    if (trailing?.[1]) {
      featured = trailing[1].trim();
      working = working.replace(FEATURE_RE, ' ');
    }
  }

  const versionTags = detectVersionTags(rawTitle);

  // Strip any trailing "( ... )" / "[ ... ]" / "- ..." clause that is purely a
  // version marker, so that the base title is the bare song name.
  let base = working;
  for (let pass = 0; pass < 3; pass += 1) {
    const clause =
      /\s*[([]([^)\]]*)[)\]]\s*$/.exec(base) ?? /\s+[-–—]\s+([^-–—]+)$/.exec(base);
    if (!clause?.[1]) break;
    const inner = clause[1];
    if (detectVersionTags(inner).length === 0 && !/^\d{4}$/.test(inner.trim())) break;
    base = base.slice(0, clause.index).trim();
  }

  base = base.replace(/\s*[-–—|(,[]\s*$/, '').replace(/\s{2,}/g, ' ').trim();
  if (base.length === 0) base = cleanTitle;

  return { baseTitle: base, cleanTitle, versionTags, featured };
}

/* ───────────────────────────  artist handling  ─────────────────────────── */

// The trailing dot must come AFTER the word boundary: "feat." has no boundary
// between "." and the following space, so `\bfeat\.?\b` matches only "feat"
// and leaves the period stranded on the next artist.
const ARTIST_SPLIT_RE =
  /\s*(?:,|&|\+|\/|;|\bfeat\b\.?|\bft\b\.?|\bfeaturing\b|\bwith\b|\bx\b|\bvs\b\.?)\s*/i;

/** "Calvin Harris & Dua Lipa" -> ["Calvin Harris", "Dua Lipa"] */
export function splitArtists(raw: string): string[] {
  return raw
    .split(ARTIST_SPLIT_RE)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Try to read "Artist - Title" or "Title by Artist" out of one string.
 * Returns undefined when the text has no separator we trust.
 */
export function splitArtistTitle(
  text: string,
): { artist: string; title: string } | undefined {
  const byMatch = /^(.*?)\s+\bby\b\s+(.+)$/i.exec(text.trim());
  if (byMatch?.[1] && byMatch[2] && byMatch[1].trim().length > 1) {
    return { title: byMatch[1].trim(), artist: byMatch[2].trim() };
  }

  const dash = /^(.{2,60}?)\s+[-–—]\s+(.{1,80})$/.exec(text.trim());
  if (dash?.[1] && dash[2]) {
    return { artist: dash[1].trim(), title: dash[2].trim() };
  }

  return undefined;
}

/**
 * Stable identity for de-duplicating the same song across providers.
 *
 * Version tags are part of the key on purpose: "Blinding Lights" and
 * "Blinding Lights (Major Lazer Remix)" share an artist and a base title, and
 * without this discriminator they would merge — the studio original would
 * silently inherit the remix's tags and disappear from the results.
 */
export function canonicalKey(
  artist: string,
  baseTitle: string,
  versionTags: readonly string[] = [],
): string {
  const a = contentTokens(artist).slice(0, 4).join(' ');
  const t = contentTokens(baseTitle).join(' ');
  const v = [...versionTags]
    .filter((tag) => IDENTITY_TAGS.has(tag as VersionTag))
    .sort()
    .join('+');
  return v.length > 0 ? `${a}::${t}::${v}` : `${a}::${t}`;
}

/**
 * Catalogue-filler acts: karaoke mills, tribute bands and cover-factory labels
 * whose track titles look completely clean. Deliberately narrow — popularity
 * does most of this work, this only catches the unambiguous ones.
 */
const COVER_ACT_RE = new RegExp(
  [
    '\\bkaraoke\\b',
    '\\btribute\\b',
    '\\bas made famous by\\b',
    '\\bcover (?:band|version)\\b',
    '\\bcovers$',
    '\\bstring quartet\\b',
    '\\bpiano tribute\\b',
    '\\b8[\\s-]?bit\\b',
    '\\blullaby rendition',
    '\\brockabye baby\\b',
    '\\bbacking tracks?\\b',
  ].join('|'),
  'i',
);

export function looksLikeCoverAct(artist: string): boolean {
  return COVER_ACT_RE.test(artist);
}

/* ──────────────────────────  phonetic matching  ────────────────────────── */

/**
 * A compact metaphone-flavoured key. Not a full Double Metaphone — just enough
 * to make "rapsody"/"rhapsody" and "cure"/"kure" collide, which is the class of
 * mistake people actually make when typing song names from memory.
 */
export function phoneticKey(word: string): string {
  let w = normalizeText(word).replace(/\s+/g, '');
  if (w.length === 0) return '';

  w = w
    .replace(/^(kn|gn|pn|ae|wr)/, (m) => (m === 'ae' ? 'e' : m[1] ?? ''))
    .replace(/^x/, 's')
    .replace(/^wh/, 'w')
    .replace(/mb$/, 'm');

  w = w
    .replace(/ough/g, 'f')
    .replace(/augh/g, 'f')
    .replace(/ph/g, 'f')
    .replace(/rh/g, 'r')
    .replace(/gh/g, 'g')
    .replace(/sch/g, 'sk')
    .replace(/[csz]h/g, 'x')
    .replace(/c([iey])/g, 's$1')
    .replace(/c/g, 'k')
    .replace(/q/g, 'k')
    .replace(/dg([iey])/g, 'j$1')
    .replace(/g([iey])/g, 'j$1')
    .replace(/[wy](?![aeiou])/g, '')
    .replace(/z/g, 's')
    .replace(/v/g, 'f')
    .replace(/(?<=.)[aeiou]+/g, '');

  w = w.replace(/(.)\1+/g, '$1');
  return w;
}

/** Phonetic key for a whole phrase, word by word. */
export function phoneticPhrase(text: string): string {
  return tokenize(text).map(phoneticKey).filter(Boolean).join(' ');
}

/* ──────────────────────────  display helpers  ──────────────────────────── */

/** Collapse whitespace and hard-trim for terminal rendering. */
export function tidy(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

/** Uppercase for the terminal, but keep it readable. */
export function terminalCase(input: string): string {
  return tidy(input).toUpperCase();
}
