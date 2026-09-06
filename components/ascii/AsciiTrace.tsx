'use client';

/**
 * The live search log.
 *
 * Every line here is a real pipeline stage with a real measured duration,
 * streamed over NDJSON as it completes. Nothing is padded or invented — if
 * iTunes answers in 88ms the log says 88ms, and if a provider is skipped the
 * log says why.
 */

import { useEffect, useRef, useState } from 'react';
import { SPINNER, ms as formatMs } from '@/lib/ascii';
import type { TraceEvent, TraceStatus } from '@/types';

const STATUS_TEXT: Record<TraceStatus, string> = {
  ok: '[ OK ]',
  skip: '[SKIP]',
  warn: '[WARN]',
  fail: '[FAIL]',
  run: '[ .. ]',
};

const STATUS_CLASS: Record<TraceStatus, string> = {
  ok: 't-primary',
  skip: 't-dimmer',
  warn: 't-warn',
  fail: 't-error',
  run: 't-dim',
};

/** Braille spinner; steps once per frame period rather than per animation. */
function useSpinner(active: boolean): string {
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return undefined;

    const id = window.setInterval(() => setFrame((f) => f + 1), 90);
    return () => window.clearInterval(id);
  }, [active]);

  return SPINNER[frame % SPINNER.length] ?? '⠋';
}

export function AsciiTrace({
  events,
  busy,
  query,
}: {
  events: readonly TraceEvent[];
  busy: boolean;
  query: string;
}): React.JSX.Element {
  const spinner = useSpinner(busy);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [events.length]);

  return (
    <div
      ref={scrollRef}
      className="scroll-y font-mono text-xs sm:text-[13px]"
      style={{ maxHeight: '15rem' }}
      /* Announce progress without spamming: polite, and only additions. */
      aria-live="polite"
      aria-atomic="false"
      aria-label="Search progress log"
    >
      <div className="flex gap-2">
        <span className="t-dim shrink-0" aria-hidden="true">
          &gt;
        </span>
        <span className="clip">
          <span className="t-dim">QUERY </span>
          <span className="t-accent">{query}</span>
        </span>
      </div>

      <ol className="m-0 mt-1 list-none p-0">
        {events.map((event, index) => (
          <li
            key={`${event.stage}-${index}`}
            className="trace-in flex items-baseline gap-2"
            style={{ animationDelay: `${Math.min(index, 8) * 18}ms` }}
          >
            <span className={`${STATUS_CLASS[event.status]} shrink-0`}>
              {STATUS_TEXT[event.status]}
            </span>
            <span className="shrink-0" style={{ minWidth: '11ch' }}>
              {event.stage}
            </span>
            {event.detail ? (
              <span className="t-dim clip shrink" style={{ flexBasis: 'auto' }}>
                {event.detail}
              </span>
            ) : null}
            <span
              className="t-dimmer overflow-hidden whitespace-nowrap"
              style={{ flex: '1 1 1.5rem', minWidth: '1rem' }}
              aria-hidden="true"
            >
              {'·'.repeat(160)}
            </span>
            {event.ms !== undefined ? (
              <span className="t-dimmer shrink-0 tabular-nums">{formatMs(event.ms)}</span>
            ) : null}
          </li>
        ))}
      </ol>

      {busy ? (
        <div className="mt-1 flex items-center gap-2">
          <span className="t-primary glow" aria-hidden="true">
            {spinner}
          </span>
          <span className="t-dim">WORKING</span>
          <span className="t-dimmer cursor-blink" aria-hidden="true">
            █
          </span>
        </div>
      ) : null}
    </div>
  );
}
