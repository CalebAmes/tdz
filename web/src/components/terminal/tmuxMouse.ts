// The mouse in a session that runs in tmux. With tmux's mouse mode on, a terminal hands it every
// drag, and what is selected ends up in tmux's own buffer. Here it works as in a terminal without
// tmux: a drag, a double click and a triple click select in the browser, and the selection stays,
// to be copied. tmux still gets the wheel and plain clicks, as a press and a release once it is
// certain that it is one; and with Option (Alt) held, everything, for resizing a pane.
//
// The selection is not xterm's own: that one is switched off while a program tracks the mouse, runs
// across panes, and stays at its place on the screen while the text under it moves on. This one keeps
// to the pane it began in, goes with its text when that is drawn elsewhere, and copies what was
// selected even when it has left the screen, like what has scrolled out of view elsewhere.
import type { Terminal } from '@xterm/xterm';
import type { PaneBox } from '../../../../shared/api.ts';
import { movedBy, paneAt, selectedPieces, textOfPieces, wholeScreen } from './screenSelect.ts';
import type { Grid, Piece, Point, Unit } from './screenSelect.ts';

/** A press that moved less than this is a click. */
const CLICK_SLOP_PX = 4;
/** The mouse this long above the pane while selecting: the person wants what has scrolled off. */
const PAST_TOP_MS = 350;

export type TmuxMouseOptions = {
  /** Is this terminal showing tmux now? If not, the mouse is xterm's. */
  active: () => boolean;
  /** Where the panes are; null when that cannot be known. */
  panes: () => Promise<readonly PaneBox[] | null>;
  /** The selected text may be another. */
  onChange: () => void;
  /** Selecting went on above the top of the pane. In client coordinates: where it began. */
  onPastTop: (x: number, y: number) => void;
};

export type TmuxMouse = {
  /** The selected text, "" for none. */
  text: () => string;
  clear: () => void;
  /** Ends a press that is still going on (the terminal leaves the page). */
  release: () => void;
  dispose: () => void;
};

type Selecting = { down: MouseEvent; anchor: Point; head: Point; unit: Unit; box: PaneBox | null; begun: boolean };

export function enableTmuxMouse(term: Terminal, mount: HTMLElement, options: TmuxMouseOptions): TmuxMouse {
  /** The last pointer to come down was a mouse: a finger's mouse events are left to xterm. */
  let isMouse = false;
  /** An event of our own is on its way to xterm. */
  let replaying = false;
  /** The button is down: selecting (or about to), or everything goes to tmux. */
  let press: 'select' | 'pass' | null = null;
  /** What the selection was made with: to extend it, and to make it again when the panes are known. */
  let made: Selecting | null = null;
  let picked: { pieces: Piece[]; text: string; box: PaneBox } | null = null;
  let pastTop: number | undefined;
  let frame = 0;
  const layer = document.createElement('div');
  layer.className = 'term__picked';

  const screenElement = () => term.element?.querySelector<HTMLElement>('.xterm-screen') ?? null;

  /** The visible screen, each row read once. */
  function gridNow(): Grid {
    const buffer = term.buffer.active;
    const { cols, rows } = term;
    const read = new Map<number, string[]>();
    const cell = buffer.getNullCell();
    return {
      cols,
      rows,
      wrapped: (y) => buffer.getLine(buffer.viewportY + y)?.isWrapped ?? false,
      cells(y) {
        const known = read.get(y);
        if (known) return known;
        const line = buffer.getLine(buffer.viewportY + y);
        const cells = Array.from({ length: cols }, (_, x) => {
          if (!line?.getCell(x, cell)) return ' ';
          return cell.getWidth() === 0 ? '' : cell.getChars() || ' ';
        });
        read.set(y, cells);
        return cells;
      },
    };
  }

  function pointAt(event: MouseEvent): Point {
    const box = screenElement()?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { x: 0, col: 0, y: 0 };
    const x = ((event.clientX - box.left) / box.width) * term.cols;
    const y = Math.floor(((event.clientY - box.top) / box.height) * term.rows);
    if (y < 0) return { x: 0, col: 0, y: 0 };
    if (y >= term.rows) return { x: term.cols, col: term.cols - 1, y: term.rows - 1 };
    return { x: Math.min(term.cols, Math.max(0, Math.round(x))), col: Math.min(term.cols - 1, Math.max(0, Math.floor(x))), y };
  }

  // ---- the selection -----------------------------------------------------------------------

  function draw(pieces: readonly Piece[]) {
    const screen = screenElement();
    if (!screen) return;
    if (layer.parentElement !== screen) screen.append(layer);
    const { cols, rows } = term;
    const bars: { from: number; to: number; top: number; bottom: number }[] = [];
    for (const { y, from, to } of pieces) {
      const above = bars.at(-1);
      if (above && above.from === from && above.to === to && above.bottom === y) above.bottom = y + 1; // (one bar: no seams between rows)
      else bars.push({ from, to, top: y, bottom: y + 1 });
    }
    layer.replaceChildren(
      ...bars
        .filter(({ bottom, top }) => bottom > 0 && top < rows)
        .map(({ from, to, top, bottom }) => {
          const bar = document.createElement('div');
          Object.assign(bar.style, { left: (from / cols) * 100 + '%', right: (1 - to / cols) * 100 + '%', top: (top / rows) * 100 + '%', bottom: (1 - bottom / rows) * 100 + '%' });
          return bar;
        }),
    );
  }

  function pick() {
    if (!made?.begun) return;
    const grid = gridNow();
    const box = made.box ?? wholeScreen(grid);
    const pieces = selectedPieces(grid, box, made.anchor, made.head, made.unit, term.options.wordSeparator ?? ' ');
    picked = pieces.length === 0 ? null : { pieces, text: textOfPieces(grid, box, pieces), box };
    draw(pieces);
    options.onChange();
  }

  function clear() {
    if (term.hasSelection()) term.clearSelection(); // (xterm selects a word for a right click)
    if (press !== 'select') made = null;
    if (!picked) return;
    picked = null;
    draw([]);
    options.onChange();
  }

  /** From here on it is a selection, not a click. */
  function begin(mine: Selecting) {
    mine.begun = true;
    void options.panes().then((panes) => {
      if (made !== mine || !panes) return;
      mine.box = paneAt(panes, mine.anchor);
      pick();
    });
  }

  /** The screen was drawn again: the selection goes where its text is now. */
  function follow() {
    frame = 0;
    if (!picked || !made) return;
    const by = movedBy(gridNow(), picked.box, picked.pieces);
    if (press === 'select') {
      if (by === 0) return;
      made.anchor = { ...made.anchor, y: made.anchor.y + (by ?? 0) };
      pick();
      return;
    }
    if (by === null) return draw([]); // out of sight; the text is still the one to copy
    if (by !== 0) {
      picked.pieces = picked.pieces.map((piece) => ({ ...piece, y: piece.y + by }));
      made.anchor = { ...made.anchor, y: made.anchor.y + by };
      made.head = { ...made.head, y: made.head.y + by };
    }
    draw(picked.pieces);
  }
  function followSoon() {
    if (picked && frame === 0) frame = requestAnimationFrame(follow);
  }

  // ---- the mouse ---------------------------------------------------------------------------

  function stop(event: Event) {
    event.preventDefault();
    event.stopPropagation();
  }

  /** Gives xterm a mouse event as if no modifier had been held (tmux binds a drag and a drag with Alt apart). */
  function replay(type: 'mousedown' | 'mousemove' | 'mouseup', from: MouseEvent) {
    const { clientX, clientY, screenX, screenY, shiftKey } = from;
    const buttons = type === 'mouseup' ? 0 : 1;
    replaying = true;
    screenElement()?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0, buttons, clientX, clientY, screenX, screenY, shiftKey }));
    replaying = false;
  }

  function hold(what: 'select' | 'pass') {
    press = what;
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
  }
  function release() {
    press = null;
    window.clearTimeout(pastTop);
    pastTop = undefined;
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseup', onUp, true);
  }

  const onPointerDown = (event: PointerEvent) => {
    isMouse = event.pointerType === 'mouse';
  };

  function onDown(event: MouseEvent) {
    if (replaying || !isMouse) return;
    const tracked = term.modes.mouseTrackingMode !== 'none';
    // Outside tmux a program that tracks the mouse keeps it, and on a Mac Option selects all the same (Shift
    // elsewhere). Only there: at a shell Option selects a block, and a click with it moves the cursor.
    term.options.macOptionClickForcesSelection = tracked;
    term.options.altClickMovesCursor = !tracked;
    if (!options.active()) return;
    if (press) return stop(event); // another button on top of the one that is down
    if (event.button === 2 && picked?.text) return event.stopPropagation(); // the browser's menu, with its Copy, and not tmux's as well
    if (event.button !== 0 || event.ctrlKey) return;
    stop(event);
    if (event.altKey && tracked) {
      clear();
      hold('pass');
      replay('mousedown', event);
      return;
    }
    term.focus();
    const at = pointAt(event);
    if (event.shiftKey && made && picked) {
      made = { ...made, down: event, head: at };
      hold('select');
      pick();
      return;
    }
    clear();
    made = { down: event, anchor: at, head: at, unit: event.detail >= 3 ? 'line' : event.detail === 2 ? 'word' : 'cell', box: null, begun: false };
    hold('select');
    if (made.unit === 'cell') return;
    begin(made);
    pick();
  }

  function onMove(event: MouseEvent) {
    if (replaying) return;
    if ((event.buttons & 1) === 0) return onUp(event); // let go where the page did not hear of it
    event.stopPropagation();
    if (press === 'pass') return replay('mousemove', event);
    if (!made) return;
    if (!made.begun) {
      if (Math.hypot(event.clientX - made.down.clientX, event.clientY - made.down.clientY) < CLICK_SLOP_PX) return;
      begin(made);
    }
    made.head = pointAt(event);
    pick();
    noteEdge(event);
  }

  /** What is above the top of the pane is in tmux's history, not in this terminal. */
  function noteEdge(event: MouseEvent) {
    const screen = screenElement()?.getBoundingClientRect();
    const above = screen !== undefined && event.clientY < screen.top + (Math.max(0, made?.box?.top ?? 0) / term.rows) * screen.height;
    if (!above) {
      window.clearTimeout(pastTop);
      pastTop = undefined;
    } else {
      pastTop ??= window.setTimeout(() => {
        if (made) options.onPastTop(made.down.clientX, made.down.clientY);
      }, PAST_TOP_MS);
    }
  }

  function onUp(event: MouseEvent) {
    if (replaying || (event.type === 'mouseup' && event.button !== 0)) return;
    event.stopPropagation();
    const passed = press === 'pass';
    release();
    if (passed) return replay('mouseup', event);
    if (!made || made.begun) return;
    // It was a click. (The links on the screen are xterm's, and hear of it like this too.)
    const { down } = made;
    made = null;
    replay('mousedown', down);
    replay('mouseup', down);
  }

  /** While the button is down the wheel would scroll the text away from under the selection. */
  const onWheel = (event: WheelEvent) => {
    if (press === 'select') stop(event);
  };

  /** Cmd+C, and Copy in the browser's menus. */
  function onCopy(event: ClipboardEvent) {
    if (!picked?.text) return;
    event.clipboardData?.setData('text/plain', picked.text);
    stop(event);
  }

  /** xterm has just put the text under the mouse into its text field, for the browser's menu to offer Copy; it did not know of this one. */
  function onContextMenu() {
    if (!isMouse || !picked?.text || !term.textarea) return;
    term.clearSelection();
    term.textarea.value = picked.text;
    term.textarea.select();
  }

  mount.addEventListener('pointerdown', onPointerDown, true);
  mount.addEventListener('mousedown', onDown, true);
  mount.addEventListener('wheel', onWheel, { capture: true, passive: false });
  mount.addEventListener('copy', onCopy, true);
  mount.addEventListener('contextmenu', onContextMenu);
  const drawn = [term.onWriteParsed(followSoon), term.onResize(followSoon)];

  return {
    text: () => picked?.text ?? '',
    clear,
    release,
    dispose() {
      release();
      cancelAnimationFrame(frame);
      mount.removeEventListener('pointerdown', onPointerDown, true);
      mount.removeEventListener('mousedown', onDown, true);
      mount.removeEventListener('wheel', onWheel, true);
      mount.removeEventListener('copy', onCopy, true);
      mount.removeEventListener('contextmenu', onContextMenu);
      for (const handler of drawn) handler.dispose();
      layer.remove();
    },
  };
}
