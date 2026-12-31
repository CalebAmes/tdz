// The terminals of the sessions that were on screen before the present one. They stay attached in
// the background (attach.ts, hide and show), so going back to such a session shows it at once.
// The most recently used ones are kept; there is no time limit. Only a terminal that has a screen
// to show and a session that goes on is worth keeping: any other is disposed, and made anew when
// its session is opened again.
import type { TermHandle } from './attach.ts';

/** How many stay in the background: each holds up to 5000 lines of text and a connection. */
const KEPT_MAX = 8;
/** On a touch screen: iOS ends pages that use much memory, and one goes back and forth between two or three there. */
const KEPT_MAX_TOUCH = 3;

type Keepable = Pick<TermHandle, 'hide' | 'dispose'>;

export type Shelf<T extends Keepable> = {
  /** The terminal kept for a session, without taking it. */
  peek: (id: string) => T | undefined;
  /** Hands it out; from then on it is the caller's. */
  take: (id: string) => T | undefined;
  /** The session leaves the screen: its terminal is kept, or disposed. */
  put: (id: string, terminal: T) => void;
};

export function createShelf<T extends Keepable>(max: () => number): Shelf<T> {
  const kept = new Map<string, T>(); // in the order they left the screen

  function drop(id: string, terminal: T) {
    if (kept.get(id) === terminal) kept.delete(id);
    terminal.dispose();
  }

  return {
    peek: (id) => kept.get(id),
    take(id) {
      const terminal = kept.get(id);
      kept.delete(id);
      return terminal;
    },
    put(id, terminal) {
      const older = kept.get(id);
      if (older) drop(id, older);
      if (!terminal.hide(() => drop(id, terminal))) return terminal.dispose();
      kept.set(id, terminal);
      for (const [oldest, itsTerminal] of kept) {
        if (kept.size <= max()) break;
        drop(oldest, itsTerminal);
      }
    },
  };
}

export const keptTerminals = createShelf<TermHandle>(() => (window.matchMedia('(pointer: coarse)').matches ? KEPT_MAX_TOUCH : KEPT_MAX));
