'use client';

/**
 * Global keyboard routing.
 *
 * One document-level listener, normalised into a small event object, plus the
 * rule that matters in a keyboard-first UI: while the caret is inside a text
 * field, only a short allowlist of keys is intercepted. Everything else must
 * reach the input, or typing "space" would pause the music mid-word.
 */

import { useEffect } from 'react';
import { useLatest } from './useLatest';

export interface TerminalKeyEvent {
  key: string;
  code: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  /** True when focus is in a text input, textarea or contenteditable. */
  inInput: boolean;
  /** True when any modal/overlay declared itself open. */
  preventDefault: () => void;
  stopPropagation: () => void;
  native: KeyboardEvent;
}

/** Keys that still act as shortcuts while typing. */
const INPUT_SAFE_KEYS = new Set(['Escape', 'Enter', 'ArrowUp', 'ArrowDown', 'Tab']);

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = (target as HTMLInputElement).type;
  return !['checkbox', 'radio', 'button', 'submit', 'range'].includes(type);
}

export function useKeyboard(
  handler: (event: TerminalKeyEvent) => void,
  enabled = true,
): void {
  const handlerRef = useLatest(handler);

  useEffect(() => {
    if (!enabled) return undefined;

    const onKeyDown = (native: KeyboardEvent): void => {
      // Let the browser's own composition and IME handling win.
      if (native.isComposing) return;

      const inInput = isTextEntry(native.target);
      if (inInput && !INPUT_SAFE_KEYS.has(native.key) && !native.ctrlKey && !native.metaKey) {
        return;
      }

      handlerRef.current({
        key: native.key,
        code: native.code,
        ctrl: native.ctrlKey,
        shift: native.shiftKey,
        alt: native.altKey,
        meta: native.metaKey,
        inInput,
        preventDefault: () => native.preventDefault(),
        stopPropagation: () => native.stopPropagation(),
        native,
      });
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled, handlerRef]);
}

/** Trap Tab within a container while a modal is open. */
export function useFocusTrap(
  ref: React.RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) return undefined;
    const container = ref.current;
    if (!container) return undefined;

    const previouslyFocused = document.activeElement as HTMLElement | null;

    const selector =
      'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

    const focusables = (): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
        (element) => element.offsetParent !== null || element === document.activeElement,
      );

    focusables()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    container.addEventListener('keydown', onKeyDown);
    return () => {
      container.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [ref, active]);
}
