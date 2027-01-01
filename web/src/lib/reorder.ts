// Putting a list in order by hand, as rules: where a dragged row would land, and the list as it is
// drawn meanwhile. The pointer, the keys and the drawing are in hooks/useReorder.ts.
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.

/** A row in the person's hand, and the ids of the rows after it. */
export type Held = { id: string; after: readonly string[] };

/**
 * Where a row whose top edge is at `top` belongs among the others (0: first): the place it would
 * be drawn at that is nearest to it. `heights`: of the other rows, in order.
 */
export function slotAt(top: number, heights: readonly number[], gap: number): number {
  let edge = 0;
  let slot = 0;
  for (const height of heights) {
    if (top <= edge + (height + gap) / 2) break;
    edge += height + gap;
    slot++;
  }
  return slot;
}

/**
 * The items with the held one where the hand has it: before the first of those after it that is
 * still there, else at the end. The others keep the order they have, also ones that came meanwhile.
 */
export function withHeld<T extends { id: string }>(items: readonly T[], held: Held | null): readonly T[] {
  const item = held && items.find((i) => i.id === held.id);
  if (!item) return items;
  const others = items.filter((i) => i !== item);
  const next = held.after.find((id) => others.some((i) => i.id === id));
  const at = next === undefined ? others.length : others.findIndex((i) => i.id === next);
  return others.toSpliced(at, 0, item);
}

/** How fast a list scrolls (pixels per frame) under a pointer at `y`, between its edges `top` and `bottom`: only near them, and the nearer the faster. */
export function scrollSpeed(y: number, top: number, bottom: number): number {
  const edge = Math.min(EDGE, (bottom - top) / 4);
  if (y < top + edge) return -Math.ceil(Math.min(1, (top + edge - y) / edge) * FASTEST);
  if (y > bottom - edge) return Math.ceil(Math.min(1, (y - (bottom - edge)) / edge) * FASTEST);
  return 0;
}
const EDGE = 48;
const FASTEST = 12;
