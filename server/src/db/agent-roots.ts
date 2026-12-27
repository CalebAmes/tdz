// Agent roots: the folders the person pointed TDZ at. Only the path and a label are stored; what
// is in them is read from disk every time.
import type { Db } from "./database.ts";
import { randomId } from "../ids.ts";

export type RootRow = { id: string; path: string; label: string | null; addedAt: string };
type Row = { id: string; path: string; label: string | null; added_at: string };
const toRoot = (row: Row): RootRow => ({ id: row.id, path: row.path, label: row.label, addedAt: row.added_at });

export type AgentRootStore = ReturnType<typeof createAgentRootStore>;

export function createAgentRootStore(db: Db) {
  return {
    /** In the order they were added. */
    list(): RootRow[] {
      return (db.prepare("SELECT * FROM agent_roots ORDER BY added_at, path").all() as Row[]).map(toRoot);
    },
    find(id: string): RootRow | null {
      const row = db.prepare("SELECT * FROM agent_roots WHERE id = ?").get(id) as Row | undefined;
      return row ? toRoot(row) : null;
    },
    add(path: string, label: string | null): RootRow {
      const root: RootRow = { id: randomId(), path, label, addedAt: new Date().toISOString() };
      db.prepare("INSERT INTO agent_roots (id, path, label, added_at) VALUES (?, ?, ?, ?)").run(root.id, root.path, root.label, root.addedAt);
      return root;
    },
    setLabel(id: string, label: string | null): void {
      db.prepare("UPDATE agent_roots SET label = ? WHERE id = ?").run(label, id);
    },
    remove(id: string): void {
      db.prepare("DELETE FROM agent_roots WHERE id = ?").run(id);
    },
  };
}
