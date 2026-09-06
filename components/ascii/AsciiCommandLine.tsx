'use client';

/**
 * The `:` command line.
 *
 * Slides in over the bottom of the screen with its own history ring (↑/↓),
 * tab completion for verbs, and a scrolling output log. Escape closes it.
 */

import { useEffect, useRef, useState } from 'react';
import { CURSOR } from '@/lib/ascii';
import { completeVerb } from '@/lib/commands';

export interface CommandLogEntry {
  id: number;
  input?: string;
  output: string;
  tone: 'ok' | 'warn' | 'error' | 'dim';
}

const TONE_CLASS: Record<CommandLogEntry['tone'], string> = {
  ok: 't-primary',
  warn: 't-warn',
  error: 't-error',
  dim: 't-dim',
};

export interface AsciiCommandLineProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (input: string) => void;
  log: readonly CommandLogEntry[];
}

export function AsciiCommandLine({
  open,
  onClose,
  onSubmit,
  log,
}: AsciiCommandLineProps): React.JSX.Element | null {
  const [value, setValue] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const node = logRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [log.length]);

  if (!open) return null;

  const submit = (): void => {
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    setHistory((previous) => [trimmed, ...previous].slice(0, 50));
    setCursor(-1);
    setValue('');
    onSubmit(trimmed);
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-50 border-t"
      style={{ borderColor: 'var(--primary)', background: 'var(--bg-sunk)' }}
      role="dialog"
      aria-label="Command line"
    >
      <div className="mx-auto w-full max-w-6xl px-3 py-2">
        {log.length > 0 ? (
          <div
            ref={logRef}
            className="scroll-y mb-2 text-xs"
            style={{ maxHeight: '9rem' }}
            aria-live="polite"
          >
            {log.map((entry) => (
              <div key={entry.id}>
                {entry.input ? (
                  <div className="t-dimmer">
                    <span aria-hidden="true">&gt; </span>
                    {entry.input}
                  </div>
                ) : null}
                <div className={TONE_CLASS[entry.tone]}>{entry.output}</div>
              </div>
            ))}
          </div>
        ) : null}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          className="flex items-center gap-2"
        >
          <label htmlFor="tty-command" className="sr-only">
            Command
          </label>
          <span className="t-primary glow shrink-0" aria-hidden="true">
            :
          </span>

          <span className="relative grow min-w-0">
            <input
              id="tty-command"
              ref={inputRef}
              className="term-input"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              placeholder="help"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  onClose();
                  return;
                }
                if (event.key === 'Tab') {
                  const completion = completeVerb(value.split(/\s+/)[0] ?? '');
                  if (completion) {
                    event.preventDefault();
                    const rest = value.split(/\s+/).slice(1).join(' ');
                    setValue(rest.length > 0 ? `${completion} ${rest}` : `${completion} `);
                  }
                  return;
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  const nextCursor = Math.min(cursor + 1, history.length - 1);
                  if (nextCursor >= 0) {
                    setCursor(nextCursor);
                    setValue(history[nextCursor] ?? '');
                  }
                  return;
                }
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  const nextCursor = cursor - 1;
                  setCursor(nextCursor);
                  setValue(nextCursor >= 0 ? (history[nextCursor] ?? '') : '');
                }
              }}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 flex items-center whitespace-pre"
              style={{ color: 'transparent' }}
            >
              {value}
              <span className="t-primary cursor-blink glow">{CURSOR}</span>
            </span>
          </span>

          <button type="submit" className="tbtn tbtn--primary shrink-0 text-xs">
            RUN
          </button>
          <button type="button" className="tbtn shrink-0 text-xs" onClick={onClose}>
            <span className="kbd">ESC</span>
          </button>
        </form>
      </div>
    </div>
  );
}
