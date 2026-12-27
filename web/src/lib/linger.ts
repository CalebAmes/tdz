// Lists whose items leave with an animation: an item that has gone from the data stays in the
// drawn list for a moment, marked as leaving, where it was. Plain functions, no React, so Node
// can test them (the hook around them is hooks/useLingering.ts).

export type Lingering<T> = {
  key: string;
  item: T;
  /** Gone from the data; drawn only so that it can animate out. */
  leaving: boolean;
  /** When a leaving entry is dropped for good (ms, same clock as `now`); 0 while it is present. */
  until: number;
};

/**
 * The list to draw now: `items` in their order, plus the entries of `prev` that have left and
 * whose time is not up, each kept right after the entry it used to follow.
 */
export function linger<T>(prev: readonly Lingering<T>[], items: readonly T[], keyOf: (item: T) => string, now: number, lingerMs: number): Lingering<T>[] {
  const present = new Set(items.map(keyOf));
  const out: Lingering<T>[] = items.map((item) => ({ key: keyOf(item), item, leaving: false, until: 0 }));
  // walk the old list; a departed entry goes back in after whatever stood before it then
  let before: string | null = null;
  for (const old of prev) {
    if (present.has(old.key)) {
      before = old.key;
      continue;
    }
    const until = old.leaving ? old.until : now + lingerMs;
    if (until <= now) continue;
    const at = before === null ? 0 : out.findIndex((e) => e.key === before) + 1;
    out.splice(at, 0, { key: old.key, item: old.item, leaving: true, until });
    before = old.key;
  }
  return out;
}

/** When the next leaving entry is due to be dropped, or null when none is leaving. */
export function nextExpiry<T>(entries: readonly Lingering<T>[]): number | null {
  const due = entries.filter((e) => e.leaving).map((e) => e.until);
  return due.length ? Math.min(...due) : null;
}
