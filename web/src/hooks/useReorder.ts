import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent, PointerEvent } from 'react';
import type { Session } from '../../../shared/api.ts';
import { sessionName } from '../../../shared/session-name.ts';
import { scrollSpeed, slotAt, withHeld } from '../lib/reorder.ts';
import type { Held } from '../lib/reorder.ts';
import { useSessionActions } from './useSessionActions.ts';

/** A press that moves this far up or down (pixels) is a drag; until then it is a click. */
const DRAG_AFTER = 5;
/** The click that the browser makes of letting go comes at once; a person's next one does not. */
const SWALLOW_MS = 50;

/** For the link in a row: the browser would drag its address. (Saying that it is not draggable makes the press select text instead.) */
export const keepLink = (event: DragEvent) => event.preventDefault();
export const MOVE_KEYS = 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown';

export type Reorder = {
  /** The sessions in the order to draw. */
  shown: readonly Session[];
  /** The one in the person's hand: its row gets the class "is-held". */
  held: string | null;
  /** For the list. */
  handlers: { onPointerDown: (event: PointerEvent<HTMLElement>) => void; onKeyDown: (event: KeyboardEvent<HTMLElement>) => void };
  /** What a move with the keys came to, for a live region. */
  spoken: string;
};

/**
 * Putting the running sessions in order by dragging their rows with a mouse or a pen, or with
 * Alt+Shift+Up and Down on the row that has the focus. Used by every list that offers it.
 *
 * The list has one child per row, marked with data-session="<id>"; the link in it has
 * `keepLink`. While a row is dragged the list is drawn in the
 * order it would get (`shown`), and that row is shifted from its place there to where the pointer
 * is. So whatever happens to the list meanwhile, the rows are always the sessions there are.
 * Touch is not looked at: there a drag scrolls.
 */
export function useReorder(sessions: readonly Session[]): Reorder {
  const { move } = useSessionActions();
  const [held, setHeld] = useState<Held | null>(null);
  const [spoken, setSpoken] = useState('');
  /** Draws the held row where the pointer is. Null while there is none. */
  const carry = useRef<(() => void) | null>(null);
  /** Ends the press that is under way, and puts back what it holds. */
  const drop = useRef<(() => void) | null>(null);

  const latest = useRef({ sessions, move });
  useLayoutEffect(() => {
    latest.current = { sessions, move };
    carry.current?.(); // its place may be another one now
  });
  useEffect(() => () => drop.current?.(), []);

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    const row = (event.target as Element).closest<HTMLElement>('[data-session]');
    const id = row?.dataset['session'];
    if (event.pointerType === 'touch' || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!row || !sessions.some((s) => s.id === id)) return;
    drop.current?.();

    const root = event.currentTarget;
    const { pointerId } = event;
    const from = event.clientY;
    const grip = from - row.getBoundingClientRect().top;
    const hadFocus = document.activeElement; // the press is about to take it
    const listening = new AbortController();
    let y = from;
    let now: Held | null = null;
    let frame = 0;
    let dragged = false;

    const rows = () => [...root.querySelectorAll<HTMLElement>('[data-session]')];

    function start() {
      dragged = true;
      root.setPointerCapture(pointerId);
      if (hadFocus instanceof HTMLElement && hadFocus.isConnected) hadFocus.focus({ preventScroll: true });
      document.documentElement.classList.add('is-reordering');
      carry.current = follow;
      const all = rows().map((el) => el.dataset['session']!);
      now = { id: id!, after: all.slice(all.indexOf(id!) + 1) };
      setHeld(now);
      tick();
    }

    /** Shifts the row to the pointer, but not out of the list nor out of sight. Returns how far down the list it then is. */
    function follow(): number {
      const origin = root.offsetParent === row!.offsetParent ? root.offsetTop : 0;
      const start = root.getBoundingClientRect().top;
      const view = viewOf(root);
      const inSight = Math.max(view.top, Math.min(y - grip, view.bottom - row!.offsetHeight));
      const top = Math.max(0, Math.min(inSight - start, root.offsetHeight - row!.offsetHeight));
      row!.style.transform = 'translateY(' + (top - (row!.offsetTop - origin)) + 'px)';
      return top;
    }

    /** Makes room for it where it is now. */
    function look() {
      const top = follow();
      const all = rows();
      const others = all.filter((el) => el !== row);
      const gap = all.length > 1 ? all[1]!.offsetTop - all[0]!.offsetTop - all[0]!.offsetHeight : 0;
      const after = others.slice(slotAt(top, others.map((el) => el.offsetHeight), gap)).map((el) => el.dataset['session']!);
      if (after.join() === now!.after.join()) return;
      now = { id: id!, after };
      setHeld(now);
    }

    function tick() {
      if (!latest.current.sessions.some((s) => s.id === id)) return putBack(); // it has ended
      scrollAtEdge(root, y);
      look();
      frame = requestAnimationFrame(tick);
    }

    function letGo() {
      cancelAnimationFrame(frame);
      document.documentElement.classList.remove('is-reordering');
      carry.current = null;
      now = null;
      row!.style.transform = '';
      setHeld(null);
    }
    /** (still listening: the button is down, and letting go of it must not open anything) */
    function putBack() {
      if (now) letGo();
    }
    function end() {
      listening.abort();
      drop.current = null;
      putBack();
    }
    drop.current = end;

    function onUp(up: globalThis.PointerEvent) {
      if (up.pointerId !== pointerId) return;
      if (dragged) swallowClick();
      if (now) {
        y = up.clientY;
        look();
        const { sessions: before, move: store } = latest.current;
        const order = withHeld(before, now);
        const at = order.findIndex((s) => s.id === id);
        if (order.some((s, i) => s !== before[i])) void store({ id: id!, before: order[at + 1]?.id ?? null });
      }
      end();
    }
    function onMove(moved: globalThis.PointerEvent) {
      if (moved.pointerId !== pointerId) return;
      if ((moved.buttons & 1) === 0) return end(); // let go where nobody told us
      y = moved.clientY;
      if (!dragged && Math.abs(y - from) >= DRAG_AFTER) start();
    }
    function onKey(pressed: globalThis.KeyboardEvent) {
      if (pressed.key !== 'Escape' || !now) return;
      pressed.preventDefault();
      pressed.stopPropagation(); // not for the terminal
      putBack();
    }
    const { signal } = listening;
    window.addEventListener('pointermove', onMove, { signal });
    window.addEventListener('pointerup', onUp, { signal });
    window.addEventListener('pointercancel', (gone) => gone.pointerId === pointerId && end(), { signal });
    window.addEventListener('keydown', onKey, { signal, capture: true });
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    const id = (event.target as Element).closest<HTMLElement>('[data-session]')?.dataset['session'];
    const at = sessions.findIndex((s) => s.id === id);
    if (at === -1 || held) return;
    event.preventDefault();
    const to = event.key === 'ArrowUp' ? at - 1 : at + 1;
    if (to < 0 || to >= sessions.length) return;
    void move({ id: id!, before: sessions[to > at ? to + 1 : to]?.id ?? null });
    setSpoken(sessionName(sessions[at]!) + ': ' + (to + 1) + ' of ' + sessions.length);
  }
  // the row that was moved with the keys stays in sight
  useLayoutEffect(() => {
    if (spoken !== '') document.activeElement?.closest('[data-session]')?.scrollIntoView({ block: 'nearest' });
  }, [spoken]);

  return { shown: withHeld(sessions, held), held: held?.id ?? null, handlers: { onPointerDown, onKeyDown }, spoken };
}

function swallowClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', swallow, true);
  window.setTimeout(() => window.removeEventListener('click', swallow, true), SWALLOW_MS);
}

/** What the list scrolls in (null: the page), and the part of the window where its rows can be seen. */
function viewOf(list: HTMLElement): { box: HTMLElement | null; top: number; bottom: number } {
  let box = list.parentElement;
  while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
  if (box) return { box, top: box.getBoundingClientRect().top, bottom: box.getBoundingClientRect().bottom };
  const bars = getComputedStyle(document.documentElement); // (base.css: what lies over the page)
  return { box, top: parseFloat(bars.scrollPaddingTop) || 0, bottom: window.innerHeight - (parseFloat(bars.scrollPaddingBottom) || 0) };
}

/** Scrolls while the pointer is near the edge of what can be seen of the list and there is more of it beyond. */
function scrollAtEdge(list: HTMLElement, y: number) {
  const view = viewOf(list);
  const { top, bottom } = list.getBoundingClientRect();
  const by = scrollSpeed(y, view.top, view.bottom);
  const step = by < 0 ? Math.max(by, Math.min(0, top - view.top)) : Math.min(by, Math.max(0, bottom - view.bottom)); // (not further than to its own end)
  if (step !== 0) (view.box ?? window).scrollBy({ top: step, behavior: 'instant' });
}
