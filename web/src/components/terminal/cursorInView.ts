// Keeps the cursor line on screen while part of the terminal is covered.
//
// The terminal does not shrink when the phone's keyboard opens or the compose box grows:
// a resize makes the agents repaint everything (claude and codex reprint the whole
// conversation), and a keyboard goes up and down all the time. Instead the terminal keeps its
// size and its top part slides out of view (Terminal.css: the mount is taller than its box by
// --term-overlap and sits on the box's bottom edge). The agents keep their input line at the
// bottom, so usually nothing else is needed. When the cursor is higher up (a shell on a fresh
// screen), this moves the terminal down just far enough to show the cursor line.
import type { Terminal } from '@xterm/xterm';

/** Moves the mount down so the cursor row is inside the box. Returns a function that stops it. */
export function keepCursorInView(term: Terminal, mount: HTMLElement, cellHeight: () => number): () => void {
  const box = mount.parentElement;
  if (!box) return () => {};
  let shift = 0;
  let frame = 0;

  function place() {
    frame = 0;
    const hidden = mount.offsetHeight - box!.clientHeight;
    let next = 0;
    const cell = cellHeight();
    if (hidden > 0 && cell > 0) {
      const buffer = term.buffer.active;
      const row = buffer.baseY + buffer.cursorY - buffer.viewportY; // cursor row on the visible screen
      if (row >= 0 && row < term.rows) {
        const top = (term.element?.offsetTop ?? 0) + parseFloat(getComputedStyle(term.element ?? mount).paddingTop || '0') + row * cell;
        // one row of context above the cursor when it has to be brought into view
        next = Math.min(hidden, Math.max(0, hidden - top + cell));
      }
    }
    if (next !== shift) {
      shift = next;
      mount.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    }
  }
  function placeSoon() {
    if (!frame) frame = requestAnimationFrame(place);
  }

  const observer = new ResizeObserver(placeSoon);
  observer.observe(box);
  observer.observe(mount);
  const listeners = [term.onCursorMove(placeSoon), term.onScroll(placeSoon), term.onResize(placeSoon)];
  placeSoon();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    for (const l of listeners) l.dispose();
    mount.style.transform = '';
  };
}
