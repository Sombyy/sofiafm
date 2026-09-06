/**
 * Keeps a ref pointing at the newest value of something, without making
 * subscribers re-subscribe when it changes.
 *
 * This is the "latest ref" pattern, and it exists here for one reason: a
 * keydown listener, a rAF loop or a poll wants to call the CURRENT handler, but
 * putting that handler in an effect's dependency array would tear down and
 * rebuild the listener on every render. The ref gives the effect a stable
 * handle to a moving target.
 *
 * The assignment happens in an effect rather than during render. Writing
 * `ref.current = value` in the render body is the shorter spelling, but it
 * mutates during render, which React's concurrent rendering does not promise to
 * run exactly once — a render that is started and thrown away can leave the ref
 * holding a value that was never committed.
 *
 * The timing works out because of two facts:
 *   - `useRef(value)` seeds `current` on the first render, so mount is correct
 *     before any effect runs at all;
 *   - effects run in the order they are declared, so calling this hook where
 *     the assignment used to sit means the sync happens before the effects that
 *     read it, on every commit.
 *
 * Everything reading these refs does so after commit anyway — inside event
 * handlers, timers, animation frames and callbacks — so there is no reader that
 * could observe the one-commit-old value.
 */

import { useEffect, useRef, type RefObject } from 'react';

export function useLatest<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}
