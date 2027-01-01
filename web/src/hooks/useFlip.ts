import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';

/** How a reordered item travels to its new place: a few held steps, not a glide. */
const MOVE_MS = 280;
const MOVE_STEPS = 4;

type Spot = { x: number; y: number };

/**
 * Reordering without a jump. When `order` changes, every child of the list marked with
 * data-flip="<key>" that now sits somewhere else is drawn at its old place and stepped to the
 * new one. Children that are new have no old place and are left alone (they have their own
 * entrance). Positions are the layout's own (offsetLeft/Top), so a move that is still under
 * way does not confuse the next one. `held`: the item in the person's hand, which goes where the
 * pointer goes (useReorder.ts).
 */
export function useFlip(list: RefObject<HTMLElement | null>, order: string, enabled: boolean, held: string | null = null): void {
  const spots = useRef(new Map<string, Spot>());

  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const before = spots.current;
    const after = new Map<string, Spot>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-flip]')) {
      const key = el.dataset['flip'] as string;
      const spot = { x: el.offsetLeft, y: el.offsetTop };
      after.set(key, spot);
      const was = before.get(key);
      if (!enabled || key === held || !was || (was.x === spot.x && was.y === spot.y) || typeof el.animate !== 'function') continue;
      el.animate([{ transform: 'translate(' + (was.x - spot.x) + 'px, ' + (was.y - spot.y) + 'px)' }, { transform: 'none' }], {
        duration: MOVE_MS,
        easing: 'steps(' + MOVE_STEPS + ', end)',
      });
    }
    spots.current = after;
  }, [list, order, enabled, held]);

  // A resized window moves everything without any reordering: remember the new places quietly.
  useLayoutEffect(() => {
    const root = list.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      for (const el of root.querySelectorAll<HTMLElement>('[data-flip]')) spots.current.set(el.dataset['flip'] as string, { x: el.offsetLeft, y: el.offsetTop });
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [list]);
}
