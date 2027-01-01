// Stops a page with unsaved edits from being left by accident, whichever way out is taken:
//  - a reload or closed tab gets the browser's own question;
//  - a click on one of the app's links is held back and handed to the caller, who asks in the
//    app's own words and then goes where the click wanted (the app uses a plain BrowserRouter, so
//    there is no router-level blocker to lean on; catching the clicks at the document covers every
//    link in the app: the tab bar and sidebar, the cards);
//  - the browser's Back (on an iPhone: the swipe from the edge) cannot be refused, so while there
//    are edits one extra history entry for the same address — a sentinel — sits on top. Back then
//    only pops the sentinel: the page stays, and the caller asks. "Stay" puts the sentinel back;
//    "leave" goes back once more, for real. The sentinel exists only while there are edits: with
//    none, Back, Forward and the in-app arrow behave exactly as on any other page.
import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

/** Where an attempt to leave was heading: a place in the app, or wherever the browser's Back leads. */
export type Leaving = { kind: 'link'; to: string } | { kind: 'back' };

export type UnsavedGuard = {
  /** Go through with it: the person chose to lose the edits. */
  leave: (leaving: Leaving) => void;
  /** Stay on the page: the guard is put back for the next attempt. */
  stay: (leaving: Leaving) => void;
};

/** Marks the sentinel entry in history.state, beside what the router keeps there. */
const SENTINEL = 'tdzUnsaved';

/** Set while a page has unsaved edits. */
let guard: ((leaving: Leaving) => void) | null = null;
/** For a way out that is not a link (zen mode): true when there are edits, and the person is being asked. */
export function askBeforeLeaving(to: string): boolean {
  guard?.({ kind: 'link', to });
  return guard !== null;
}

export function useUnsavedGuard(dirty: boolean, onLeaveAttempt: (leaving: Leaving) => void): UnsavedGuard {
  const navigate = useNavigate();
  const latest = useRef({ dirty, onLeaveAttempt });
  latest.current = { dirty, onLeaveAttempt };
  const sentinel = useRef({
    /** The sentinel is the current history entry. */
    on: false,
    /** The address it was pushed for. */
    href: '',
    /** history.back() calls of our own whose popstate has not arrived yet (it arrives later, as a task). */
    ownBacks: 0,
    /** A navigation held until those have arrived, so it lands on top of the right entry. */
    then: null as (() => void) | null,
    /** The person chose to leave: no more questions on the way out. */
    leaving: false,
  });

  const arm = useCallback(() => {
    const s = sentinel.current;
    if (s.on) return;
    history.pushState({ ...(history.state as object | null), [SENTINEL]: true }, '');
    s.on = true;
    s.href = location.href;
  }, []);

  // The sentinel goes when the edits go (saved, or undone), so a clean page has nothing extra in its history.
  const disarm = useCallback(() => {
    const s = sentinel.current;
    if (!s.on) return;
    s.on = false;
    if (location.href !== s.href) return; // already somewhere else: nothing of ours on top
    s.ownBacks++;
    history.back();
  }, []);

  useEffect(() => {
    const onPop = () => {
      const s = sentinel.current;
      if (s.ownBacks > 0) {
        s.ownBacks--;
        if (s.ownBacks === 0 && s.then) {
          const run = s.then;
          s.then = null;
          run();
        }
        return;
      }
      if (!s.on) return;
      // Back took the sentinel off: the page is still here, on its own entry
      s.on = false;
      if (latest.current.dirty && location.href === s.href) latest.current.onLeaveAttempt({ kind: 'back' });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!dirty) return;
    arm();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!sentinel.current.leaving) event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank' || anchor.origin !== location.origin) return;
      const to = anchor.pathname + anchor.search + anchor.hash;
      if (to === location.pathname + location.search + location.hash) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onLeaveAttempt({ kind: 'link', to });
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', onClick, true);
    guard = (leaving) => latest.current.onLeaveAttempt(leaving);
    return () => {
      guard = null;
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', onClick, true);
      disarm();
    };
  }, [dirty, arm, disarm]);

  const leave = useCallback(
    (leaving: Leaving) => {
      const s = sentinel.current;
      s.leaving = true;
      if (leaving.kind === 'back') {
        history.back(); // the sentinel is already gone: this is the Back the person asked for
        return;
      }
      // the destination takes the sentinel's place, so Back from there returns to this page once, as without a guard
      const replace = s.on;
      s.on = false;
      const go = () => navigate(leaving.to, { replace });
      if (s.ownBacks > 0) s.then = go;
      else go();
    },
    [navigate],
  );

  const stay = useCallback(
    (leaving: Leaving) => {
      if (leaving.kind === 'back' && latest.current.dirty) arm();
    },
    [arm],
  );

  return { leave, stay };
}
