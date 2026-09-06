#!/usr/bin/env node
/**
 * Live search-quality probe.
 *
 *   npm run dev            # in one terminal
 *   npm run test:search    # in another
 *
 * Unlike the unit tests, this talks to the real catalogues, so it is a
 * *smoke test for match quality* rather than a pass/fail gate — third-party
 * catalogues change under you. It prints what the pipeline picked, how
 * confident it was, and which alternatives it considered, so a regression in
 * ranking is obvious at a glance.
 *
 * BASE=http://127.0.0.1:3000 npm run test:search   # to point at another port
 */

const BASE = process.env.BASE ?? 'http://localhost:3000';

/** [query, what a human would expect, whether it should auto-play] */
const CASES = [
  ['blinding lights', 'The Weeknd — Blinding Lights', true],
  ['the weeknd blinding light', 'The Weeknd — Blinding Lights', true],
  ['bohemian rapsody queen', 'Queen — Bohemian Rhapsody', true],
  ['daft punk harder better', 'Daft Punk — Harder, Better, Faster, Stronger', true],
  ['billie eilish bad guy', 'Billie Eilish — bad guy', true],
  ['shape of you', 'Ed Sheeran — Shape of You', true],
  ['smells like teen sprit', 'Nirvana — Smells Like Teen Spirit', true],
  ['stariway to heaven led zepelin', 'Led Zeppelin — Stairway to Heaven', true],
  ['never gonna give you up', 'Rick Astley — Never Gonna Give You Up', true],
  ['bohemian rhapsody live', 'Queen — Bohemian Rhapsody (a live version)', false],
  ['take on me a-ha 1985', 'a-ha — Take On Me', true],
  ['the one that goes never gonna give you up', 'Rick Astley — Never Gonna Give You Up', false],
  ['that song that goes im blinded by the lights', 'The Weeknd — Blinding Lights (needs AI)', false],
  ['that song from stranger things with kate bush', 'Kate Bush — Running Up That Hill (needs AI)', false],
  ['nirvana', 'a well-known Nirvana track', false],
  ['asdkjhaskdjhaksjdh', '(nothing)', false],
];

const GREEN = '[32m';
const RED = '[31m';
const YELLOW = '[33m';
const DIM = '[2m';
const RESET = '[0m';

let returned = 0;

console.log(`\nProbing ${BASE}/api/search\n${'='.repeat(72)}`);

for (const [query, expected, shouldAutoSelect] of CASES) {
  const started = Date.now();
  let payload;
  try {
    const response = await fetch(`${BASE}/api/search?stream=0`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ q: query }),
    });
    payload = await response.json();
  } catch (cause) {
    console.log(`\n${RED}FETCH FAILED${RESET} "${query}" — is the dev server running?`);
    console.log(`  ${cause.message}`);
    continue;
  }

  const elapsed = Date.now() - started;
  console.log(`\n"${query}"`);
  console.log(`  ${DIM}expect${RESET} ${expected}`);

  if (payload.error) {
    console.log(`  ${RED}ERROR${RESET}  ${payload.error.code} — ${payload.error.title}`);
    continue;
  }

  const best = payload.best;
  if (!best) {
    console.log(`  ${DIM}got${RESET}    (no candidates)  ${elapsed}ms`);
    continue;
  }
  returned += 1;

  const confidence = Math.round((payload.confidence?.value ?? 0) * 100);
  const auto = payload.confidence?.autoSelect;
  const colour = confidence >= 80 ? GREEN : confidence >= 55 ? YELLOW : RED;
  const flag = auto === shouldAutoSelect ? ' ' : `${YELLOW}!${RESET}`;

  console.log(`  ${DIM}got${RESET}    ${best.track.artist} — ${best.track.title}`);
  console.log(
    `  ${DIM}score${RESET}  ${colour}${confidence}%${RESET} ${auto ? 'AUTO-PLAY' : 'ASK USER '}${flag}` +
      `  margin=${(payload.confidence?.margin ?? 0).toFixed(3)}  ${elapsed}ms`,
  );
  console.log(`  ${DIM}why${RESET}    ${best.reasons.join(' · ')}`);

  const alternatives = payload.candidates
    .slice(1, 4)
    .map((c) => `${c.track.artist} — ${c.track.baseTitle} (${Math.round(c.score * 100)}%)`);
  if (alternatives.length > 0) {
    console.log(`  ${DIM}alts${RESET}   ${alternatives.join('  |  ')}`);
  }
}

console.log(`\n${'='.repeat(72)}`);
console.log(`${returned}/${CASES.length} queries produced a match.`);
console.log(
  `${DIM}"!" marks a case where auto-play/ask differed from the expectation —` +
    ` review, do not assume it is a failure.${RESET}\n`,
);
