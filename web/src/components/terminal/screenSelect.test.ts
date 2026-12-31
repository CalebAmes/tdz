import assert from 'node:assert/strict';
import { test } from 'node:test';
import { movedBy, paneAt, selectedPieces, textOfPieces, wholeScreen } from './screenSelect.ts';
import type { Grid, Point, Unit } from './screenSelect.ts';

const SEPARATORS = ' ()[]{}\',"`';
const WIDE = /[\u4e00-\u9fff]/;
/** A screen from its rows; `wrapped`: the rows that go on with the one above. */
function screen(rows: string[], wrapped: number[] = [], cols = Math.max(...rows.map((row) => row.length))): Grid {
  const cells = rows.map((row) => {
    const columns = Array.from(row).flatMap((char) => (WIDE.test(char) ? [char, ''] : [char]));
    return [...columns, ...Array<string>(Math.max(0, cols - columns.length)).fill(' ')];
  });
  return { cols, rows: rows.length, cells: (y) => cells[y] ?? [], wrapped: (y) => wrapped.includes(y) };
}
const at = (x: number, y: number): Point => ({ x, col: x, y });
function select(grid: Grid, from: Point, to: Point, unit: Unit = 'cell', box = wholeScreen(grid)): string {
  return textOfPieces(grid, box, selectedPieces(grid, box, from, to, unit, SEPARATORS));
}

test('a drag selects from edge to edge, in either direction', () => {
  const grid = screen(['one two three', 'four five six', 'seven']);
  assert.equal(select(grid, at(4, 0), at(7, 0)), 'two');
  assert.equal(select(grid, at(7, 0), at(4, 0)), 'two');
  assert.equal(select(grid, at(4, 0), at(4, 1)), 'two three\nfour');
  assert.equal(select(grid, at(4, 1), at(4, 0)), 'two three\nfour');
  assert.equal(select(grid, at(3, 0), at(3, 0)), '');
});

test('no blanks at the ends of the lines, and none for the empty lines after them', () => {
  const grid = screen(['  text   ', '', 'more  ', '      ', '      ']);
  assert.equal(select(grid, at(0, 0), at(9, 4)), '  text\n\nmore');
  assert.equal(select(grid, at(0, 3), at(9, 4)), '', 'blanks alone are nothing to copy');
});

test('a line the terminal wrapped is copied as one, with the blank it was wrapped at', () => {
  const grid = screen(['a long line that goes ', 'on here', 'next'], [1], 22);
  assert.equal(select(grid, at(0, 0), at(22, 2)), 'a long line that goes on here\nnext');
  assert.equal(select(grid, at(3, 1), at(3, 1), 'line'), 'a long line that goes on here');
});

const SPLIT = ['left one     │right one   ', 'left two     │right two   ', 'left three   │right three '];
const LEFT = { left: 0, top: 0, width: 13, height: 3 };
const RIGHT = { left: 14, top: 0, width: 12, height: 3 };

test('a selection stays in the pane it began in', () => {
  const grid = screen(SPLIT);
  const panes = [LEFT, RIGHT];
  assert.equal(paneAt(panes, at(3, 1)), LEFT);
  assert.equal(paneAt(panes, at(14, 1)), RIGHT);
  assert.equal(paneAt(panes, at(13, 1)), null, 'the line between them');
  assert.equal(select(grid, at(5, 0), at(20, 1), 'cell', LEFT), 'one\nleft two');
  assert.equal(select(grid, at(20, 0), at(4, 2), 'cell', RIGHT), 'one\nright two');
  assert.equal(select(grid, at(20, 2), at(20, 0), 'line', RIGHT), 'right one\nright two\nright three');
  assert.equal(select(grid, at(2, 1), at(2, 1), 'line', LEFT), 'left two');
});

test('a floating pane is on top of what it covers', () => {
  const floating = { left: 5, top: 1, width: 10, height: 1 };
  assert.equal(paneAt([LEFT, RIGHT, floating], at(6, 1)), floating);
  assert.equal(paneAt([LEFT, RIGHT, floating], at(6, 0)), LEFT);
});

test('pieces have no part outside the pane, for the highlight', () => {
  const pieces = selectedPieces(screen(SPLIT), RIGHT, at(20, 0), at(4, 2), 'cell', SEPARATORS);
  assert.deepEqual(pieces.map(({ y, from, to }) => [y, from, to]), [[0, 20, 26], [1, 14, 26]]);
});

test('a double click selects a word: a path or an address is one, brackets, quotes and frames end it', () => {
  const grid = screen(['see (src/a-b.ts:12) or "https://x.y/z?q=1"', '│word│']);
  assert.equal(select(grid, at(8, 0), at(8, 0), 'word'), 'src/a-b.ts:12');
  assert.equal(select(grid, at(30, 0), at(30, 0), 'word'), 'https://x.y/z?q=1');
  assert.equal(select(grid, at(4, 0), at(4, 0), 'word'), '(');
  assert.equal(select(grid, at(2, 1), at(2, 1), 'word'), 'word');
  assert.equal(select(grid, at(5, 0), at(1, 0), 'word'), 'see (src/a-b.ts:12', 'dragged on, by whole words');
});

test('a word goes on over a wrapped line, but not over the edge of a pane', () => {
  const grid = screen(['x https://exam', 'ple.com/ab yes'], [1]);
  assert.equal(select(grid, at(5, 0), at(5, 0), 'word'), 'https://example.com/ab');
  assert.equal(select(grid, at(2, 1), at(2, 1), 'word'), 'https://example.com/ab');
  assert.equal(select(grid, at(2, 1), at(2, 1), 'word', { left: 0, top: 0, width: 10, height: 2 }), 'ple.com/ab');
});

test('a wide character is selected whole', () => {
  const grid = screen(['a漢字b'], [], 6);
  assert.equal(select(grid, at(2, 0), at(4, 0)), '漢字');
  assert.equal(select(grid, at(4, 0), at(4, 0), 'word'), 'a漢字b');
});

test('the selection is found again where its text went', () => {
  const before = screen(['$ ls', 'one', 'two', 'three', '$']);
  const box = wholeScreen(before);
  const pieces = selectedPieces(before, box, at(0, 2), at(5, 3), 'cell', SEPARATORS);
  assert.equal(movedBy(before, box, pieces), 0);
  assert.equal(movedBy(screen(['one', 'two', 'three', '$ x', '$']), box, pieces), -1);
  assert.equal(movedBy(screen(['zero', '$ ls', 'one', 'two', 'three']), box, pieces), 1, 'scrolled back');
  assert.equal(movedBy(screen(['three', '$ x', '$ y', '$ z', '$ ']), box, pieces), -3, 'half of it is still there');
  assert.equal(movedBy(screen(['other', 'text', 'on', 'the', 'screen']), box, pieces), null);
});
