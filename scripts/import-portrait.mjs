/**
 * Transcribes the portrait renders back into the exact ASCII they were drawn
 * from, and writes lib/ascii/portraitFrames.ts.
 *
 *   node scripts/import-portrait.mjs <frame1.png> <frame2.png> <frame3.png>
 *
 * WHY THIS EXISTS. The source art only survived as images OF text. Reading four
 * thousand 6x12-pixel glyphs by eye is not something anyone should attempt, and
 * an approximation is not the same picture. So the characters are recovered
 * properly — and verifiably: every cell reports how well it matched its glyph,
 * and the run refuses to write anything if a single cell is ambiguous.
 *
 * HOW IT WORKS.
 *
 *   1. The art is exactly COLS characters across the full image width, so the
 *      horizontal pitch is width/COLS outright. Fitting it instead accumulates
 *      error across a hundred columns, and a hundredth of a pixel per column is
 *      most of a cell by the right-hand edge.
 *
 *   2. Each cell is classified by its VERTICAL ink profile — the 12 per-row
 *      sums inside the cell. This is the crux. The row pitch is exactly 12px,
 *      so within one image a character's vertical profile is an exact
 *      fingerprint, while the fractional column pitch means the same character
 *      is antialiased differently from column to column. Matching whole bitmaps
 *      fails for that reason; matching row profiles does not.
 *
 *   3. Rows are sampled with sub-pixel interpolation, because the three renders
 *      sit at different fractional offsets — `=` lands as two crisp bars in one
 *      frame and four soft ones in another.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT = 'lib/ascii/portraitFrames.ts';
const COLS = 100;
const PY = 12;

/** Below this much ink a cell is blank. What is left is antialiasing from the
 *  glyph to its left bleeding a fraction of a pixel over the cell boundary. */
const BLANK_INK = 2.0;

/** A cell above this residual is not a confident read, and stops the run. */
const MAX_RESIDUAL = 0.28;

/* ─────────────────────────────  PNG decode  ────────────────────────────── */

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

function decodeGrey(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file}: not a PNG`);

  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  const idat = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error(`${file}: interlaced PNG unsupported`);
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (depth !== 8) throw new Error(`${file}: bit depth ${depth} unsupported`);
  const ch = CHANNELS[colorType];
  if (!ch) throw new Error(`${file}: colour type ${colorType} unsupported`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * ch;
  const grey = new Uint8Array(width * height);
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);

  let p = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p];
    p += 1;
    cur.set(raw.subarray(p, p + stride));
    p += stride;

    for (let i = 0; i < stride; i += 1) {
      const a = i >= ch ? cur[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let v = cur[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 0xff;
    }

    for (let x = 0; x < width; x += 1) {
      const i = x * ch;
      let g;
      if (ch <= 2) g = cur[i];
      else {
        // Composite over white: the art is black text on transparency.
        const alpha = ch === 4 ? cur[i + 3] / 255 : 1;
        const mix = (v) => v * alpha + 255 * (1 - alpha);
        g = 0.299 * mix(cur[i]) + 0.587 * mix(cur[i + 1]) + 0.114 * mix(cur[i + 2]);
      }
      grey[y * width + x] = g;
    }
    prev.set(cur);
  }
  return { width, height, grey };
}

/* ───────────────────────────  classification  ──────────────────────────── */

/**
 * Vertical ink profiles for the ramp, normalised to sum 1.
 *
 * Recovered by k-means over the first render with no prior about what the
 * characters were, then named by reading each centroid's shape: `-` a single
 * bar, `=` two bars, `+` a stroke through a crossbar, `*` the same mass riding
 * high in the cell, `#` two heavy bands, `%` an even column, `@` an even column
 * that stops before the last rows.
 */
const REFERENCE = {
  '-': [0, 0, 0, 0, 0, 0.0084, 0.6443, 0.3417, 0.0056, 0, 0, 0],
  '=': [0, 0, 0, 0, 0, 0.3246, 0.1774, 0.3277, 0.1703, 0, 0, 0],
  '+': [0, 0, 0, 0, 0.0664, 0.1008, 0.4266, 0.2701, 0.1008, 0.0354, 0, 0],
  '*': [0, 0, 0.0537, 0.2371, 0.2371, 0.275, 0.1644, 0.0316, 0.0011, 0, 0, 0],
  '#': [0, 0, 0.0539, 0.0806, 0.1975, 0.1409, 0.0755, 0.1998, 0.1455, 0.0792, 0.0272, 0],
  '%': [0.0004, 0, 0.089, 0.1244, 0.1151, 0.1299, 0.1328, 0.1223, 0.1134, 0.1265, 0.0464, 0],
  '@': [
    0.0067, 0, 0.1011, 0.1362, 0.1174, 0.1477, 0.1545, 0.1429, 0.1497, 0.0154, 0.0077,
    0.0207,
  ],
};

function profileOf(img, grid, r, c) {
  const { width, height, grey } = img;
  const cx = grid.anchor + grid.pitch * c;
  const xa = Math.round(cx - grid.pitch / 2);
  const xb = Math.round(cx + grid.pitch / 2);
  const top = grid.rowOrigin + PY * r - PY / 2;

  const rowInk = (fy) => {
    const y0 = Math.floor(fy);
    const f = fy - y0;
    let a = 0;
    let b = 0;
    for (let x = xa; x < xb; x += 1) {
      if (x < 0 || x >= width) continue;
      if (y0 >= 0 && y0 < height) a += 255 - grey[y0 * width + x];
      if (y0 + 1 >= 0 && y0 + 1 < height) b += 255 - grey[(y0 + 1) * width + x];
    }
    return (a * (1 - f) + b * f) / 255;
  };

  const v = new Array(12);
  for (let i = 0; i < 12; i += 1) v[i] = rowInk(top + i);
  return v;
}

function classify(profile) {
  const total = profile.reduce((a, b) => a + b, 0);
  if (total < BLANK_INK) return { char: ' ', residual: 0 };

  const norm = profile.map((v) => v / total);
  let best = null;
  for (const [char, ref] of Object.entries(REFERENCE)) {
    let d = 0;
    for (let i = 0; i < 12; i += 1) {
      const t = norm[i] - ref[i];
      d += t * t;
    }
    const residual = Math.sqrt(d);
    if (!best || residual < best.residual) best = { char, residual };
  }
  return best;
}

/* ────────────────────────────  grid recovery  ──────────────────────────── */

/**
 * Score a grid by its WORST matches, not its average or its best.
 *
 * Counting good matches rewards a grid that reads most of the picture as `%`
 * and shrugs at the rest, because `%` and `@` have broad flat profiles that fit
 * loosely almost anywhere. What actually marks the true alignment is that
 * NOTHING is ambiguous under it — every cell lands cleanly on a glyph — so the
 * score is the 99th-percentile residual, and lower is better.
 */
function scoreGrid(img, grid, rows) {
  const residuals = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < COLS; c += 1) {
      const hit = classify(profileOf(img, grid, r, c));
      if (hit.char !== ' ') residuals.push(hit.residual);
    }
  }
  if (residuals.length < 200) return Infinity;
  residuals.sort((x, y) => x - y);
  return residuals[Math.floor(residuals.length * 0.99)];
}

/** Rows needed to cover the image, including a final partial one. */
function rowsFor(img, rowOrigin) {
  return Math.ceil((img.height - (rowOrigin - PY / 2)) / PY);
}

/**
 * Lock the grid onto the art.
 *
 * Only the two phases are searched; the pitch is fixed by the geometry above.
 * Both are chosen by the score rather than by looking for where the ink starts:
 * a glyph's ink is not centred in its cell (`*` rides high, `@` fills the box),
 * so anchoring to the first ink band lands a pixel or two out — and two pixels
 * is the difference between reading a `%` and reading an `@`.
 */
function lockGrid(img) {
  const pitch = img.width / COLS;

  let firstInk = 0;
  outer: for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      if (img.grey[y * img.width + x] < 165) {
        firstInk = y;
        break outer;
      }
    }
  }

  let best = null;
  for (let anchor = pitch / 2 - 1.5; anchor <= pitch / 2 + 1.5; anchor += 0.1) {
    for (let rowOrigin = firstInk - 1; rowOrigin < firstInk + PY + 1; rowOrigin += 0.1) {
      const grid = { pitch, anchor, rowOrigin };
      const rows = rowsFor(img, rowOrigin);
      const score = scoreGrid(img, grid, rows);
      if (!best || score < best.score) best = { grid, score, rows };
    }
  }
  if (!best || best.score === Infinity) throw new Error('could not lock the character grid');
  return best;
}

/* ─────────────────────────────────  run  ───────────────────────────────── */

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: node scripts/import-portrait.mjs <frame1.png> <frame2.png> ...');
  process.exit(1);
}

const frames = [];
let worst = 0;
let worstAt = '';

for (const file of files) {
  const img = decodeGrey(file);
  const { grid, score, rows } = lockGrid(img);

  const lines = [];
  for (let r = 0; r < rows; r += 1) {
    let line = '';
    for (let c = 0; c < COLS; c += 1) {
      const hit = classify(profileOf(img, grid, r, c));
      if (hit.residual > worst) {
        worst = hit.residual;
        worstAt = `${path.basename(file)} r${r} c${c} -> '${hit.char}'`;
      }
      line += hit.char;
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();

  const counts = {};
  for (const ch of lines.join('')) counts[ch] = (counts[ch] ?? 0) + 1;
  console.log(
    `${path.basename(file)}: ${lines.length}x${COLS}  ` +
      `pitch=${grid.pitch.toFixed(3)} y0=${grid.rowOrigin.toFixed(1)} ` +
      `x0=${grid.anchor.toFixed(2)} p99=${score.toFixed(3)}  ` +
      Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .map(([ch, n]) => `${ch === ' ' ? '␠' : ch}:${n}`)
        .join(' '),
  );
  frames.push(lines);
}

console.log(`worst per-cell residual: ${worst.toFixed(3)} at ${worstAt}`);
if (worst > MAX_RESIDUAL) {
  throw new Error('a cell did not match any reference glyph closely enough — refusing to write');
}

const width = Math.max(...frames.flat().map((l) => l.length));
const height = Math.max(...frames.map((f) => f.length));
const padded = frames.map((lines) => {
  const out = lines.map((l) => l.padEnd(width, ' '));
  while (out.length < height) out.push(' '.repeat(width));
  return out;
});

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const body = `/**
 * Portrait frames. GENERATED — do not edit by hand.
 *
 *   node scripts/import-portrait.mjs <frame1.png> <frame2.png> <frame3.png>
 *
 * Transcribed character-for-character from the source renders. Every frame is
 * padded to exactly ${width}x${height} so switching between them cannot shift the
 * layout by a single cell.
 */

export const PORTRAIT_WIDTH = ${width};
export const PORTRAIT_HEIGHT = ${height};

export const PORTRAIT_FRAMES: readonly string[] = [
${padded.map((lines) => '  `' + lines.map(esc).join('\\n') + '`').join(',\n')},
];
`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, body);
console.log(`wrote ${OUT} — ${padded.length} frames at ${width}x${height}`);
