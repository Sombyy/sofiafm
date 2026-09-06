'use client';

/**
 * The per-criterion dials.
 *
 * Built like the volume control rather than as its own kind of widget: a
 * character meter with a real, fully transparent `<input type="range">` laid
 * exactly over it. Same construction, same feel, and drag / arrow keys /
 * screen-reader semantics come for free.
 *
 * THE INPUT COVERS THE METER AND NOTHING ELSE. When it spanned the whole row —
 * label and number included — a click landed a value measured from the row's
 * left edge, so pressing the middle of the bar did not give you the middle of
 * the scale. Now the track it reads and the track you see are the same box.
 */

import { meter } from '@/lib/ascii';
import {
  RATING_CRITERIA,
  RATING_MAX,
  RATING_MIN,
  type CriteriaScores,
} from '@/lib/ratings';

/** Cells in each meter. Sized in CSS so this many span the panel exactly. */
const METER_CELLS = 16;

/** Where a score sits on the meter, 0..1 across the real 1..10 scale. */
function ratioFor(score: number): number {
  const span = RATING_MAX - RATING_MIN;
  return span > 0 ? (score - RATING_MIN) / span : 0;
}

export interface AsciiRatingDialsProps {
  scores: CriteriaScores;
  onChange: (scores: CriteriaScores) => void;
  onSave: () => void;
  saving: boolean;
}

export function AsciiRatingDials({
  scores,
  onChange,
  onSave,
  saving,
}: AsciiRatingDialsProps): React.JSX.Element {
  const scored = Object.values(scores).filter(
    (value): value is number => typeof value === 'number',
  );
  const average =
    scored.length > 0 ? scored.reduce((a, b) => a + b, 0) / scored.length : null;

  return (
    <div className="dials">
      <div className="dials__head">
        <span className="label">SCORE THE PARTS</span>
      </div>

      <div className="dials__body">
        {RATING_CRITERIA.map((criterion) => {
          const value = scores[criterion.id];
          const set = (next: number): void =>
            onChange({ ...scores, [criterion.id]: next });

          return (
            <div key={criterion.id} className="dial" title={criterion.hint}>
              <div className="dial__top">
                <span className="dial__label">{criterion.label}</span>
                <span className="dial__value tabular-nums">
                  {value === undefined ? '—' : value.toFixed(0)}
                </span>
              </div>

              <div className="dial__track">
                <span className="dial__meter" aria-hidden="true">
                  <span className="t-rule">[</span>
                  <span className={value === undefined ? 't-dimmer' : 't-primary'}>
                    {meter(value === undefined ? 0 : ratioFor(value), METER_CELLS)}
                  </span>
                  <span className="t-rule">]</span>
                </span>
                <input
                  className="dial__input"
                  type="range"
                  min={RATING_MIN}
                  max={RATING_MAX}
                  step={1}
                  value={value ?? RATING_MIN}
                  onChange={(event) => set(Number(event.target.value))}
                  aria-label={`${criterion.label} — ${criterion.hint}`}
                  aria-valuetext={
                    value === undefined ? 'not scored' : `${value} out of ${RATING_MAX}`
                  }
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="dials__foot">
        <span className="t-dimmer dials__hint">
          {average === null ? 'MOVE ANY DIAL' : `AVG ${average.toFixed(1)}`}
        </span>
        <button
          type="button"
          className="tbtn tbtn--primary dials__save"
          onClick={onSave}
          disabled={average === null || saving}
        >
          {saving ? '…' : 'SAVE ♥'}
        </button>
      </div>
    </div>
  );
}
