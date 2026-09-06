/**
 * The command-line grammar.
 *
 * Parsing is separated from execution so the whole surface is a pure function
 * that can be reasoned about (and unit-tested) without a browser. Anything that
 * is not a recognised verb is treated as a search, which is what people
 * actually expect from a prompt.
 */

import type { SourcePreference, ThemeId } from '@/types';

export type Command =
  | { kind: 'search'; query: string }
  | { kind: 'play'; index?: number }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'next' }
  | { kind: 'prev' }
  | { kind: 'queue' }
  | { kind: 'queue-add'; index: number }
  | { kind: 'clear' }
  | { kind: 'volume'; value: number }
  | { kind: 'seek'; seconds: number }
  | { kind: 'source'; source: SourcePreference }
  | { kind: 'theme'; theme: ThemeId }
  | { kind: 'history' }
  | { kind: 'forget' }
  | { kind: 'login' }
  | { kind: 'logout' }
  | { kind: 'status' }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

const THEMES: ReadonlySet<string> = new Set([
  'rose', 'phosphor', 'amber', 'ice', 'paper',
]);

const SOURCE_ALIASES: Record<string, SourcePreference> = {
  auto: 'auto',
  yt: 'youtube',
  youtube: 'youtube',
  sp: 'spotify',
  spotify: 'spotify',
  preview: 'preview',
  clip: 'preview',
};

/** "2:14" | "134" -> seconds. */
export function parseTimecode(input: string): number | null {
  const colon = /^(\d{1,2}):([0-5]?\d)$/.exec(input);
  if (colon?.[1] && colon[2] !== undefined) {
    return Number.parseInt(colon[1], 10) * 60 + Number.parseInt(colon[2], 10);
  }
  if (/^\d{1,5}$/.test(input)) return Number.parseInt(input, 10);
  return null;
}

export function parseCommand(raw: string): Command {
  const input = raw.trim().replace(/^[:>]\s*/, '');
  if (input.length === 0) return { kind: 'error', message: 'Type a command, or ? for help.' };

  const [verbRaw = '', ...rest] = input.split(/\s+/);
  const verb = verbRaw.toLowerCase();
  const argument = rest.join(' ').trim();

  switch (verb) {
    case 'search':
    case 'find':
    case 's':
      return argument.length > 0
        ? { kind: 'search', query: argument }
        : { kind: 'error', message: 'Usage: search <query>' };

    case 'play': {
      if (argument.length === 0) return { kind: 'play' };
      const index = Number.parseInt(argument, 10);
      if (Number.isFinite(index) && index >= 1) return { kind: 'play', index: index - 1 };
      // "play blinding lights" is a search plus a play.
      return { kind: 'search', query: argument };
    }

    case 'pause':
      return { kind: 'pause' };
    case 'resume':
      return { kind: 'resume' };
    case 'next':
    case 'n':
      return { kind: 'next' };
    case 'prev':
    case 'previous':
    case 'p':
      return { kind: 'prev' };

    case 'queue':
    case 'q': {
      if (argument.length === 0) return { kind: 'queue' };
      const parts = argument.split(/\s+/);
      if (parts[0]?.toLowerCase() === 'add' && parts[1]) {
        const index = Number.parseInt(parts[1], 10);
        if (Number.isFinite(index) && index >= 1) {
          return { kind: 'queue-add', index: index - 1 };
        }
      }
      return { kind: 'error', message: 'Usage: queue | queue add <n>' };
    }

    case 'clear':
      return { kind: 'clear' };

    case 'vol':
    case 'volume': {
      const value = Number.parseInt(argument, 10);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        return { kind: 'error', message: 'Usage: vol <0-100>' };
      }
      return { kind: 'volume', value: value / 100 };
    }

    case 'seek': {
      const seconds = parseTimecode(argument);
      if (seconds === null) return { kind: 'error', message: 'Usage: seek <m:ss>' };
      return { kind: 'seek', seconds };
    }

    case 'source': {
      const source = SOURCE_ALIASES[argument.toLowerCase()];
      if (!source) {
        return { kind: 'error', message: 'Usage: source <auto|yt|spotify|preview>' };
      }
      return { kind: 'source', source };
    }

    case 'theme': {
      const theme = argument.toLowerCase();
      if (!THEMES.has(theme)) {
        return {
          kind: 'error',
          message: 'Usage: theme <rose|phosphor|amber|ice|paper>',
        };
      }
      return { kind: 'theme', theme: theme as ThemeId };
    }

    case 'history':
      return { kind: 'history' };
    case 'forget':
    case 'clear-history':
      return { kind: 'forget' };
    case 'login':
    case 'connect':
      return { kind: 'login' };
    case 'logout':
    case 'disconnect':
      return { kind: 'logout' };
    case 'status':
      return { kind: 'status' };
    case 'help':
    case '?':
      return { kind: 'help' };

    default:
      // Anything unrecognised is a search — the friendliest possible default.
      return { kind: 'search', query: input };
  }
}

/** Verbs offered by tab-completion. */
export const COMMAND_VERBS: readonly string[] = [
  'search', 'play', 'pause', 'resume', 'next', 'prev', 'queue', 'clear',
  'vol', 'seek', 'source', 'theme', 'history', 'forget', 'login', 'logout',
  'status', 'help',
];

export function completeVerb(partial: string): string | null {
  const lower = partial.toLowerCase();
  if (lower.length === 0) return null;
  const matches = COMMAND_VERBS.filter((verb) => verb.startsWith(lower));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}
