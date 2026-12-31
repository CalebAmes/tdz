// The text being typed into a prompt: editing keys, prompt history, and how the
// text is laid out in a box of a given width.

import type { Key } from './term.ts';
import { stringWidth } from './term.ts';

const segmenter = new Intl.Segmenter();

/** Split into what a user sees as single characters (an emoji with modifiers is one). */
function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

export interface InputLayout {
  lines: string[];
  /** Where the cursor is, in rows and columns of the laid-out lines. */
  row: number;
  col: number;
}

export class LineEditor {
  private chars: string[] = [];
  private cursor = 0;
  private readonly history: string[] = [];
  /** Position in the history while browsing it, with the unfinished text kept aside. */
  private browsing: { index: number; draft: string } | null = null;

  get text(): string {
    return this.chars.join('');
  }

  get isEmpty(): boolean {
    return this.chars.length === 0;
  }

  set(text: string): void {
    this.chars = graphemes(text);
    this.cursor = this.chars.length;
  }

  clear(): void {
    this.set('');
    this.browsing = null;
  }

  /** Take the text out for sending; it becomes the newest history entry. */
  submit(): string {
    const text = this.text;
    if (text.trim() !== '' && this.history[this.history.length - 1] !== text) this.history.push(text);
    this.clear();
    return text;
  }

  /** Apply an editing key. Returns false when the key means nothing to the editor. */
  handle(key: Key): boolean {
    switch (key.name) {
      case 'text':
      case 'paste':
        this.insert(key.text);
        return true;
      case 'newline':
        this.insert('\n');
        return true;
      case 'backspace':
        if (this.cursor > 0) this.chars.splice(--this.cursor, 1);
        return true;
      case 'delete':
        this.chars.splice(this.cursor, 1);
        return true;
      case 'left':
        this.cursor = Math.max(0, this.cursor - 1);
        return true;
      case 'right':
        this.cursor = Math.min(this.chars.length, this.cursor + 1);
        return true;
      case 'word-left':
        this.cursor = this.wordStart();
        return true;
      case 'word-right':
        this.cursor = this.wordEnd();
        return true;
      case 'home':
      case 'ctrl-a':
        this.cursor = 0;
        return true;
      case 'end':
      case 'ctrl-e':
        this.cursor = this.chars.length;
        return true;
      case 'ctrl-u':
        this.chars.splice(0, this.cursor);
        this.cursor = 0;
        return true;
      case 'ctrl-k':
        this.chars.splice(this.cursor);
        return true;
      case 'ctrl-w':
        this.deleteWord();
        return true;
      case 'up':
        this.browse(-1);
        return true;
      case 'down':
        this.browse(1);
        return true;
      default:
        return false;
    }
  }

  /** Lay the text out in lines of at most "width" columns, showing at most "maxRows" around the cursor. */
  layout(width: number, maxRows: number): InputLayout {
    const limit = Math.max(2, width);
    const widthOf = (indexes: number[]) => indexes.reduce((sum, i) => sum + stringWidth(this.chars[i] ?? ''), 0);
    // Each visual row lists the positions of its characters; a line break ends its row.
    const rows: number[][] = [[]];
    this.chars.forEach((ch, index) => {
      let current = rows[rows.length - 1] as number[];
      if (ch !== '\n' && widthOf(current) + stringWidth(ch) > limit) {
        // Wrap at the last space when there is one, else in the middle of the word.
        const space = current.findLastIndex((i) => this.chars[i] === ' ');
        current = ch === ' ' || space === -1 ? [] : current.splice(space + 1);
        rows.push(current);
      }
      current.push(index);
      if (ch === '\n') rows.push([]);
    });
    let row = rows.findIndex((indexes) => indexes.includes(this.cursor));
    let col: number;
    if (row === -1) {
      // The cursor is after the last character.
      row = rows.length - 1;
      col = widthOf(rows[row] ?? []);
      if (col >= limit) {
        rows.push([]);
        [row, col] = [row + 1, 0];
      }
    } else {
      const indexes = rows[row] ?? [];
      col = widthOf(indexes.slice(0, indexes.indexOf(this.cursor)));
    }
    const lines = rows.map((indexes) => indexes.map((i) => this.chars[i]).filter((ch) => ch !== '\n').join(''));
    const start = Math.max(0, row - maxRows + 1);
    return { lines: lines.slice(start, start + maxRows), row: row - start, col };
  }

  private insert(text: string): void {
    const added = graphemes(text.replace(/\r\n?/g, '\n'));
    this.chars.splice(this.cursor, 0, ...added);
    this.cursor += added.length;
  }

  /** Where the word before the cursor starts. */
  private wordStart(): number {
    let start = this.cursor;
    while (start > 0 && /\s/.test(this.chars[start - 1] ?? '')) start--;
    while (start > 0 && !/\s/.test(this.chars[start - 1] ?? '')) start--;
    return start;
  }

  /** Where the word after the cursor ends. */
  private wordEnd(): number {
    let end = this.cursor;
    while (end < this.chars.length && /\s/.test(this.chars[end] ?? '')) end++;
    while (end < this.chars.length && !/\s/.test(this.chars[end] ?? '')) end++;
    return end;
  }

  private deleteWord(): void {
    const start = this.wordStart();
    this.chars.splice(start, this.cursor - start);
    this.cursor = start;
  }

  private browse(direction: -1 | 1): void {
    if (this.browsing === null) {
      if (direction === 1 || this.history.length === 0) return;
      this.browsing = { index: this.history.length, draft: this.text };
    }
    const index = this.browsing.index + direction;
    if (index < 0) return;
    if (index >= this.history.length) {
      this.set(this.browsing.draft);
      this.browsing = null;
      return;
    }
    this.browsing.index = index;
    this.set(this.history[index] ?? '');
  }
}
