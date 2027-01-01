// Keyboard shortcuts of the app itself: always Cmd and one key. Never Ctrl: those keys belong to
// the terminal (Ctrl+B is tmux's prefix). They are caught at the window before anything on the
// page sees them, so they work while a terminal has the focus and nothing of them reaches it.
// (Keys for the row that has the focus are the list's own: hooks/useReorder.ts.)
import { useEffect, useRef } from 'react';

/** Whether a key press is Cmd and this key alone. */
export function isCommandKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, key: string): boolean {
  return event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === key; // Caps Lock gives a capital
}

/** Whether this device's keyboard has a Cmd key: elsewhere a shortcut is not advertised. (An iPad says it is a Mac.) */
export const hasCommandKey = () => /Mac|iPad|iPhone/.test(navigator.platform);

/**
 * Whether Cmd with an arrow key means something where the focus is: in a text field it goes to the
 * start or the end, and an open dialog or menu keeps its keys. The terminal has the focus through a
 * hidden text field of its own, which is not one to type in.
 */
export function arrowsTaken(): boolean {
  const focused = document.activeElement;
  if (focused?.closest('.xterm')) return false;
  return focused?.matches('input, textarea, select, [contenteditable="true"]') === true || document.querySelector('dialog[open], [role="dialog"], [role="menu"]') !== null;
}

/**
 * Runs `run` on Cmd+key (`key` in lower case: 'b', 'arrowdown') for as long as the component is
 * mounted. The key is left alone while `run` is null, and for a press on which `taken` says yes.
 */
export function useCommandKey(key: string, run: (() => void) | null, taken?: () => boolean): void {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  const on = run !== null;
  useEffect(() => {
    if (!on) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!isCommandKey(event, key) || taken?.()) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) latest.current?.(); // once per press, however long it is held
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [key, on, taken]);
}
