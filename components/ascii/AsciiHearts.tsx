'use client';

/**
 * The romantic layer: a beating block heart, the reactions other listeners send
 * into the room, and the palette you send them from.
 *
 * The heart reads the `--level` / `--beat` custom properties rather than React
 * state, so it animates at 60fps without re-rendering anything.
 */

import { useEffect, useRef, useState } from 'react';
import { HEART_LARGE, HEART_SMALL, REACTIONS } from '@/lib/ascii';
import type { RoomReaction } from '@/types';

/* ───────────────────────────  the beating heart  ──────────────────────── */

export function AsciiBeatingHeart({
  size = 'large',
  playing,
}: {
  size?: 'large' | 'small';
  playing: boolean;
}): React.JSX.Element {
  const art = size === 'large' ? HEART_LARGE : HEART_SMALL;
  return (
    <pre
      className={`ascii m-0 heart-pulse ${playing ? '' : 'opacity-45'}`}
      style={{ fontSize: size === 'large' ? 'clamp(5px, 1.1vw, 9px)' : '7px' }}
      aria-hidden="true"
    >
      {art.join('\n')}
    </pre>
  );
}

/* ──────────────────────────  incoming reactions  ──────────────────────── */

interface FloatingReaction extends RoomReaction {
  key: string;
  left: number;
}

let reactionKey = 0;

/**
 * Renders each reaction once, briefly. New entries in `reactions` are detected
 * by timestamp so a re-render never re-launches hearts that already flew.
 */
export function AsciiReactionLayer({
  reactions,
}: {
  reactions: readonly RoomReaction[];
}): React.JSX.Element {
  const [floating, setFloating] = useState<FloatingReaction[]>([]);
  /*
   * Which reactions this tab has already flown, held in a ref rather than a
   * memo. A memo is a cache React is allowed to throw away and recompute; if
   * it ever did, the set would come back empty and every reaction still in
   * the room snapshot would launch a second time. A ref is a promise to keep
   * the value, which is what a write-only log of "seen" actually needs.
   */
  const seenRef = useRef(new Set<string>());

  useEffect(() => {
    const fresh: FloatingReaction[] = [];
    for (const reaction of reactions) {
      const identity = `${reaction.at}:${reaction.by}:${reaction.glyph}`;
      if (seenRef.current.has(identity)) continue;
      seenRef.current.add(identity);
      // Ignore anything that happened before this tab was looking.
      if (Date.now() - reaction.at > 8000) continue;
      reactionKey += 1;
      fresh.push({
        ...reaction,
        key: `r${reactionKey}`,
        left: 8 + Math.random() * 84,
      });
    }
    if (fresh.length === 0) return;

    /*
     * Not derived state — an event log. A reaction arriving in the room is a
     * thing that happened, and it launches a heart that lives for 3.6 seconds
     * and then removes itself. There is nothing to compute from props here;
     * the props are a stream, and this is the subscription to it.
     */
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFloating((previous) => [...previous, ...fresh].slice(-30));
    const timer = setTimeout(() => {
      const keys = new Set(fresh.map((f) => f.key));
      setFloating((previous) => previous.filter((f) => !keys.has(f.key)));
    }, 3600);
    return () => clearTimeout(timer);
  }, [reactions]);

  return (
    <div className="reaction-layer" aria-hidden="true">
      {floating.map((reaction) => (
        <span key={reaction.key} className="reaction" style={{ left: `${reaction.left}%` }}>
          {reaction.glyph}
          <span className="reaction__who">{reaction.by}</span>
        </span>
      ))}
    </div>
  );
}

/* ────────────────────────────  the react bar  ─────────────────────────── */

export function AsciiReactionBar({
  onReact,
}: {
  onReact: (glyph: string) => void;
}): React.JSX.Element {
  return (
    <div className="reaction-bar">
      <div className="reaction-bar__grid">
        {REACTIONS.map((reaction) => (
          <button
            key={reaction.label}
            type="button"
            className="tbtn reaction-bar__btn"
            onClick={() => onReact(reaction.glyph)}
            title={reaction.label}
            aria-label={`Send "${reaction.label}" to everyone in the room`}
          >
            {reaction.glyph}
          </button>
        ))}
      </div>
    </div>
  );
}
