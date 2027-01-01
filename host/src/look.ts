// Reading a screen cell by cell, for the server: what a snapshot (or a pane of tmux, printed with its
// colors) shows, and which of its text is only printed faintly. Plain text cannot tell what a person
// typed into an agent's prompt from the suggestion the agent shows there in gray.

import xtermHeadless from "@xterm/headless";
import unicode11Addon from "@xterm/addon-unicode11";
import { clipLine } from "./clipped-view.ts";
import type { Snapshot } from "./protocol.ts";

export type Look = {
  /** The rows of the live screen (not the scrollback) as plain text, top to bottom. */
  rows: string[];
  /** The same rows with spaces where the text is faint, or is under a drawn cursor at the start of faint text. */
  solid: string[];
  /** The row the cursor is on. */
  cursorRow: number;
  /** The program asked for pastes to be marked as such. */
  bracketedPaste: boolean;
};

export function look({ cols, rows, data }: Snapshot): Promise<Look> {
  return new Promise((resolve) => {
    const term = new xtermHeadless.Terminal({ allowProposedApi: true, cols, rows, scrollback: 0 });
    term.loadAddon(new unicode11Addon.Unicode11Addon());
    term.unicode.activeVersion = "11";
    term.write(data, () => {
      const buffer = term.buffer.active;
      const seen: Look = { rows: [], solid: [], cursorRow: buffer.cursorY, bracketedPaste: term.modes.bracketedPasteMode };
      for (let y = 0; y < rows; y++) {
        const line = buffer.getLine(buffer.baseY + y);
        seen.rows.push(line ? clipLine(line, cols).translateToString(true) : "");
        let solid = "";
        for (let x = 0; line && x < cols; x++) {
          const cell = line.getCell(x);
          if (!cell || cell.getWidth() === 0) continue;
          const faint = cell.isDim() || (cell.isInverse() && line.getCell(x + cell.getWidth())?.isDim());
          solid += (!faint && cell.getChars()) || " ".repeat(cell.getWidth());
        }
        seen.solid.push(solid.trimEnd());
      }
      term.dispose();
      resolve(seen);
    });
  });
}
