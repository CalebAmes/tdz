import { useCallback, useState } from 'react';
import { readDefaultFontSize } from './theme.ts';

const KEY = 'tdz.term.fontSize';
export const FONT_MIN = 8;
export const FONT_MAX = 28;

function stored(): number | null {
  try {
    const n = Number(localStorage.getItem(KEY));
    return Number.isFinite(n) && n >= FONT_MIN && n <= FONT_MAX ? n : null;
  } catch {
    return null; // storage can be blocked
  }
}

/** The size the terminal will use on this device: the person's choice, else the default for this screen. */
export function currentTermFontSize(): number {
  return stored() ?? readDefaultFontSize();
}

/**
 * Terminal font size for this device, changed with A− / A+ (bump) or a pinch on the terminal
 * (scale), and remembered in localStorage.
 */
export function useTermFontSize(): { fontSize: number; bump: (delta: number) => void; scale: (factor: number) => void } {
  const [fontSize, setFontSize] = useState(currentTermFontSize);
  const change = useCallback((next: (prev: number) => number) => {
    setFontSize((prev) => {
      const size = Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(next(prev))));
      try {
        localStorage.setItem(KEY, String(size));
      } catch {
        // not remembered, still applies now
      }
      return size;
    });
  }, []);
  const bump = useCallback((delta: number) => change((prev) => prev + delta), [change]);
  const scale = useCallback((factor: number) => change((prev) => prev * factor), [change]);
  return { fontSize, bump, scale };
}
