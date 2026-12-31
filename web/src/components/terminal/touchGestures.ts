// Finger gestures on the terminal. xterm.js 6 does nothing with touch, so:
//  - one finger dragged up or down scrolls, with a short glide after the finger lifts:
//      * through the scrollback, for programs on the normal screen (claude, codex, shells);
//      * as mouse-wheel reports, when the program turned on mouse tracking (it then scrolls
//        its own view, e.g. real opencode) — the same thing a mouse wheel does in xterm;
//      * as PgUp / PgDn, for full-screen programs on the alternate screen without mouse
//        tracking: there is no scrollback there, and PgUp/PgDn is the key such programs
//        scroll with (less, fake opencode). xterm would send arrow keys for a wheel there,
//        which in an agent moves through its prompt history instead.
//  - two fingers pinch to change the font size. While pinching the screen is only scaled
//    (cheap, and the session is not resized); the new size is applied once, at the end.
//  - one finger held still opens the text for selecting (onHold): xterm.js draws its own
//    selection with mouse events, which a finger does not produce.
// A tap is left alone: xterm focuses itself (and with a mouse-tracking program, clicks).
import type { Terminal } from '@xterm/xterm';

/** A drag shorter than this is a tap, not a scroll. */
const TAP_SLOP_PX = 6;
/** A finger this long on one spot is a long press (as long as the phone's own)… */
const HOLD_MS = 500;
/** …and one that wandered this far from where it went down is not. */
const HOLD_SLOP_PX = 10;
/** Per-frame slowdown of the glide, and the speed (px per ms) under which it stops. */
const GLIDE_FRICTION = 0.94;
const GLIDE_MIN_SPEED = 0.05;
/** On the alternate screen, one page key per this share of the screen height dragged. */
const PAGE_DRAG_SHARE = 0.4;
/** Pinches smaller than this are taken as accidental. */
const PINCH_MIN_CHANGE = 0.06;

export type GestureOptions = {
  /** Send bytes to the program, as typing would. */
  sendInput: (data: string) => void;
  /** A pinch ended at this scale (1 = unchanged). */
  onPinch: (scale: number) => void;
  /** One finger was held still here. It is still down; the rest of its touch does nothing. */
  onHold: (clientX: number, clientY: number) => void;
};

type Mode = 'scrollback' | 'wheel' | 'pages';

export type TouchGestures = {
  /** Ends a glide still moving the view (the view is about to be moved on purpose). */
  stopGlide: () => void;
  dispose: () => void;
};

export function enableTouchGestures(term: Terminal, surface: HTMLElement, options: GestureOptions): TouchGestures {
  let lastY = 0;
  let lastTime = 0;
  let startX = 0;
  let startY = 0;
  let dragging = false;
  let mode: Mode = 'scrollback';
  let pendingPx = 0; // finger travel not yet turned into whole rows (or pages)
  let speed = 0; // px per ms, positive = finger moving down = towards older output
  let glide = 0;
  let pinch: { startDistance: number; scale: number } | null = null;
  let holdTimer: number | undefined;
  let touching = false;
  let held = false; // this touch was a long press: nothing more comes of it

  function screenElement(): HTMLElement | null {
    return term.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;
  }
  function rowHeight(): number {
    const screen = screenElement();
    return screen && term.rows > 0 ? screen.clientHeight / term.rows : 0;
  }

  function currentMode(): Mode {
    if (term.modes.mouseTrackingMode !== 'none') return 'wheel';
    return term.buffer.active.type === 'alternate' ? 'pages' : 'scrollback';
  }

  /** One mouse-wheel notch at the finger; xterm turns it into the report the program asked for. */
  function wheel(rows: number, clientY: number) {
    const target = term.element;
    const screen = screenElement();
    if (!target || !screen) return;
    const box = screen.getBoundingClientRect();
    const clientX = box.left + box.width / 2;
    for (let i = 0; i < Math.abs(rows); i++) {
      // finger down = wheel up = older content
      target.dispatchEvent(new WheelEvent('wheel', { deltaY: rows > 0 ? -1 : 1, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX, clientY, bubbles: true, cancelable: true }));
    }
  }

  function scrollBy(px: number, clientY: number) {
    if (mode === 'pages') {
      pendingPx += px;
      const page = (screenElement()?.clientHeight ?? 0) * PAGE_DRAG_SHARE;
      if (page <= 0) return;
      while (Math.abs(pendingPx) >= page) {
        options.sendInput(pendingPx > 0 ? '\x1b[5~' : '\x1b[6~');
        pendingPx -= Math.sign(pendingPx) * page;
      }
      return;
    }
    const row = rowHeight();
    if (row <= 0) return;
    pendingPx += px;
    const rows = Math.trunc(pendingPx / row);
    if (rows === 0) return;
    pendingPx -= rows * row;
    if (mode === 'wheel') wheel(rows, clientY);
    else term.scrollLines(-rows);
  }

  function stopGlide() {
    cancelAnimationFrame(glide);
    glide = 0;
  }

  function distance(touches: TouchList): number {
    const [a, b] = [touches[0], touches[1]];
    return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  }

  function showPinch(scale: number, touches?: TouchList) {
    const screen = screenElement();
    if (!screen) return;
    if (scale === 1) {
      screen.style.transform = '';
      screen.style.transformOrigin = '';
      return;
    }
    if (touches?.[0] && touches[1]) {
      const box = screen.getBoundingClientRect();
      const x = (touches[0].clientX + touches[1].clientX) / 2 - box.left;
      const y = (touches[0].clientY + touches[1].clientY) / 2 - box.top;
      screen.style.transformOrigin = x + 'px ' + y + 'px';
    }
    screen.style.transform = 'scale(' + scale + ')';
  }

  function onStart(event: TouchEvent) {
    touching = true;
    window.clearTimeout(holdTimer);
    if (held && event.touches.length > 1) return;
    held = false;
    const gliding = glide !== 0;
    stopGlide();
    if (event.touches.length === 2) {
      dragging = false;
      pinch = { startDistance: distance(event.touches), scale: 1 };
      return;
    }
    const touch = event.touches[0];
    if (event.touches.length !== 1 || !touch) return;
    startX = touch.clientX;
    startY = lastY = touch.clientY;
    lastTime = event.timeStamp;
    dragging = false;
    pendingPx = 0;
    speed = 0;
    if (gliding) return; // the finger that catches a glide is there to stop it
    holdTimer = window.setTimeout(() => {
      held = true;
      options.onHold(startX, startY);
    }, HOLD_MS);
  }

  function onMove(event: TouchEvent) {
    if (held) {
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (pinch) {
      if (event.cancelable) event.preventDefault();
      if (event.touches.length === 2 && pinch.startDistance > 0) {
        pinch.scale = distance(event.touches) / pinch.startDistance;
        showPinch(pinch.scale, event.touches);
      }
      return;
    }
    const touch = event.touches[0];
    if (event.touches.length !== 1 || !touch) return;
    if (Math.hypot(touch.clientX - startX, touch.clientY - startY) >= HOLD_SLOP_PX) window.clearTimeout(holdTimer);
    if (!dragging && Math.abs(touch.clientY - startY) < TAP_SLOP_PX) return;
    if (!dragging) {
      window.clearTimeout(holdTimer);
      dragging = true;
      mode = currentMode();
    }
    if (event.cancelable) event.preventDefault(); // ours now: the page must not scroll or rubber-band underneath
    const dy = touch.clientY - lastY;
    const dt = Math.max(1, event.timeStamp - lastTime);
    speed = 0.7 * (dy / dt) + 0.3 * speed;
    lastY = touch.clientY;
    lastTime = event.timeStamp;
    scrollBy(dy, touch.clientY);
  }

  function onEnd(event: TouchEvent) {
    touching = event.touches.length > 0;
    window.clearTimeout(holdTimer);
    if (held) {
      if (event.cancelable) event.preventDefault(); // or a click follows, on what lies under the finger by now
      return;
    }
    if (pinch) {
      if (event.touches.length > 0) return; // wait for the last finger
      const { scale } = pinch;
      pinch = null;
      showPinch(1);
      if (Math.abs(scale - 1) >= PINCH_MIN_CHANGE) options.onPinch(scale);
      return;
    }
    if (!dragging) return;
    dragging = false;
    if (mode === 'pages') return; // a page is a page: no glide
    let previous = performance.now();
    const step = (now: number) => {
      const dt = now - previous;
      previous = now;
      speed *= GLIDE_FRICTION;
      glide = 0;
      if (Math.abs(speed) < GLIDE_MIN_SPEED) return;
      scrollBy(speed * dt, lastY);
      glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  }

  /** Android reports a long press as a right click, for which xterm.js takes the focus (and so raises the keyboard). */
  function onContextMenu(event: Event) {
    if (!touching) return;
    event.preventDefault();
    event.stopPropagation();
  }

  surface.addEventListener('touchstart', onStart, { passive: true });
  surface.addEventListener('touchmove', onMove, { passive: false });
  surface.addEventListener('touchend', onEnd);
  surface.addEventListener('touchcancel', onEnd);
  surface.addEventListener('contextmenu', onContextMenu, true);
  return {
    stopGlide,
    dispose() {
      window.clearTimeout(holdTimer);
      stopGlide();
      showPinch(1);
      surface.removeEventListener('touchstart', onStart);
      surface.removeEventListener('touchmove', onMove);
      surface.removeEventListener('touchend', onEnd);
      surface.removeEventListener('touchcancel', onEnd);
      surface.removeEventListener('contextmenu', onContextMenu, true);
    },
  };
}
