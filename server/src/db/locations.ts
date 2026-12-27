// Locations: folders sessions were started in, remembered for the launch form.
import { statSync } from "node:fs";
import type { Location } from "../../../shared/api.ts";
import { notFound } from "../errors.ts";
import { randomId } from "../ids.ts";
import { displayPath } from "../paths.ts";
import type { Db } from "./database.ts";

type Row = { id: string; path: string; last_used_at: string };

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export type LocationStore = ReturnType<typeof createLocationStore>;

export function createLocationStore(db: Db) {
  return {
    /** Most recently used first. */
    list(): Location[] {
      const rows = db.prepare("SELECT * FROM locations ORDER BY last_used_at DESC, path").all() as Row[];
      return rows.map((row) => ({ id: row.id, path: row.path, display: displayPath(row.path), lastUsedAt: row.last_used_at, exists: isDirectory(row.path) }));
    },
    /** Remembers `path` (an absolute directory) as used just now. */
    touch(path: string, now = new Date()): void {
      db.prepare("INSERT INTO locations (id, path, last_used_at) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET last_used_at = excluded.last_used_at").run(randomId(), path, now.toISOString());
    },
    /** Forgets the entry. The folder itself is never touched. */
    remove(id: string): void {
      const result = db.prepare("DELETE FROM locations WHERE id = ?").run(id);
      if (result.changes === 0) throw notFound("location");
    },
  };
}
