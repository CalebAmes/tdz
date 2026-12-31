// The session's current screen, kept in a headless terminal emulator so that a viewer attaching at
// any moment can be given exactly what is on it (the agents repaint constantly; replaying raw output
// from the middle shows garbage).

import xtermHeadless from "@xterm/headless";
import type { Terminal } from "@xterm/headless";
import serializeAddon from "@xterm/addon-serialize";
import unicode11Addon from "@xterm/addon-unicode11";
import { agentIsAsking } from "../../shared/asking.ts";
import { clipLine, clippedTerminal } from "./clipped-view.ts";
import { SCROLLBACK_LINES } from "./protocol.ts";
import type { Snapshot } from "./protocol.ts";
import { repairIntensity } from "./sgr-repair.ts";

/** The addon is typed against the browser build's Terminal; the headless one has all it uses. */
type AddonTerminal = Parameters<InstanceType<typeof serializeAddon.SerializeAddon>["activate"]>[0];

const LAST_LINE_MAX_CHARS = 200;
/** Whitespace and box-drawing characters at either end of a line. */
const FRAME_EDGES = /^[\s\u2500-\u257f]+|[\s\u2500-\u257f]+$/gu;
const HAS_WORD_CHARACTER = /[\p{L}\p{N}]/u;

// Answers to "what are your colours?" (OSC 10/11/12). The headless emulator has no theme and stays
// silent, and programs use the answer to choose a light or dark palette, so say "dark".
const COLOUR_ANSWERS: Record<number, string> = {
  10: "rgb:d8d8/d8d8/e8e8", // foreground
  11: "rgb:0a0a/0a0a/1212", // background
  12: "rgb:d8d8/d8d8/e8e8", // cursor
};

// Terminal modes a program can switch on that the serialize addon leaves out of its output. Without
// them a late viewer would show a cursor the program has hidden, or report mouse clicks in an
// encoding the program did not ask for.
const CURSOR_VISIBLE_MODE = 25;
const MOUSE_ENCODING_MODES = [1005, 1006, 1015, 1016];

/** Rows at the top and bottom of the screen that are a wrapper's, not the command's (HostMeta.chrome). */
export type Chrome = { top: number; bottom: number };

export class Screen {
  readonly #term: Terminal;
  readonly #chrome: Chrome;
  readonly #serializer: InstanceType<typeof serializeAddon.SerializeAddon>;
  // The emulator is given text, not bytes: xterm's own byte decoder drops a zero-width joiner whose
  // three bytes arrive split 2+1 across two writes (seen with xterm 6.0), which breaks joined emoji.
  // A streaming decoder holds back an incomplete character until its remaining bytes arrive.
  readonly #decoder = new TextDecoder("utf-8");
  #pendingBytes = 0;
  /** How many times the screen has scrolled up a line; part of the fingerprint. */
  #scrolls = 0;
  #cursorHidden = false;
  #mouseEncodings = new Set<number>();
  #title: string | null = null;

  /** Called whenever the emulator has finished parsing a chunk and `pendingBytes` has gone down. */
  onDrain: (() => void) | null = null;

  /**
   * `reply` receives what the emulator answers when the program asks the terminal a question (cursor
   * position, device attributes, colours…). The host is the only one that answers, so a program
   * gets exactly one reply whether zero or five viewers are attached.
   *
   * `chrome`: rows that belong to a wrapper around the command (tmux's status line). They are on the
   * screen and in every snapshot, but they are not the command talking: the last line, the
   * "screen changed" fingerprint and the question watching look at the rows between them only.
   */
  constructor(cols: number, rows: number, reply: (data: string) => void, chrome: Chrome = { top: 0, bottom: 0 }) {
    this.#chrome = chrome;
    this.#term = new xtermHeadless.Terminal({ allowProposedApi: true, cols, rows, scrollback: SCROLLBACK_LINES });
    // Without unicode 11 widths, emoji count as one cell and boxes drawn around them come out crooked.
    this.#term.loadAddon(new unicode11Addon.Unicode11Addon());
    this.#term.unicode.activeVersion = "11";
    // Not loadAddon: the serializer must look at the screen through the clipped view.
    this.#serializer = new serializeAddon.SerializeAddon();
    this.#serializer.activate(clippedTerminal(this.#term) as unknown as AddonTerminal);
    this.#term.onData(reply);
    this.#term.onScroll(() => {
      this.#scrolls += 1;
    });
    this.#term.onTitleChange((title) => {
      this.#title = title;
    });
    this.#answerColourQueries(reply);
    this.#trackExtraModes();
  }

  /** The terminal title as the program last set it (OSC 0 or 2), untouched; null when it never set one. */
  get title(): string | null {
    return this.#title;
  }

  /** Bytes handed to the emulator that it has not parsed yet (it parses asynchronously). */
  get pendingBytes(): number {
    return this.#pendingBytes;
  }

  write(data: Uint8Array): void {
    this.#pendingBytes += data.length;
    this.#term.write(this.#decoder.decode(data, { stream: true }), () => {
      this.#pendingBytes -= data.length;
      this.onDrain?.();
    });
  }

  /**
   * Runs `callback` once everything written so far has been parsed, and before anything written
   * later is: inside it, the screen is exactly the output up to this call.
   */
  whenParsed(callback: () => void): void {
    this.#term.write("", callback);
  }

  /** Resizes at the current position of the output stream (not ahead of output still being parsed). */
  resize(cols: number, rows: number): void {
    this.whenParsed(() => this.#term.resize(cols, rows));
  }

  snapshot(): Snapshot {
    let data = repairIntensity(this.#serializer.serialize({ scrollback: SCROLLBACK_LINES }));
    if (this.#cursorHidden) data += `\x1b[?${CURSOR_VISIBLE_MODE}l`;
    for (const mode of this.#mouseEncodings) data += `\x1b[?${mode}h`;
    return { cols: this.#term.cols, rows: this.#term.rows, data };
  }

  /**
   * Changes exactly when what a person would read of the command on the screen changes: the text of
   * its visible rows, and how far it has scrolled (so identical lines scrolling by still count).
   * Colours and the cursor do not count. A program repainting the same frame over and over leaves
   * it unchanged — and so does a wrapper's clock ticking in its status line.
   */
  fingerprint(): string {
    return [String(this.#scrolls), ...this.#commandRows()].join("\n");
  }

  /**
   * True while the bottom of the command's part of the screen shows one of the known "the agent is
   * asking something" wordings (shared/asking.ts — the list the browser's compose bar also uses).
   */
  asking(): boolean {
    const rows = this.#commandRows();
    const cursorRow = Math.min(Math.max(this.#term.buffer.active.cursorY - this.#first(), 0), Math.max(rows.length - 1, 0));
    return agentIsAsking({ rows, cursorRow });
  }

  /**
   * The last line on the screen that says something, as plain text: the agents draw boxes, so frame
   * characters around the text are stripped and lines without a letter or digit (the bottom edge of
   * a box) are skipped. Falls back to scrollback when the visible rows are empty.
   */
  lastLine(): string {
    const buffer = this.#term.buffer.active;
    for (let y = buffer.baseY + this.#end() - 1; y >= 0; y--) {
      if (y >= buffer.baseY && y < buffer.baseY + this.#first()) continue; // a wrapper's rows at the top
      const line = buffer.getLine(y);
      const text = line ? clipLine(line, this.#term.cols).translateToString(true).replace(FRAME_EDGES, "") : "";
      if (HAS_WORD_CHARACTER.test(text)) {
        return text.length > LAST_LINE_MAX_CHARS ? Array.from(text).slice(0, LAST_LINE_MAX_CHARS).join("") : text;
      }
    }
    return "";
  }

  /** The first visible row that is the command's, and the row after its last one. A screen too small to have any is all the command's. */
  #first(): number {
    return this.#chrome.top + this.#chrome.bottom < this.#term.rows ? this.#chrome.top : 0;
  }
  #end(): number {
    return this.#chrome.top + this.#chrome.bottom < this.#term.rows ? this.#term.rows - this.#chrome.bottom : this.#term.rows;
  }

  /** The command's visible rows (not the scrollback, not a wrapper's rows) as plain text, as a viewer sees them: nothing beyond the right edge. */
  #commandRows(): string[] {
    const buffer = this.#term.buffer.active;
    const rows: string[] = [];
    for (let y = buffer.baseY + this.#first(); y < buffer.baseY + this.#end(); y++) {
      const line = buffer.getLine(y);
      rows.push(line ? clipLine(line, this.#term.cols).translateToString(true) : "");
    }
    return rows;
  }

  dispose(): void {
    this.#serializer.dispose();
    this.#term.dispose();
  }

  #answerColourQueries(reply: (data: string) => void): void {
    for (const first of [10, 11, 12]) {
      // "OSC 10 ; ? ; ?" asks for colour 10 and then 11: each further field is the next colour.
      this.#term.parser.registerOscHandler(first, (data) => {
        const fields = data.split(";");
        if (!fields.every((field) => field === "?")) return false;
        fields.forEach((_, index) => {
          const answer = COLOUR_ANSWERS[first + index];
          if (answer) reply(`\x1b]${first + index};${answer}\x1b\\`);
        });
        return true;
      });
    }
  }

  // These handlers only take notes and return false, so the emulator still acts on the sequence.
  #trackExtraModes(): void {
    const parser = this.#term.parser;
    const setModes = (params: (number | number[])[], on: boolean): boolean => {
      for (const param of params) {
        if (param === CURSOR_VISIBLE_MODE) this.#cursorHidden = !on;
        else if (typeof param === "number" && MOUSE_ENCODING_MODES.includes(param)) {
          if (on) this.#mouseEncodings.add(param);
          else this.#mouseEncodings.delete(param);
        }
      }
      return false;
    };
    parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => setModes(params, true));
    parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => setModes(params, false));
    // Full reset (ESC c) puts everything back; soft reset (CSI ! p) shows the cursor again.
    parser.registerEscHandler({ final: "c" }, () => {
      this.#cursorHidden = false;
      this.#mouseEncodings.clear();
      return false;
    });
    parser.registerCsiHandler({ intermediates: "!", final: "p" }, () => {
      this.#cursorHidden = false;
      return false;
    });
  }
}
