// For the inline (not full-screen) flavours: finished output scrolls away above,
// while a few "live" lines at the bottom (streaming text, spinner, input box)
// are erased and redrawn in place.

import { ansi, truncate } from './term.ts';

export interface Screen {
  readonly cols: number;
  readonly rows: number;
  write(text: string): void;
}

export interface LiveFrame {
  lines: string[];
  /** Where to leave the cursor, relative to the frame; null hides it. */
  cursor: { row: number; col: number } | null;
}

export class LiveRegion {
  private readonly screen: Screen;
  /** How many rows the cursor is below the first live line on screen. */
  private cursorRow = 0;
  /** The live lines as they stand on screen now; null when that is not known. */
  private drawn: string | null = null;

  constructor(screen: Screen) {
    this.screen = screen;
  }

  /**
   * Replace the live lines. Writes nothing when they are already on screen as they should be: a
   * program that waits (at a dialog, at the input box) stays silent, however often it is asked to
   * draw — which is how a terminal's owner can tell waiting from working.
   */
  render(frame: LiveFrame): void {
    const next = this.layout(frame);
    if (next.text === this.drawn) return;
    this.screen.write(ansi.hideCursor + this.erase() + this.commit(next));
  }

  /** Print finished lines above the live lines. */
  print(lines: string[], frame: LiveFrame): void {
    const text = lines.map((line) => line + '\r\n').join('');
    this.screen.write(ansi.hideCursor + this.erase() + text + this.commit(this.layout(frame)));
  }

  /**
   * The screen was cleared, or re-wrapped by a resize: the old live lines
   * cannot be found again, so the next frame starts where the cursor is.
   */
  forget(): void {
    this.cursorRow = 0;
    this.drawn = null;
  }

  private erase(): string {
    return ansi.up(this.cursorRow) + '\r' + ansi.eraseDown;
  }

  /** The text that draws the frame from its first line, and the row it leaves the cursor on. */
  private layout(frame: LiveFrame): { text: string; row: number } {
    const { cols, rows } = this.screen;
    // More lines than the screen has could not be erased again: keep the last ones.
    const skip = Math.max(0, frame.lines.length - (rows - 1));
    const lines = frame.lines.slice(skip).map((line) => truncate(line, cols));
    const last = Math.max(0, lines.length - 1);
    const row = frame.cursor ? Math.max(0, frame.cursor.row - skip) : last;
    const col = frame.cursor ? Math.min(frame.cursor.col, cols - 1) : 0;
    const text = lines.join('\r\n') + ansi.up(last - row) + '\r' + ansi.right(col) + (frame.cursor ? ansi.showCursor : '');
    return { text, row };
  }

  private commit(next: { text: string; row: number }): string {
    this.cursorRow = next.row;
    this.drawn = next.text;
    return next.text;
  }
}

/** For the full-screen flavour: a whole screen is only written when it differs from the one already there. */
export class FrameWriter {
  private readonly screen: Screen;
  private drawn: string | null = null;

  constructor(screen: Screen) {
    this.screen = screen;
  }

  write(frame: string): void {
    if (frame === this.drawn) return;
    this.drawn = frame;
    this.screen.write(frame);
  }

  /** The terminal changed under us (a resize): whatever is asked for next must be written. */
  forget(): void {
    this.drawn = null;
  }
}
