// Finds the place someone had scrolled up to again, after a snapshot has replaced the text.
// Lines may have been added below since, and old ones dropped at the top, so neither the distance
// from the top nor the one from the bottom can be trusted: the text itself is looked for.
// Plain TypeScript with no browser or xterm imports, so Node can run its tests directly.

export type ScrollPlace = {
  /** The first line of the view, counted from the oldest one. */
  top: number;
  /** How far that is above the live screen. */
  above: number;
  /** What the view showed, from its first line on: only lines that had left the live screen, for those do not change any more. */
  rows: readonly string[];
};

/** So many lines tell a place apart; more would only take longer. */
export const PLACE_ROWS = 12;

/**
 * The line at which the view should start in `lines` (the new scrollback, without the live screen).
 * Where the same text is there several times, the place nearest to the old one. When it is not
 * there at all (dropped, or wrapped anew at another width), as far above the live screen as before.
 */
export function findPlace(place: ScrollPlace, lines: readonly string[]): number {
  const size = place.rows.length;
  let best: number | null = null;
  for (let at = 0; at + size <= lines.length; at++) {
    if (best !== null && Math.abs(at - place.top) >= Math.abs(best - place.top)) continue;
    if (place.rows.every((row, i) => lines[at + i] === row)) best = at;
  }
  return best ?? Math.max(0, lines.length - place.above);
}
