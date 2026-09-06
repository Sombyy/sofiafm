'use client';

/**
 * Character-drawn transport and volume meters.
 *
 * The visible bar is genuine text, but a real, fully transparent
 * `<input type="range">` is laid over it. That is what gives us drag-to-seek,
 * touch support, arrow-key stepping, screen-reader announcements and correct
 * value semantics for free — none of which a div could do honestly.
 *
 * TWO THINGS THIS GETS RIGHT FOR TOUCH.
 *
 *   The hit area is a comfortable target even though the bar itself is one line
 *   of text tall. The input is stretched over a padded box, so the finger gets
 *   ~44px while the design keeps its thin ASCII rule.
 *
 *   `touch-action: none` on the slider. Without it a drag along the bar is
 *   claimed by the page scroller on both iOS and Android, and seeking by touch
 *   simply does not work — the page moves instead.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { clock, meter } from '@/lib/ascii';

/** Played, the playhead, and what is left. All exactly one cell wide. */
const TRACK_DONE = '━';
const TRACK_HEAD = '█';
const TRACK_LEFT = '─';

/** Never draw fewer than this many cells, however narrow the container. */
const MIN_CELLS = 12;

/**
 * How many characters fit across an element, measured rather than assumed.
 *
 * The old bar stepped between four hard-coded widths at viewport breakpoints,
 * so it under-filled its container at most sizes and jumped when the window
 * crossed one. Measuring the element means it always spans exactly its own box.
 */
function useCellCount(ref: React.RefObject<HTMLElement | null>): number {
  const [cells, setCells] = useState(MIN_CELLS);

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;

    const measure = (): void => {
      const probe = document.createElement('span');
      probe.textContent = TRACK_LEFT.repeat(50);
      probe.style.cssText =
        'position:absolute;visibility:hidden;white-space:pre;pointer-events:none';
      element.appendChild(probe);
      const advance = probe.getBoundingClientRect().width / 50;
      probe.remove();

      const width = element.getBoundingClientRect().width;
      if (advance <= 0 || width <= 0) return;
      setCells(Math.max(MIN_CELLS, Math.floor(width / advance)));
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // The webfont changes the advance when it lands, so re-measure then too.
    void document.fonts?.ready.then(measure).catch(() => undefined);
    return () => observer.disconnect();
  }, [ref]);

  return cells;
}

export interface AsciiProgressBarProps {
  position: number;
  duration: number;
  onSeek: (seconds: number) => void;
  disabled?: boolean;
}

export function AsciiProgressBar({
  position,
  duration,
  onSeek,
  disabled = false,
}: AsciiProgressBarProps): React.JSX.Element {
  const trackRef = useRef<HTMLDivElement>(null);
  const cells = useCellCount(trackRef);
  const [scrubbing, setScrubbing] = useState<number | null>(null);

  const safeDuration = duration > 0 ? duration : 0;
  const shown = scrubbing ?? position;
  const ratio = safeDuration > 0 ? Math.min(1, Math.max(0, shown / safeDuration)) : 0;

  // The playhead occupies one cell, so the track either side shares the rest.
  const headIndex = Math.min(cells - 1, Math.round(ratio * (cells - 1)));
  const done = TRACK_DONE.repeat(headIndex);
  const left = TRACK_LEFT.repeat(Math.max(0, cells - 1 - headIndex));

  const commit = useCallback(() => {
    if (scrubbing !== null) onSeek(scrubbing);
    setScrubbing(null);
  }, [onSeek, scrubbing]);

  const remaining = Math.max(0, safeDuration - shown);

  return (
    <div className="seek">
      <div className="seek__times">
        <span className="seek__elapsed tabular-nums">{clock(shown)}</span>
        <span className="seek__total tabular-nums">
          <span className="t-dimmer">−</span>
          {clock(remaining)}
        </span>
      </div>

      <div className="seek__hit">
        <div className="seek__track" ref={trackRef} aria-hidden="true">
          <span className="seek__done">{done}</span>
          <span className="seek__head">{TRACK_HEAD}</span>
          <span className="seek__left">{left}</span>
        </div>

        {/* While dragging, say where you would land before you let go. */}
        {scrubbing !== null ? (
          <span
            className="seek__bubble tabular-nums"
            style={{ insetInlineStart: `${ratio * 100}%` }}
            aria-hidden="true"
          >
            {clock(scrubbing)}
          </span>
        ) : null}

        <input
          type="range"
          min={0}
          max={safeDuration > 0 ? Math.floor(safeDuration) : 0}
          step={1}
          value={Math.floor(Math.min(shown, safeDuration))}
          disabled={disabled || safeDuration <= 0}
          onChange={(event) => setScrubbing(Number(event.target.value))}
          onPointerUp={commit}
          onPointerCancel={() => setScrubbing(null)}
          onKeyUp={commit}
          onBlur={() => setScrubbing(null)}
          className="seek__input"
          aria-label="Seek position"
          aria-valuetext={`${clock(shown)} of ${clock(safeDuration)}`}
        />
      </div>
    </div>
  );
}

export function AsciiVolume({
  volume,
  muted,
  onChange,
  onToggleMute,
}: {
  volume: number;
  muted: boolean;
  onChange: (value: number) => void;
  onToggleMute: () => void;
}): React.JSX.Element {
  const effective = muted ? 0 : volume;

  return (
    <div className="vol">
      <button
        type="button"
        className="tbtn vol__mute"
        onClick={onToggleMute}
        aria-pressed={muted}
        aria-label={muted ? 'Unmute' : 'Mute'}
      >
        <span aria-hidden="true">{muted ? '♪̸' : '♪'}</span>
      </button>

      <div className="vol__hit">
        <span className="ascii vol__meter" aria-hidden="true">
          <span className={muted ? 't-dimmer' : 't-primary'}>{meter(effective, 10)}</span>
        </span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={Math.round(effective * 100)}
          onChange={(event) => onChange(Number(event.target.value) / 100)}
          className="vol__input"
          aria-label="Volume"
          aria-valuetext={muted ? 'Muted' : `${Math.round(volume * 100)} percent`}
        />
      </div>
    </div>
  );
}
