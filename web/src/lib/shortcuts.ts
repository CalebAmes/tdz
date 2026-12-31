// Keyboard shortcuts of the app itself: always Cmd and one key. Never Ctrl: those keys belong to
// the terminal (Ctrl+B is tmux's prefix). They are caught at the window before anything on the
// page sees them, so they work while a terminal has the focus and nothing of them reaches it.
import { useEffect, useRef } from 'react';

/** Whether a key press is Cmd and this key alone. */
export function isCommandKey(event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, key: string): boolean {
  return event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === key; // Caps Lock gives a capital
}

/** Runs `run` on Cmd+key for as long as the component is mounted. Null: the key is left alone. */
export function useCommandKey(key: string, run: (() => void) | null): void {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  const on = run !== null;
  useEffect(() => {
    if (!on) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!isCommandKey(event, key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) latest.current?.(); // once per press, however long it is held
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [key, on]);
}
