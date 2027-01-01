// The database: one SQLite file, <dataDir>/tdz.db, through Node's built-in driver.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.ts";
import type { Migration } from "./migrations.ts";

export type Db = DatabaseSync;

/** Loads node:sqlite without its "experimental feature" warning — that one only; every other warning still shows. */
function loadSqlite(): typeof import("node:sqlite") {
  const original = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (text.startsWith("SQLite is an experimental feature")) return;
    (original as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return process.getBuiltinModule("node:sqlite");
  } finally {
    process.emitWarning = original;
  }
}

const sqlite = loadSqlite();

/** Runs `fn` in a transaction: all of it is stored, or none of it. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function userVersion(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

/** Applies the migration steps this database has not seen yet. Step N leaves user_version at N. */
export function migrate(db: Db, steps: readonly Migration[] = MIGRATIONS): void {
  const from = userVersion(db);
  if (from > steps.length) {
    throw new Error(`The database is at version ${from}, newer than this TDZ (${steps.length}). Update TDZ or use another data directory.`);
  }
  for (let version = from + 1; version <= steps.length; version++) {
    transaction(db, () => {
      steps[version - 1]!(db, from === 0);
      db.exec(`PRAGMA user_version = ${version}`);
    });
  }
}

/** Opens (creating if needed) and migrates the database at `path`; ":memory:" gives a throwaway one. */
export function openDatabase(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new sqlite.DatabaseSync(path);
  // WAL: readers never block the writer, and a killed server cannot leave a half-written file.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000");
  migrate(db);
  return db;
}
