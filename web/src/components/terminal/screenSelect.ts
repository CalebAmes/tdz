// What a drag, a double click or a triple click selects on a screen that a multiplexer drew (tmux):
// text in panes beside each other, which scrolls by being drawn again somewhere else. In cells, with
// (0, 0) at the top left. Pure, unit-tested; tmuxMouse.ts has the mouse and draws the selection.
import type { PaneBox } from '../../../../shared/api.ts';
import { tidyText } from './selectText.ts';

/** The screen. `cells`: what stands in each column of a row; the second half of a wide character is ''. */
export type Grid = {
  cols: number;
  rows: number;
  cells: (y: number) => readonly string[];
  /** The row goes on with the line above it. */
  wrapped: (y: number) => boolean;
};

/** Where the mouse is: `x` the nearest edge between two cells, `col` the cell it is in. */
export type Point = { x: number; col: number; y: number };
export type Unit = 'cell' | 'word' | 'line';
type Edge = { x: number; y: number };
/** The selected part of one row, with its text as it stands there. */
export type Piece = { y: number; from: number; to: number; text: string };

export const wholeScreen = (grid: Pick<Grid, 'cols' | 'rows'>): PaneBox => ({ left: 0, top: 0, width: grid.cols, height: grid.rows });

/** The pane a point is in: the one on top, which comes last. Null on the lines between them and tmux's status line. */
export function paneAt(panes: readonly PaneBox[], { col, y }: Point): PaneBox | null {
  return panes.findLast((p) => col >= p.left && col < p.left + p.width && y >= p.top && y < p.top + p.height) ?? null;
}

/** Only of a pane as wide as the screen is it known which rows are one line: tmux then lets the terminal wrap them. */
const goesOn = (grid: Grid, box: PaneBox, y: number) => box.left <= 0 && box.left + box.width >= grid.cols && y > box.top && y < box.top + box.height && grid.wrapped(y);

const FRAME = /[\u2500-\u257f]/;
type Kind = 'blank' | 'word' | 'mark';
function kindOf(char: string, separators: string): Kind {
  if (/^\s*$/.test(char)) return 'blank';
  return separators.includes(char) || FRAME.test(char) ? 'mark' : 'word';
}

/** The word (or the blanks) at a cell; a bracket, a quote or a line of a frame is on its own. */
function wordAt(grid: Grid, box: PaneBox, { col, y }: Point, separators: string): [Edge, Edge] {
  const row = clampTo(y, box.top, box.height);
  const at = clampTo(col, box.left, box.width);
  const cells = (r: number) => grid.cells(r);
  /** What the character in this cell is; the second half of a wide one is as its first. */
  const kind = (r: number, x: number): Kind => kindOf(cells(r)[x] === '' ? (cells(r)[x - 1] ?? '') : (cells(r)[x] ?? ''), separators);
  const wanted = kind(row, at);
  let [start, end]: [Edge, Edge] = [{ x: at, y: row }, { x: at + 1, y: row }];
  if (wanted === 'mark') return [start, end];
  for (;;) {
    if (start.x > box.left && kind(start.y, start.x - 1) === wanted) start = { x: start.x - 1, y: start.y };
    else if (wanted === 'word' && start.x === box.left && goesOn(grid, box, start.y) && kind(start.y - 1, grid.cols - 1) === wanted) start = { x: grid.cols - 1, y: start.y - 1 };
    else break;
  }
  const right = box.left + box.width;
  for (;;) {
    if (end.x < right && kind(end.y, end.x) === wanted) end = { x: end.x + 1, y: end.y };
    else if (wanted === 'word' && end.x === right && goesOn(grid, box, end.y + 1) && kind(end.y + 1, 0) === wanted) end = { x: 1, y: end.y + 1 };
    else break;
  }
  return [start, end];
}
const clampTo = (n: number, from: number, length: number) => Math.min(from + length - 1, Math.max(from, n));

function lineAt(grid: Grid, box: PaneBox, y: number): [Edge, Edge] {
  let first = clampTo(y, box.top, box.height);
  let last = first;
  while (goesOn(grid, box, first)) first--;
  while (goesOn(grid, box, last + 1)) last++;
  return [{ x: 0, y: first }, { x: grid.cols, y: last }];
}

const before = (a: Edge, b: Edge) => a.y < b.y || (a.y === b.y && a.x < b.x);

/** What is selected between where the button went down and where the mouse is, row by row, and nothing outside `box`. */
export function selectedPieces(grid: Grid, box: PaneBox, anchor: Point, head: Point, unit: Unit, separators: string): Piece[] {
  const reach = (point: Point): [Edge, Edge] => (unit === 'cell' ? [point, point] : unit === 'word' ? wordAt(grid, box, point, separators) : lineAt(grid, box, point.y));
  const [a, b] = [reach(anchor), reach(head)];
  const start = before(b[0], a[0]) ? b[0] : a[0];
  const end = before(a[1], b[1]) ? b[1] : a[1];
  const pieces: Piece[] = [];
  for (let y = Math.max(start.y, box.top, 0); y <= Math.min(end.y, box.top + box.height - 1, grid.rows - 1); y++) {
    const cells = grid.cells(y);
    let from = Math.max(y === start.y ? start.x : 0, box.left, 0);
    let to = Math.min(y === end.y ? end.x : grid.cols, box.left + box.width, grid.cols);
    if (from >= to) continue;
    if (cells[from] === '' && from > 0) from--; // a wide character is selected whole
    if (cells[to] === '' && to < grid.cols) to++;
    pieces.push({ y, from, to, text: cells.slice(from, to).join('') });
  }
  return pieces;
}

/** The text to copy: without the blanks at the ends of the lines, and a line the terminal wrapped in one piece. */
export function textOfPieces(grid: Grid, box: PaneBox, pieces: readonly Piece[]): string {
  let text = '';
  pieces.forEach((piece, i) => {
    const above = pieces[i - 1];
    if (above) text += above.y === piece.y - 1 && goesOn(grid, box, piece.y) ? '' : '\n';
    text += piece.text;
  });
  return tidyText(text.replaceAll('\u00a0', ' '));
}

/**
 * How many rows down (up: negative) the selected text is now, after the program drew the screen again:
 * the nearest place with the same text in the same columns, as far as it still shows. Null when it is nowhere.
 */
export function movedBy(grid: Grid, box: PaneBox, pieces: readonly Piece[]): number | null {
  const top = Math.max(0, box.top);
  const bottom = Math.min(grid.rows, box.top + box.height);
  const isAt = (by: number) => {
    let said = false;
    for (const { y, from, to, text } of pieces) {
      if (y + by < top || y + by >= bottom) continue;
      if (grid.cells(y + by).slice(from, to).join('') !== text) return false;
      said ||= text.trim() !== '';
    }
    return said;
  };
  if (isAt(0)) return 0;
  const [first, last] = [pieces[0], pieces.at(-1)];
  if (!first || !last) return null;
  const reach = Math.max(Math.abs(last.y - top), Math.abs(bottom - 1 - first.y));
  for (let by = 1; by <= reach; by++) {
    if (isAt(-by)) return -by;
    if (isAt(by)) return by;
  }
  return null;
}
