/**
 * The ASCII vocabulary: glyph sets, banner art, and the character-level
 * renderers for bars, meters and spectra.
 *
 * Everything here returns plain strings. Components render them into
 * monospace elements, so what you see on screen really is text.
 */

/* ────────────────────────────────  glyphs  ────────────────────────────── */

export const BOX = {
  tl: '┌',
  tr: '┐',
  bl: '└',
  br: '┘',
  h: '─',
  v: '│',
  teeL: '├',
  teeR: '┤',
  cross: '┼',
  dTl: '╔',
  dTr: '╗',
  dBl: '╚',
  dBr: '╝',
  dH: '═',
  dV: '║',
} as const;

/** Long pre-built runs. Rendered inside `overflow:hidden`, so they tile any width. */
const RUN = 240;
export const H_RULE = BOX.h.repeat(RUN);
export const H_RULE_DOUBLE = BOX.dH.repeat(RUN);
export const H_RULE_DOTTED = '╌'.repeat(RUN);
export const H_RULE_LIGHT = '·'.repeat(RUN);

/** Eight-step vertical bar ramp, used by the spectrum analyser. */
export const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;

/** Shade ramp for progress and volume meters. */
export const SHADES = ['░', '▒', '▓', '█'] as const;

export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
export const SPINNER_ASCII = ['|', '/', '-', '\\'] as const;

export const CURSOR = '█';

/* ─────────────────────────────  banner art  ───────────────────────────── */

/**
 * SOFIA.FM in block characters. Six rows, 58 columns — still legible on a
 * 360px phone once the clamp in globals.css scales it down.
 */
export const LOGO_LARGE: readonly string[] = [
  '███████╗ ██████╗ ███████╗██╗ █████╗    ███████╗███╗   ███╗',
  '██╔════╝██╔═══██╗██╔════╝██║██╔══██╗   ██╔════╝████╗ ████║',
  '███████╗██║   ██║█████╗  ██║███████║   █████╗  ██╔████╔██║',
  '╚════██║██║   ██║██╔══╝  ██║██╔══██║   ██╔══╝  ██║╚██╔╝██║',
  '███████║╚██████╔╝██║     ██║██║  ██║██╗██║     ██║ ╚═╝ ██║',
  '╚══════╝ ╚═════╝ ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝╚═╝     ╚═╝     ╚═╝',
];

/** Three-row variant for the compact header. */
export const LOGO_SMALL: readonly string[] = [
  '┌─┐┌─┐┌─┐┬┌─┐   ┌─┐┌┬┐',
  '└─┐│ │├┤ │├─┤ ♥ ├┤ │││',
  '└─┘└─┘└  ┴┴ ┴   ┴  ┴ ┴',
];

/** A proper block heart, 11 wide by 7 tall. Beats with the music. */
export const HEART_LARGE: readonly string[] = [
  ' ▄▄▄   ▄▄▄ ',
  '███████████',
  ' █████████ ',
  '  ███████  ',
  '   █████   ',
  '    ███    ',
  '     █     ',
];

/** Compact heart for inline use. */
export const HEART_SMALL: readonly string[] = [
  ' ▄▄ ▄▄ ',
  ' █████ ',
  '  ███  ',
  '   █   ',
];

/** The romantic glyph set. Used for dividers and the heart rain. */
export const HEARTS = ['♥', '♡', '❥', '✧', '★', '☾', '✿', '♪'] as const;

export interface Reaction {
  /** The kaomoji itself. Sent to the room verbatim. */
  glyph: string;
  /** Screen-reader name, and the tooltip. */
  label: string;
}

/**
 * What you can throw into the room.
 *
 * Kaomoji rather than emoji, and not only for the aesthetic: emoji render from
 * a colour font that has nothing to do with the monospace grid everything else
 * is built on, so they break the cell alignment they sit in. These are ordinary
 * text in the same typeface — and they carry far more range than a row of
 * hearts did, which is the point of a room where people react to music.
 *
 * SERVER AND CLIENT SHARE THIS LIST. The API validates against it, so adding a
 * face here is all it takes; there is no second allowlist to forget.
 */
export const REACTIONS: readonly Reaction[] = [
  { glyph: '♥', label: 'love' },
  { glyph: 'ヽ(´▽`)ノ', label: 'joy' },
  { glyph: '(~˘▾˘)~', label: 'groove' },
  { glyph: '♪(´▽｀)', label: 'vibing' },
  { glyph: '(ノ◕ヮ◕)ノ*:･ﾟ✧', label: 'hype' },
  { glyph: '(╯°□°)╯︵┻━┻', label: 'banger' },
  { glyph: '(☞ﾟヮﾟ)☞', label: 'this one' },
  { glyph: '\\(^o^)/', label: 'celebrate' },
  { glyph: 'ᕕ( ᐛ )ᕗ', label: 'dancing' },
  { glyph: '(っ◔◡◔)っ', label: 'hug' },
  { glyph: '(¬‿¬)', label: 'smug' },
  { glyph: '(⊙_⊙)', label: 'shock' },
  { glyph: '(ಥ﹏ಥ)', label: 'crying' },
  { glyph: '(｡•́︿•̀｡)', label: 'sad' },
  { glyph: '¯\\_(ツ)_/¯', label: 'shrug' },
  { glyph: '(-_-) zzz', label: 'bored' },
] as const;

/** Longest reaction, so the API cap cannot silently truncate a face. */
export const REACTION_MAX_LENGTH = Math.max(
  ...REACTIONS.map((reaction) => reaction.glyph.length),
);

const REACTION_SET = new Set(REACTIONS.map((reaction) => reaction.glyph));

/** Accept only faces we published. Anything else becomes a plain heart. */
export function normalizeReaction(glyph: string | null | undefined): string {
  return glyph && REACTION_SET.has(glyph) ? glyph : '♥';
}

/** Filled and hollow hearts, for the pulsing meter. */
export const HEART_FILLED = '♥';
export const HEART_HOLLOW = '♡';

/** Decorative equaliser drawn beside the wordmark. */
export const LOGO_EQ: readonly string[] = ['▁▃▅█▅▃▁', '▂▄▆█▆▄▂'];

/** A row of hearts fading outward from the centre, e.g. "· ♡ ♥ ♡ ·". */
export function heartRule(width: number): string {
  const glyphs = ['·', '♡', '♥', '♡', '·'];
  let out = '';
  for (let i = 0; i < width; i += 1) out += glyphs[i % glyphs.length] ?? '·';
  return out;
}

/** Love-meter: how full the room's heart is, drawn in hearts. */
export function heartMeter(ratio: number, width = 8): string {
  const value = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const filled = Math.round(value * width);
  return HEART_FILLED.repeat(filled) + HEART_HOLLOW.repeat(Math.max(0, width - filled));
}

/* ──────────────────────────────  renderers  ───────────────────────────── */

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

/**
 * A progress bar with sub-character precision: the leading cell uses a partial
 * shade so short tracks still animate smoothly.
 *
 *   bar(0.42, 20) -> "████████▓░░░░░░░░░░░"
 */
export function bar(
  ratio: number,
  width: number,
  opts: { filled?: string; empty?: string; partial?: boolean } = {},
): string {
  const { filled = '█', empty = '░', partial = true } = opts;
  const safeWidth = Math.max(1, Math.floor(width));
  const value = clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1);

  const exact = value * safeWidth;
  const whole = Math.floor(exact);
  const remainder = exact - whole;

  let out = filled.repeat(Math.min(whole, safeWidth));
  if (partial && whole < safeWidth && remainder > 0.15) {
    const shadeIndex = remainder > 0.75 ? 2 : remainder > 0.45 ? 1 : 0;
    out += SHADES[shadeIndex];
  }
  return out.padEnd(safeWidth, empty).slice(0, safeWidth);
}

/** Segmented meter used for volume: "███████░░░". */
export function meter(ratio: number, width = 10): string {
  const value = clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1);
  const filled = Math.round(value * width);
  return '█'.repeat(filled).padEnd(width, '░');
}

/** One column of the spectrum analyser, 0..1 -> one of eight block glyphs. */
export function blockFor(level: number): string {
  const value = clamp(Number.isFinite(level) ? level : 0, 0, 1);
  if (value <= 0.02) return ' ';
  const index = Math.min(BLOCKS.length - 1, Math.floor(value * BLOCKS.length));
  return BLOCKS[index] ?? '▁';
}

/** Render a whole spectrum row. */
export function spectrumRow(levels: readonly number[]): string {
  let out = '';
  for (const level of levels) out += blockFor(level);
  return out;
}

/** Percentage as a fixed-width terminal field: " 96%". */
export function pct(value: number, width = 3): string {
  const n = Math.round(clamp(Number.isFinite(value) ? value : 0, 0, 1) * 100);
  return `${String(n).padStart(width, ' ')}%`;
}

/** Truncate with a single-character ellipsis so column widths stay exact. */
export function truncate(text: string, max: number): string {
  if (max <= 0) return '';
  if (text.length <= max) return text;
  if (max === 1) return '…';
  return `${text.slice(0, max - 1)}…`;
}

/** Pad to an exact monospace column width, truncating when necessary. */
export function fit(text: string, width: number, align: 'left' | 'right' = 'left'): string {
  const t = truncate(text, width);
  return align === 'left' ? t.padEnd(width, ' ') : t.padStart(width, ' ');
}

/** Two-digit zero pad. */
function two(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

/** Seconds -> "M:SS" or "H:MM:SS". Returns "--:--" for unknown durations. */
export function clock(totalSeconds: number | null | undefined): string {
  if (totalSeconds == null || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return '--:--';
  }
  const s = Math.floor(totalSeconds);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds)}`
    : `${minutes}:${two(seconds)}`;
}

/** Milliseconds -> "M:SS". */
export function clockMs(ms: number | null | undefined): string {
  return ms == null ? '--:--' : clock(ms / 1000);
}

/** Right-aligned millisecond timing for the trace log: "  312ms". */
export function ms(value: number | undefined): string {
  if (value === undefined) return '';
  return `${String(Math.round(value)).padStart(4, ' ')}ms`;
}

/** `[1]`..`[9]` then `[a]`.. for longer lists. */
export function selectorFor(index: number): string {
  if (index < 9) return `[${index + 1}]`;
  const letter = String.fromCharCode(97 + (index - 9));
  return `[${letter}]`;
}

/** Inverse of selectorFor: map a typed key back to a list index. */
export function indexForKey(key: string): number | null {
  if (/^[1-9]$/.test(key)) return Number.parseInt(key, 10) - 1;
  if (/^[a-z]$/.test(key)) return key.charCodeAt(0) - 97 + 9;
  return null;
}
