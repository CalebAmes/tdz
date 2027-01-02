// Which other account a session goes to when its own is used up, and when there will be one. Only the accounts' own
// numbers count; whether the session can go there is asked before.
import { ROOM_PERCENT } from "../../../shared/api.ts";
import type { UsageLimit, UsageReading } from "../../../shared/api.ts";

/** `reading`: a fresh one; null: there is none (signed out, or it could not be read). */
export type Candidate = { id: string; reading: UsageReading | null };

/** How full its fullest limit is. One for a single model counts as well: which model the session uses is not known. Null: cannot be told. */
function fullest({ reading }: Candidate): number | null {
  const percents = reading?.limits.map(({ percent }) => percent) ?? [];
  return percents.length === 0 || percents.includes(null) ? null : Math.max(...(percents as number[]));
}

/** The account with the most room; of two alike the first. Null: none has enough. */
export function chooseAccount(candidates: readonly Candidate[]): string | null {
  let best: { id: string; full: number } | null = null;
  for (const candidate of candidates) {
    const full = fullest(candidate);
    if (full !== null && full < ROOM_PERCENT && full < (best?.full ?? Infinity)) best = { id: candidate.id, full };
  }
  return best?.id ?? null;
}

/** When the first of them will have room, as far as known: once every limit in the way has reset. Infinity: that is not known of any. */
export function roomAt(candidates: readonly Candidate[]): number {
  const resetOf = ({ resetsAt }: UsageLimit) => (resetsAt === null ? Infinity : Date.parse(resetsAt));
  const times = candidates.map((candidate) => (fullest(candidate) === null ? Infinity : Math.max(...candidate.reading!.limits.filter(({ percent }) => percent! >= ROOM_PERCENT).map(resetOf))));
  return Math.min(Infinity, ...times);
}
