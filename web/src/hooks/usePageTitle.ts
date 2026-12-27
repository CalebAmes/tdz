// What the browser tab is called beyond the section's name: a page that shows one thing (a
// document of the Archive) names it here, and App — the one place that writes document.title —
// puts it in front: "Deploy — Archive · TDZ". One name at a time; it is withdrawn when the page
// that gave it goes away.
import { useEffect, useSyncExternalStore } from 'react';

let current: string | null = null;
const listeners = new Set<() => void>();

function set(title: string | null): void {
  if (current === title) return;
  current = title;
  listeners.forEach((notify) => notify());
}

/** Names the tab after what this page shows, for as long as it is mounted. Null = nothing to add. */
export function usePageTitle(title: string | null): void {
  useEffect(() => {
    if (title === null) return;
    set(title);
    return () => {
      // only if nobody else has named the tab since (the next page's effect may have run first)
      if (current === title) set(null);
    };
  }, [title]);
}

/** For App: the name the current page gave, or null. */
export function useCurrentPageTitle(): string | null {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => current,
  );
}
