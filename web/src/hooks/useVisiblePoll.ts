import { useEffect, useRef } from 'react';

/**
 * Calls `tick` every `ms` while the page is on screen, and once right away whenever it comes back
 * into view — so a phone that was asleep, or a tab in the background, costs nothing and is fresh the
 * moment it is looked at again. The first call is the caller's own business (its loading effect).
 */
export function useVisiblePoll(tick: () => void, ms: number, active = true): void {
  // the latest callback, so a new closure on every render does not restart the timer
  const latest = useRef(tick);
  latest.current = tick;

  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const start = () => {
      if (timer === undefined) timer = window.setInterval(() => latest.current(), ms);
    };
    const stop = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        latest.current();
        start();
      } else stop();
    };
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ms, active]);
}
