// The order of the sessions, which the person makes by moving one at a time ("place" in shared/api.ts).
// Used by the server, which keeps it, and by the app, which shows a move before the server has answered.
import type { Session } from "./api.ts";

/** One move: session `id` goes right above session `before`, or below all the running ones (null). */
export type Move = { id: string; before: string | null };

type Placed = Pick<Session, "id" | "status" | "place">;

/** The running sessions are the ones the person puts in order. */
export const isRunning = ({ status }: Pick<Session, "status">): boolean => status === "starting" || status === "running";

/**
 * The places that change with a move, by session id: those of the sessions between where it was
 * and where it goes, and its own. They trade the numbers they have, so the rest stays untouched.
 * Ended sessions are passed like any other: they have a place to come back to. Nothing changes
 * when one of the two sessions is not there (any more).
 */
export function movedPlaces(sessions: readonly Placed[], { id, before }: Move): Map<string, number> {
  const order = [...sessions].sort((a, b) => b.place - a.place);
  const places = order.map((s) => s.place);
  const from = order.findIndex((s) => s.id === id);
  const [moved] = from === -1 ? [] : order.splice(from, 1);
  const to = before === null ? order.findLastIndex(isRunning) + 1 : order.findIndex((s) => s.id === before);
  if (!moved || to === -1) return new Map();
  order.splice(to, 0, moved);
  return new Map(order.flatMap((s, i) => (s.place === places[i] ? [] : [[s.id, places[i]!] as const])));
}
