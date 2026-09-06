/**
 * A small append-oriented JSON store on disk. SERVER ONLY.
 *
 * Ratings and listening history have to outlive a restart, and they are the
 * first thing in this app that is genuinely the user's own data rather than a
 * cache of somebody else's. So they get real files under `data/`, not the
 * provider cache in `.cache/` (which is disposable by design).
 *
 * WRITES ARE ATOMIC. Each save writes a temp file and renames it over the
 * target, because rename is atomic on every platform we run on. Writing in
 * place risks a half-written file if the process dies mid-write, and a
 * truncated JSON file is indistinguishable from a corrupt one on next boot —
 * which would silently lose every rating ever given.
 *
 * WRITES ARE SERIALISED. Saves are chained onto a single promise per file, so
 * two requests landing together cannot interleave their renames and lose one
 * another's rows.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const DATA_DIR = path.join(process.cwd(), 'data');

interface Table<T> {
  rows: T[];
  loaded: boolean;
  writing: Promise<void>;
}

interface StoreState {
  tables: Map<string, Table<unknown>>;
}

/* Pinned to globalThis so Next.js hot reload does not drop pending writes. */
const KEY = Symbol.for('sofiafm.store');

function state(): StoreState {
  const g = globalThis as unknown as Record<symbol, StoreState | undefined>;
  g[KEY] ??= { tables: new Map() };
  return g[KEY];
}

function table<T>(name: string): Table<T> {
  const s = state();
  let existing = s.tables.get(name) as Table<T> | undefined;
  if (!existing) {
    existing = { rows: [], loaded: false, writing: Promise.resolve() };
    s.tables.set(name, existing as Table<unknown>);
  }
  return existing;
}

function fileFor(name: string): string {
  return path.join(DATA_DIR, `${name}.json`);
}

async function load<T>(name: string, isRow: (value: unknown) => value is T): Promise<Table<T>> {
  const t = table<T>(name);
  if (t.loaded) return t;

  try {
    const raw = await fs.readFile(fileFor(name), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    /*
     * Validate every row rather than trusting the file. It is editable by hand
     * and survives upgrades, so one bad entry must not take down the endpoint —
     * it is dropped and the rest are kept.
     */
    t.rows = Array.isArray(parsed) ? parsed.filter(isRow) : [];
  } catch {
    // Missing or unreadable: start empty rather than failing the request.
    t.rows = [];
  }
  t.loaded = true;
  return t;
}

async function persist<T>(name: string, t: Table<T>): Promise<void> {
  const target = fileFor(name);
  const temp = `${target}.${process.pid}.tmp`;
  const snapshot = JSON.stringify(t.rows, null, 2);

  t.writing = t.writing.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(temp, snapshot, 'utf8');
    await fs.rename(temp, target);
  });
  return t.writing;
}

export interface StoreTable<T> {
  all: () => Promise<readonly T[]>;
  append: (row: T, cap?: number) => Promise<void>;
}

/**
 * Open a table. `isRow` guards what is read back off disk.
 *
 * `cap` on append keeps a file from growing without limit; the OLDEST rows are
 * dropped, so recent activity always survives.
 */
export function openTable<T>(
  name: string,
  isRow: (value: unknown) => value is T,
): StoreTable<T> {
  return {
    async all() {
      const t = await load(name, isRow);
      return t.rows;
    },
    async append(row: T, cap?: number) {
      const t = await load(name, isRow);
      t.rows.push(row);
      if (cap !== undefined && t.rows.length > cap) {
        t.rows.splice(0, t.rows.length - cap);
      }
      await persist(name, t);
    },
  };
}
