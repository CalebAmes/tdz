// A view of the emulator that never shows more columns than the terminal has.
//
// xterm keeps cells beyond the right edge when the terminal gets narrower, in any buffer it does not
// re-wrap — the alternate screen, i.e. every full-screen program. It never draws them, but its lines
// still report their old length, and the serialize addon writes out whole lines. A snapshot taken
// after a resize to fewer columns then carried leftovers of the old, wider screen, which a
// re-attaching viewer wrapped onto extra lines. Everything that reads the screen on the host's
// behalf goes through this view instead, and so sees what a live viewer sees.

import type { IBuffer, IBufferLine, Terminal } from "@xterm/headless";

/** `line`, cut off at `cols`. */
export function clipLine(line: IBufferLine, cols: number): IBufferLine {
  if (line.length <= cols) return line;
  return {
    get isWrapped() {
      return line.isWrapped;
    },
    length: cols,
    getCell: (x, cell) => (x < cols ? line.getCell(x, cell) : undefined),
    translateToString: (trimRight, startColumn, endColumn) =>
      line.translateToString(trimRight, startColumn, Math.min(endColumn ?? cols, cols)),
  };
}

function clipBuffer(buffer: IBuffer, term: Terminal): IBuffer {
  return {
    get type() {
      return buffer.type;
    },
    get cursorX() {
      return buffer.cursorX;
    },
    get cursorY() {
      return buffer.cursorY;
    },
    get viewportY() {
      return buffer.viewportY;
    },
    get baseY() {
      return buffer.baseY;
    },
    get length() {
      return buffer.length;
    },
    getLine: (y) => {
      const line = buffer.getLine(y);
      return line && clipLine(line, term.cols);
    },
    getNullCell: () => buffer.getNullCell(),
  };
}

/** The terminal as an addon should see it: itself in every respect, except that lines end at the right edge. */
export function clippedTerminal(term: Terminal): Terminal {
  return new Proxy(term, {
    get(target, property) {
      if (property === "buffer") {
        const buffers = target.buffer;
        return {
          get active() {
            return clipBuffer(buffers.active, target);
          },
          get normal() {
            return clipBuffer(buffers.normal, target);
          },
          get alternate() {
            return clipBuffer(buffers.alternate, target);
          },
          onBufferChange: buffers.onBufferChange,
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
