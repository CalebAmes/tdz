// The text of the "Select text" view (SelectSheet.tsx): rows of a terminal as whole lines, the
// word or line under the finger, and the same place in another copy of the text. Pure, unit-tested.

/** A piece of a text, as offsets into it. from = to: a place, with nothing to select there. */
export type Span = { from: number; to: number };

/** Lines and boxes drawn with characters: they separate what stands between them. */
const FRAME = '\\u2500-\\u257f';
const SAID = new RegExp('[^\\s' + FRAME + ']');
const WORD_CHARACTER = new RegExp('[^\\s"\'`' + FRAME + ']');
const VERTICAL = /[│┃║╎╏┆┇┊┋╭╮╰╯├┤┼]/;

const tidyLine = (line: string) => line.replace(/\s+$/, '');
/** Without the blanks a program painted at the ends of its lines, and without blank lines at the end. */
export const tidyText = (text: string) => text.split('\n').map(tidyLine).join('\n').replace(/\s+$/, '');

/**
 * The rows of a terminal as text; a row the terminal wrapped continues the line above it. `at`: a
 * character in one of the rows, answered as an offset into the text (its line's end when it is past that).
 */
export function joinRows(rows: readonly { text: string; wrapped: boolean }[], at?: { row: number; offset: number }): { text: string; offset: number | null } {
  const lines: string[] = [];
  let place: { line: number; offset: number } | null = null;
  rows.forEach((row, y) => {
    if (!row.wrapped || lines.length === 0) lines.push('');
    const line = lines.length - 1;
    if (at?.row === y) place = { line, offset: lines[line]!.length + Math.min(at.offset, row.text.length) };
    lines[line] += row.text;
  });
  const tidy = lines.map(tidyLine);
  const text = tidyText(lines.join('\n'));
  if (place === null) return { text, offset: null };
  const { line, offset } = place as { line: number; offset: number };
  const start = tidy.slice(0, line).reduce((sum, one) => sum + one.length + 1, 0);
  return { text, offset: Math.min(text.length, start + Math.min(offset, tidy[line]!.length)) };
}

/** What stands around `offset` on its line, between the vertical lines (of a box, of tmux's panes) on either side of it. */
function pieceAt(text: string, offset: number): Span & { /** the columns it was found between */ left: number; right: number } {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const end = text.indexOf('\n', offset) === -1 ? text.length : text.indexOf('\n', offset);
  let left = offset;
  while (left > start && !VERTICAL.test(text[left - 1]!)) left--;
  let right = offset;
  while (right < end && !VERTICAL.test(text[right]!)) right++;
  let from = left;
  while (from < right && !SAID.test(text[from]!)) from++;
  let to = right;
  while (to > from && !SAID.test(text[to - 1]!)) to--;
  return { from, to, left: left - start, right: right === end ? Infinity : right - start };
}

const OPENING = '([{<';
const CLOSING = ')]}>';

/**
 * What a press at `offset` selects: the word there (a path or an address is one word; quotes, the
 * punctuation after it and brackets around it are not part of it); beside a word, the whole line; on
 * an empty line nothing, and the place is the end of the text above it.
 */
export function spotAt(text: string, offset: number): Span {
  if (offset < text.length && WORD_CHARACTER.test(text[offset]!)) {
    let from = offset;
    while (from > 0 && WORD_CHARACTER.test(text[from - 1]!)) from--;
    let to = offset + 1;
    while (to < text.length && WORD_CHARACTER.test(text[to]!)) to++;
    const whole = { from, to };
    while (from < to && OPENING.includes(text[from]!)) from++;
    for (; to > from; to--) {
      const last = text[to - 1]!;
      const bracket = CLOSING.indexOf(last);
      if (bracket === -1 ? !/[.,;:!?]/.test(last) : text.slice(from, to).includes(OPENING[bracket]!)) break;
    }
    return from < to ? { from, to } : whole;
  }
  const { from, to } = pieceAt(text, offset);
  if (from < to) return { from, to };
  let above = offset;
  while (above > 0 && !SAID.test(text[above - 1]!)) above--;
  return { from: above, to: above };
}

/** How many lines above and below tell one of several equal lines from the others, and how far apart (in characters) neighbours may be. */
const CONTEXT_LINES = 6;
const CONTEXT_REACH = 600;

/**
 * Where `spot` of `text` is in `other`: another copy of the same output, with more above it, and
 * lines whole that are in pieces in `text` (or drawn beside another pane). Null when it is not in there.
 */
export function sameSpot(text: string, spot: Span, other: string): Span | null {
  const probe = spot.from < spot.to ? spot.from : spot.from - 1;
  if (probe < 0) return null;
  const piece = pieceAt(text, probe);
  const words = text.slice(piece.from, piece.to).split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  // (tmux keeps a tab as a tab, the browser's terminal as blanks)
  const needle = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\S\\n]+'), 'g');

  const lines = text.split('\n');
  const at = text.slice(0, piece.from).split('\n').length - 1;
  const neighbours = (step: 1 | -1) =>
    Array.from({ length: CONTEXT_LINES }, (_, i) => lines[at + step * (i + 1)]?.slice(piece.left, piece.right).trim() ?? '').filter((line) => SAID.test(line));
  const above = neighbours(-1);
  const below = neighbours(1);

  let best: { from: number; to: number; score: number } | null = null;
  for (const match of other.matchAll(needle)) {
    const from = match.index;
    const to = from + match[0].length;
    let score = 0;
    let pos = to;
    for (const line of below) {
      const next = other.indexOf(line, pos);
      if (next === -1 || next - pos > CONTEXT_REACH) continue;
      score++;
      pos = next + line.length;
    }
    pos = from;
    for (const line of above) {
      const next = pos === 0 ? -1 : other.lastIndexOf(line, pos - line.length);
      if (next === -1 || pos - next - line.length > CONTEXT_REACH) continue;
      score++;
      pos = next;
    }
    if (!best || score >= best.score) best = { from, to, score }; // of equals the latest
  }
  if (!best) return null;

  // the same characters of the piece, counted without the blanks between words (their number may differ)
  const said = (from: number, to: number) => text.slice(from, to).replace(/\s/g, '').length;
  const nth = (count: number) => {
    let i = best.from;
    for (let left = count; i < best.to; i++) if (!/\s/.test(other[i]!) && left-- === 0) break;
    return i;
  };
  if (spot.from === spot.to) return { from: best.to, to: best.to };
  const from = nth(said(piece.from, spot.from));
  return { from, to: nth(said(piece.from, spot.to) - 1) + 1 };
}
