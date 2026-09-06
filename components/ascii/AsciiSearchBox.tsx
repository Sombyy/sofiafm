'use client';

/**
 * The search prompt.
 *
 * The caret is a real "█" glyph positioned after the typed text, with the
 * browser's own caret hidden — that is what makes it read as a terminal rather
 * than a web form. A hidden but genuine <input> does all the actual work, so
 * IME, autofill, mobile keyboards, selection and accessibility all behave
 * normally.
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CURSOR } from '@/lib/ascii';

export interface SearchBoxHandle {
  focus: () => void;
  clear: () => void;
}

export interface AsciiSearchBoxProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  busy?: boolean;
  placeholder?: string;
}

export const AsciiSearchBox = forwardRef<SearchBoxHandle, AsciiSearchBoxProps>(
  function AsciiSearchBox(
    {
      value,
      onChange,
      onSubmit,
      busy = false,
      placeholder = 'type a song, artist, lyric, or anything...',
    },
    ref,
  ) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [focused, setFocused] = useState(false);

    useImperativeHandle(ref, () => ({
      focus: () => inputRef.current?.focus(),
      clear: () => onChange(''),
    }));

    // Autofocus on desktop only — on touch devices it would slam the keyboard
    // open over the whole interface before the user has seen it.
    useEffect(() => {
      if (typeof window === 'undefined') return;
      if (window.matchMedia('(pointer: coarse)').matches) return;
      inputRef.current?.focus();
    }, []);

    return (
      <div className="w-full">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = value.trim();
            if (trimmed.length > 0) onSubmit(trimmed);
          }}
          role="search"
        >
          <label htmlFor="tty-search" className="sr-only">
            Search for a song, artist, album, or lyric
          </label>

          <div
            className="flex items-center gap-2 border px-2 py-2 sm:px-3"
            style={{
              borderColor: focused ? 'var(--primary)' : 'var(--rule)',
              background: 'var(--bg-sunk)',
              transition: 'border-color 140ms ease',
            }}
            onClick={() => inputRef.current?.focus()}
          >
            <span className="t-primary glow select-none shrink-0" aria-hidden="true">
              {busy ? '::' : '>'}
            </span>

            {/* The real input sits on top, transparent, doing all the work. */}
            <span className="relative grow min-w-0">
              <input
                id="tty-search"
                ref={inputRef}
                className="term-input relative z-10 bg-transparent"
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                placeholder={placeholder}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="search"
                maxLength={300}
                onKeyDown={(event) => {
                  // Implicit submission is the spec behaviour, but some mobile
                  // keyboards and IME paths never fire it. Submitting here as
                  // well costs nothing and makes ENTER reliable everywhere.
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  const trimmed = value.trim();
                  if (trimmed.length === 0) return;
                  event.preventDefault();
                  onSubmit(trimmed);
                }}
                aria-describedby="tty-search-hint"
                aria-busy={busy}
              />
              {/* Block caret, drawn only when the field has focus. */}
              {focused ? (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 z-0 flex items-center whitespace-pre"
                  style={{ color: 'transparent' }}
                >
                  {value}
                  <span className="t-primary cursor-blink glow">{CURSOR}</span>
                </span>
              ) : null}
            </span>

            <button
              type="submit"
              className="tbtn tbtn--primary shrink-0"
              disabled={busy || value.trim().length === 0}
              aria-label="Run search"
            >
              <span className="kbd">ENTER</span>
              <span className="hidden sm:inline">SEARCH</span>
            </button>
          </div>
        </form>

        <p id="tty-search-hint" className="sr-only">
          Type a song title, an artist, a partial or misspelled name, or a lyric you
          remember. Press Enter to search. Press slash at any time to return here.
        </p>

      </div>
    );
  },
);
