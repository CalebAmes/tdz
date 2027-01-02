// What the clock remembers of each session across a restart. Rows go with their session (ON DELETE CASCADE).
import type { Session, SessionClock } from "../../../shared/api.ts";
import type { Db } from "../db/database.ts";
import type { PaneRef } from "../tmux/index.ts";

/** (`stays` is said of the session, whatever becomes of its clock) */
export type KeptClock = Omit<SessionClock, "stays">;
export type Kept = {
  clock: KeptClock | null;
  /** The account the session ran in when this was written: what is kept about limits is about that one. */
  account: string | null;
  /** The reset for which nothing goes out by itself any more: it has, or the person said no. */
  spent: string | null;
  /** The reset of the limit that was noticed last. */
  seen: string | null;
  /** When something went out by itself last. */
  sentAt: string | null;
  /** For a session in tmux: the pane that was meant. */
  pane: PaneRef | null;
  /** When another account is looked for, to move it there; null: not. Only while there is a clock about a limit. */
  look: string | null;
  /** See SessionClock. */
  stays: boolean;
  /** Written down before the move begins, so that a restart in the middle knows whose it was. */
  moving: Session["moved"];
  /** The accounts it was moved out of by itself, each with the reset that was the reason: none of these moves it again. Outlives a move and the session's end. */
  left: { account: string; resetsAt: string }[];
  moved: Session["moved"];
  /** When the message that follows a move went out. */
  wentOnAt: string | null;
  /** The reset for which the person said no. */
  refused: string | null;
};
export const NOTHING_KEPT: Kept = { clock: null, account: null, spent: null, seen: null, sentAt: null, pane: null, look: null, stays: false, moving: null, left: [], moved: null, wentOnAt: null, refused: null };

export type ClockStore = ReturnType<typeof createClockStore>;

export function createClockStore(db: Db) {
  const save = db.prepare("INSERT INTO session_clocks (session_id, kept) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET kept = excluded.kept");
  const remove = db.prepare("DELETE FROM session_clocks WHERE session_id = ?");
  return {
    all(): [string, Kept][] {
      return (db.prepare("SELECT session_id, kept FROM session_clocks").all() as { session_id: string; kept: string }[]).map((row) => [row.session_id, { ...NOTHING_KEPT, ...(JSON.parse(row.kept) as Partial<Kept>) }]);
    },
    save: (sessionId: string, kept: Kept) => void save.run(sessionId, JSON.stringify(kept)),
    remove: (sessionId: string) => void remove.run(sessionId),
  };
}
