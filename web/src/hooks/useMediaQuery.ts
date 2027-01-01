import { useSyncExternalStore } from 'react';

/** True while the CSS media query matches; re-renders the caller when that changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

/** The layout breakpoint used throughout the CSS: sidebar and two-pane views from 900px up. (Zen mode has its two panes at any width.) */
export const DESKTOP_QUERY = '(min-width: 900px)';
export const useIsDesktop = () => useMediaQuery(DESKTOP_QUERY);
