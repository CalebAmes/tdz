import { useEffect, useReducer, useRef } from 'react';
import { linger, nextExpiry } from '../lib/linger.ts';
import type { Lingering } from '../lib/linger.ts';

/**
 * A list for drawing in which items that have left the data stay for `lingerMs`, marked
 * `leaving`, so they can animate out (lib/linger.ts). With `enabled` false (calm mode) nothing
 * lingers: the list is the data.
 */
export function useLingering<T>(items: readonly T[], keyOf: (item: T) => string, lingerMs: number, enabled: boolean): Lingering<T>[] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const last = useRef<Lingering<T>[]>([]);
  const now = performance.now();
  // Derived while rendering, not in an effect: a new item must be in the very first paint.
  // Rendering twice with the same data gives the same list, so this is safe to repeat.
  const shown = linger(enabled ? last.current : [], items, keyOf, now, lingerMs);
  last.current = shown;

  const due = nextExpiry(shown);
  useEffect(() => {
    if (due === null) return;
    const timer = window.setTimeout(redraw, Math.max(0, due - performance.now()) + 1);
    return () => window.clearTimeout(timer);
  }, [due]);
  return shown;
}
