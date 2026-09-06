'use client';

/**
 * Persisted user settings + opt-in search history.
 *
 * PRIVACY: history is off until the user turns it on, is stored only in this
 * browser, and is never sent to the server. `personalizeRanking` additionally
 * gates whether past picks are allowed to nudge the ranking — and that
 * re-ranking happens on the client, so the server never learns anything about
 * what this person has listened to.
 */

import { useCallback, useMemo } from 'react';
import type { HistoryEntry, Settings } from '@/types';
import { clearStored, useLocalStorage } from './useLocalStorage';

export const SETTINGS_KEY = 'sofiafm.settings.v1';
export const HISTORY_KEY = 'sofiafm.history.v1';

export const DEFAULT_SETTINGS: Settings = {
  theme: 'rose',
  scanlines: true,
  glow: true,
  noise: true,
  crtFlicker: true,
  rememberHistory: false,
  personalizeRanking: false,
  sourcePreference: 'auto',
  autoplayBestMatch: true,
  showVideo: true,
};

const THEMES = new Set(['rose', 'phosphor', 'amber', 'ice', 'paper']);
const SOURCES = new Set(['auto', 'youtube', 'spotify', 'preview']);

function isSettings(value: unknown): value is Settings {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<Settings>;
  return (
    typeof v.theme === 'string' &&
    THEMES.has(v.theme) &&
    typeof v.sourcePreference === 'string' &&
    SOURCES.has(v.sourcePreference)
  );
}

function isHistory(value: unknown): value is HistoryEntry[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as HistoryEntry).query === 'string',
    )
  );
}

const MAX_HISTORY = 40;

export function useSettings(): {
  settings: Settings;
  setSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  toggle: (key: keyof Settings) => void;
  reset: () => void;
  hydrated: boolean;
} {
  const [stored, setStored, { hydrated }] = useLocalStorage<Settings>(
    SETTINGS_KEY,
    DEFAULT_SETTINGS,
    isSettings,
  );

  // Merge so a settings object saved by an older build gains new defaults.
  const settings = useMemo<Settings>(
    () => ({ ...DEFAULT_SETTINGS, ...stored }),
    [stored],
  );

  const setSetting = useCallback(
    <K extends keyof Settings>(key: K, value: Settings[K]) => {
      setStored((previous) => {
        const next = { ...DEFAULT_SETTINGS, ...previous, [key]: value };
        // Personalisation is meaningless without history; keep them coherent.
        if (key === 'rememberHistory' && value === false) {
          next.personalizeRanking = false;
        }
        return next;
      });
    },
    [setStored],
  );

  const toggle = useCallback(
    (key: keyof Settings) => {
      setStored((previous) => {
        const merged = { ...DEFAULT_SETTINGS, ...previous };
        const current = merged[key];
        if (typeof current !== 'boolean') return merged;
        const next = { ...merged, [key]: !current };
        if (key === 'rememberHistory' && current) next.personalizeRanking = false;
        return next;
      });
    },
    [setStored],
  );

  const reset = useCallback(() => setStored(DEFAULT_SETTINGS), [setStored]);

  return { settings, setSetting, toggle, reset, hydrated };
}

export function useHistory(enabled: boolean): {
  history: HistoryEntry[];
  record: (entry: HistoryEntry) => void;
  clear: () => void;
} {
  const [history, setHistory] = useLocalStorage<HistoryEntry[]>(
    HISTORY_KEY,
    [],
    isHistory,
  );

  const record = useCallback(
    (entry: HistoryEntry) => {
      if (!enabled) return;
      setHistory((previous) => {
        const withoutDuplicate = previous.filter(
          (item) => item.query.toLowerCase() !== entry.query.toLowerCase(),
        );
        return [entry, ...withoutDuplicate].slice(0, MAX_HISTORY);
      });
    },
    [enabled, setHistory],
  );

  const clear = useCallback(() => {
    setHistory([]);
    clearStored(HISTORY_KEY);
  }, [setHistory]);

  return { history: enabled ? history : [], record, clear };
}
