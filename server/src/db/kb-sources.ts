// Knowledge bases registered on their own (not the kb folder of an agent): path and label.
import type { Db } from "./database.ts";
import { randomId } from "../ids.ts";

export type KbSourceRow = { path: string; label: string | null; addedAt: string };
type Row = { id: string; path: string; label: string | null; added_at: string };

export type KbSourceStore = ReturnType<typeof createKbSourceStore>;

export function createKbSourceStore(db: Db) {
  return {
    list(): KbSourceRow[] {
      return (db.prepare("SELECT * FROM kb_sources ORDER BY added_at, path").all() as Row[]).map((row) => ({ path: row.path, label: row.label, addedAt: row.added_at }));
    },
    add(path: string, label: string | null): void {
      db.prepare("INSERT INTO kb_sources (id, path, label, added_at) VALUES (?, ?, ?, ?)").run(randomId(), path, label, new Date().toISOString());
    },
    remove(path: string): void {
      db.prepare("DELETE FROM kb_sources WHERE path = ?").run(path);
    },
  };
}
