import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { clickFires, createPressGuard } from './pressGuard.ts';

/** Hold this long before a repeating key starts repeating, or a long press counts. */
export const HOLD_MS = 380;
const REPEAT_EVERY_MS = 70;
/** A little buzz on devices that can (Android); iPhones have no web API for it. */
const HAPTIC_MS = 8;
/**
 * The last press any key handled, for telling its echo — the mouse events a browser sends after
 * a touch — from a press of its own. One for the whole page: the echo lands wherever the finger
 * is by then, which need not be the key that was pressed (see pressGuard.ts).
 */
const guard = createPressGuard<Element>();

/**
 * While the calling component is on screen, the echo of a handled press does nothing anywhere
 * but on the pressed key: not on another key that slid under the finger, and not on the terminal
 * behind a tray that has just closed (which would take the focus and raise the phone keyboard).
 * The keys check for themselves as well (onClick below); this is for everything that is not a key.
 */
export function usePressEchoGuard() {
  useEffect(() => {
    const began = () => guard.began();
    const stray = (event: globalThis.MouseEvent) => {
      const target = event.target;
      if (guard.judge(event.timeStamp, (key) => target instanceof Node && key.contains(target)) !== 'stray') return;
      event.preventDefault(); // (of a mousedown: the focus stays where it is)
      event.stopPropagation();
    };
    const echoes = ['mousedown', 'mouseup', 'click'] as const;
    document.addEventListener('pointerdown', began, true);
    for (const type of echoes) document.addEventListener(type, stray, true);
    return () => {
      document.removeEventListener('pointerdown', began, true);
      for (const type of echoes) document.removeEventListener(type, stray, true);
    };
  }, []);
}

export type PressOptions = {
  onPress: () => void;
  /** Fire again and again while held (arrows, backspace). */
  repeat?: boolean;
  /** Fired once when held for HOLD_MS; the release then does nothing more. */
  onLongPress?: () => void;
  /**
   * Fire on the click that follows a tap instead of on the release. For actions that must
   * happen inside what the browser counts as a user gesture, such as focusing a text field so
   * that iOS raises the keyboard (it does for a click; for pointerup that is not certain).
   */
  onClickOnly?: boolean;
  disabled?: boolean;
};

/**
 * Pointer handling for the on-screen keys and the SEND button. A key must never take the
 * focus: the compose box (or the terminal) keeps it, so the phone keyboard stays up. So the
 * press is handled on pointer events with the default action (focus, text selection) cancelled,
 * and the key fires on release, not on touch: the key bar scrolls sideways, and a drag that
 * starts on a key turns into a scroll (pointercancel) without sending anything.
 * Screen readers and keyboards activate with a click that has no pointer behind it; that works too.
 * A tap does one thing: the click a browser sends after it never fires a key a second time, and
 * never fires another key that has moved under the finger meanwhile (pressGuard.ts).
 */
export function usePress({ onPress, repeat = false, onLongPress, onClickOnly = false, disabled = false }: PressOptions) {
  const latest = useRef({ onPress, onLongPress });
  latest.current = { onPress, onLongPress };
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false); // the hold already fired (repeat or long press): release does nothing
  const down = useRef(false);

  function stop(element?: HTMLElement) {
    window.clearTimeout(timer.current);
    window.clearInterval(timer.current);
    timer.current = undefined;
    down.current = false;
    element?.removeAttribute('data-pressed');
  }
  useEffect(() => () => stop(), []);

  function fire(kind: 'press' | 'long') {
    navigator.vibrate?.(HAPTIC_MS);
    if (kind === 'long') latest.current.onLongPress?.();
    else latest.current.onPress();
  }

  return {
    tabIndex: -1,
    disabled,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      event.preventDefault(); // keeps the focus where it is
      guard.began();
      stop();
      down.current = true;
      held.current = false;
      const element = event.currentTarget;
      element.setAttribute('data-pressed', '');
      if (repeat) {
        timer.current = window.setTimeout(() => {
          held.current = true;
          fire('press');
          timer.current = window.setInterval(() => fire('press'), REPEAT_EVERY_MS);
        }, HOLD_MS);
      } else if (onLongPress) {
        timer.current = window.setTimeout(() => {
          held.current = true;
          element.setAttribute('data-held', '');
          fire('long');
        }, HOLD_MS);
      }
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (!down.current) return;
      const element = event.currentTarget;
      guard.released(element, event.timeStamp);
      stop(element);
      element.removeAttribute('data-held');
      if (!held.current && !onClickOnly) fire('press');
    },
    onPointerCancel(event: PointerEvent<HTMLElement>) {
      stop(event.currentTarget);
      event.currentTarget.removeAttribute('data-held');
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      if (event.pointerType === 'mouse') {
        stop(event.currentTarget);
        event.currentTarget.removeAttribute('data-held');
      }
    },
    onMouseDown(event: MouseEvent) {
      event.preventDefault(); // the compatibility mousedown after a touch would move the focus too
    },
    onClick(event: MouseEvent<HTMLElement>) {
      // The echo of a tap — on this key, or of a tap on ANOTHER key that is no longer under the
      // finger — or a click in its own right: a mouse, a keyboard, a screen reader.
      const key = event.currentTarget;
      const echo = guard.judge(event.timeStamp, (pressed) => pressed === key);
      if (!clickFires(echo, { onClickOnly, detail: event.detail })) return;
      if (onClickOnly) fire('press');
      else latest.current.onPress();
    },
    onContextMenu(event: MouseEvent) {
      event.preventDefault(); // a long press is ours, not the browser's menu
    },
  };
}
