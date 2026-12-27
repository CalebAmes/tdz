import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { TermHandle, TermState } from './attach.ts';

export type DirectTyping = {
  /** The keyboard is up and typing goes straight into the terminal. */
  active: boolean;
  toggle: () => void;
};

/**
 * Typing straight into the terminal on a touch screen. Off (the default), a tap on the
 * terminal does not raise the keyboard: the compose bar is the way to type. The keyboard key
 * in the key bar turns it on for the agents' own menus and y/n questions, and it ends when
 * the keyboard goes away. `available` is false without a touch screen or without the key
 * bar (no key to switch it): then a tap raises the keyboard as in any terminal.
 */
export function useDirectTyping(handle: RefObject<TermHandle | null>, state: TermState | null, available: boolean): DirectTyping | undefined {
  const [wanted, setWanted] = useState(false);
  const focused = state?.focused === true;
  const attached = state !== null;

  useEffect(() => {
    if (attached) handle.current?.setSoftKeyboard(!available || wanted);
  }, [attached, available, wanted, handle]);
  useEffect(() => {
    if (!focused) setWanted(false); // the keyboard went away (or the focus moved on)
  }, [focused]);

  if (!available) return undefined;
  return {
    active: wanted && focused,
    toggle() {
      const term = handle.current;
      if (!term) return;
      if (wanted && focused) {
        term.blur();
        return;
      }
      // inside the tap, or iOS will not raise the keyboard: allow it, then focus afresh
      // (a terminal that already has the focus would not ask for the keyboard again)
      setWanted(true);
      term.setSoftKeyboard(true);
      term.blur();
      term.focus();
    },
  };
}
