// One tap, one key.
//
// After a touch a browser also sends the mouse events an old page would expect — mousedown,
// mouseup, click — and it aims them at whatever is under the finger AT THAT MOMENT. The keys fire
// on the release of the touch itself (usePress.ts), and firing often changes what is on screen:
// a tray closes, a line of text appears and everything above it moves up. The click that follows
// then lands on another key — or on the terminal, which takes the focus and raises the keyboard.
// To that key it looks exactly like a click from a keyboard or a screen reader (no pointer of its
// own behind it), so it fired too: one tap on "scroll" also opened a new tmux window.
//
// So the press itself is remembered here, for everything on the page: the mouse events that
// follow a handled press — until a new press begins, and for at most ECHO_MS — are that press's
// echo. On the pressed key they are harmless (and a key that must act inside a click does so
// there); anywhere else they are strays and do nothing at all.
//
// Pure (pressGuard.test.ts); usePress.ts feeds it and asks it.

/** How long after a handled press its echo may still arrive. (Chromium sends it at once; a slow phone takes its time.) */
export const ECHO_MS = 700;

/**
 * What a mouse event is in relation to the last handled press:
 *   none   nothing to do with it (no press lately, or a new one began since)
 *   own    its echo, on the key that was pressed
 *   stray  its echo, landed somewhere else
 */
export type Echo = 'none' | 'own' | 'stray';

export type PressGuard<Key> = {
  /** A pointer went down somewhere: what follows belongs to this new press, not to the one before. */
  began(): void;
  /** The press on `key` ended at `at` and was dealt with (whether it fired on release, on hold, or waits for its click). */
  released(key: Key, at: number): void;
  /** A mousedown, mouseup or click at `at`. `landedOn(key)`: is it on (or inside) that key? */
  judge(at: number, landedOn: (key: Key) => boolean): Echo;
};

export function createPressGuard<Key>(echoMs = ECHO_MS): PressGuard<Key> {
  let last: { key: Key; at: number } | null = null;
  return {
    began() {
      last = null;
    },
    released(key, at) {
      last = { key, at };
    },
    judge(at, landedOn) {
      if (last === null) return 'none';
      if (at - last.at > echoMs) {
        last = null;
        return 'none';
      }
      return landedOn(last.key) ? 'own' : 'stray';
    },
  };
}

/**
 * Does a click make its key fire? A stray never does. A key that acts on the click instead of
 * the release (`onClickOnly`) fires on its own echo and on any click that is no echo. Every other
 * key has fired on the release already; for it only a click with no pointer behind it counts —
 * `detail` 0: a keyboard or a screen reader activating it.
 */
export function clickFires(echo: Echo, key: { onClickOnly: boolean; detail: number }): boolean {
  if (echo === 'stray') return false;
  if (key.onClickOnly) return true;
  return echo === 'none' && key.detail === 0;
}
