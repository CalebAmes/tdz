// What TDZ remembers about an agent folder, keyed by its absolute path: how to launch it and how
// to show it. A folder nobody has set anything for has no row. Rows are never removed: they cost
// nothing, and a root that was forgotten by mistake gets everything back when it is added again.
import type { Db } from "./database.ts";

export type AgentMeta = {
  profileId: string | null;
  command: string | null;
  note: string;
  color: string | null;
  hidden: boolean;
  /** The project folder last used with this agent (absolute), offered again next time. */
  project: string | null;
  /** The account its sessions start in; null: none in particular. */
  account: string | null;
};
export const NO_META: AgentMeta = { profileId: null, command: null, note: "", color: null, hidden: false, project: null, account: null };

type Row = { path: string; profile_id: string | null; command: string | null; note: string; color: string | null; hidden: number; project: string | null; account: string | null };
const toMeta = (row: Row): AgentMeta => ({ profileId: row.profile_id, command: row.command, note: row.note, color: row.color, hidden: row.hidden === 1, project: row.project, account: row.account });

/** Escapes the LIKE wildcards in a path, for "everything below this folder". */
const likePrefix = (dir: string) => dir.replace(/[\\%_]/g, (char) => "\\" + char) + "/%";

export type AgentMetaStore = ReturnType<typeof createAgentMetaStore>;

export function createAgentMetaStore(db: Db) {
  const byPath = db.prepare("SELECT * FROM agent_meta WHERE path = ?");
  return {
    get(path: string): AgentMeta {
      const row = byPath.get(path) as Row | undefined;
      return row ? toMeta(row) : NO_META;
    },
    /** Every stored row at or below `dir`, by path — one query for a whole listing. */
    below(dir: string): Map<string, AgentMeta> {
      const rows = db.prepare("SELECT * FROM agent_meta WHERE path = ? OR path LIKE ? ESCAPE '\\'").all(dir, likePrefix(dir)) as Row[];
      return new Map(rows.map((row) => [row.path, toMeta(row)]));
    },
    set(path: string, meta: AgentMeta): void {
      db.prepare(`INSERT INTO agent_meta (path, profile_id, command, note, color, hidden, project, account) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET profile_id = excluded.profile_id, command = excluded.command, note = excluded.note, color = excluded.color,
          hidden = excluded.hidden, project = excluded.project, account = excluded.account`)
        .run(path, meta.profileId, meta.command, meta.note, meta.color, meta.hidden ? 1 : 0, meta.project, meta.account);
    },
  };
}
