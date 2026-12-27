// Attention that stands, kept across a server restart — so that a script waiting for review, or a
// finished turn, is not silently forgotten, and "needs you since 10:02" stays true.
// One row per session that has one; rows go with their session (ON DELETE CASCADE).
import type { Attention } from "../../../shared/api.ts";
import type { Db } from "../db/database.ts";

export type StoredAttention = {
  sessionId: string;
  attention: Attention;
  /** The question has been seen on the session's screen (see attention.ts). */
  seen: boolean;
};

export type AttentionStore = {
  all(): StoredAttention[];
  save(stored: StoredAttention): void;
  remove(sessionId: string): void;
};

type Row = { session_id: string; kind: string; source: string; at: string; message: string; seen: number };

export function createAttentionStore(db: Db): AttentionStore {
  const save = db.prepare(`INSERT INTO session_attention (session_id, kind, source, at, message, seen) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET kind = excluded.kind, source = excluded.source, at = excluded.at, message = excluded.message, seen = excluded.seen`);
  const remove = db.prepare("DELETE FROM session_attention WHERE session_id = ?");
  return {
    all() {
      const rows = db.prepare("SELECT * FROM session_attention").all() as Row[];
      // Only what this version understands; anything else is as if it had not been stored.
      return rows
        .filter((row) => (row.kind === "needs-input" || row.kind === "turn-done") && (row.source === "hook" || row.source === "screen"))
        .map((row) => ({ sessionId: row.session_id, attention: { kind: row.kind, source: row.source, at: row.at, message: row.message } as Attention, seen: row.seen === 1 }));
    },
    save({ sessionId, attention, seen }) {
      save.run(sessionId, attention.kind, attention.source, attention.at, attention.message, seen ? 1 : 0);
    },
    remove(sessionId) {
      remove.run(sessionId);
    },
  };
}
