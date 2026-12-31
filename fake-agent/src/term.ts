// Terminal plumbing shared by all flavours: ANSI sequences, colours, the display
// width of text, decoding of key presses, and raw-mode handling with a restore
// that is safe to call from any exit path.

export const ansi = {
  reset: '\x1b[0m',
  hideCursor: '\x1b[?25l',
  showCursor: '\x1b[?25h',
  altScreenOn: '\x1b[?1049h',
  altScreenOff: '\x1b[?1049l',
  pasteOn: '\x1b[?2004h',
  pasteOff: '\x1b[?2004l',
  eraseDown: '\x1b[J',
  eraseLine: '\x1b[K',
  /** Clear the visible screen and the scrollback, cursor to the top left. */
  clearAll: '\x1b[2J\x1b[3J\x1b[H',
  title: (text: string): string => '\x1b]0;' + text.replace(/[\x00-\x1f\x7f-\x9f]/g, '') + '\x07',
  up: (n: number): string => (n > 0 ? '\x1b[' + n + 'A' : ''),
  right: (n: number): string => (n > 0 ? '\x1b[' + n + 'C' : ''),
  /** Absolute cursor position; row and col are zero-based. */
  moveTo: (row: number, col: number): string => '\x1b[' + (row + 1) + ';' + (col + 1) + 'H',
};

// ---------------------------------------------------------------- colours

export interface Style {
  bold(s: string): string;
  dim(s: string): string;
  italic(s: string): string;
  inverse(s: string): string;
  /** Foreground from the 256-colour palette. */
  fg(color: number, s: string): string;
  /** Background from the 256-colour palette. */
  bg(color: number, s: string): string;
}

/** Attributes are always available; colours are dropped when NO_COLOR is set. */
export function createStyle(useColor: boolean): Style {
  const wrap = (open: string, close: string) => (s: string) => '\x1b[' + open + 'm' + s + '\x1b[' + close + 'm';
  return {
    bold: wrap('1', '22'),
    dim: wrap('2', '22'),
    italic: wrap('3', '23'),
    inverse: wrap('7', '27'),
    fg: (color, s) => (useColor ? wrap('38;5;' + color, '39')(s) : s),
    bg: (color, s) => (useColor ? wrap('48;5;' + color, '49')(s) : s),
  };
}

export const style: Style = createStyle(!process.env.NO_COLOR);

// ---------------------------------------------------------------- text width

const ANSI_PATTERN = /\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_PATTERN, '');
}

const ZERO_WIDTH: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f], [0x1ab0, 0x1aff], [0x1dc0, 0x1dff], [0x200b, 0x200f], [0x20d0, 0x20ff],
  [0x3099, 0x309a], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f], [0xe0100, 0xe01ef],
];

const DOUBLE_WIDTH: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x2e80, 0x303e], [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
  [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60],
  [0xffe0, 0xffe6], [0x1f300, 0x1f64f], [0x1f680, 0x1f6ff], [0x1f900, 0x1f9ff], [0x20000, 0x3fffd],
];

function inRanges(cp: number, ranges: readonly (readonly [number, number])[]): boolean {
  return ranges.some(([lo, hi]) => cp >= lo && cp <= hi);
}

/** Columns one code point takes in a terminal: 0, 1 or 2. */
export function charWidth(cp: number): number {
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (cp < 0x300) return 1;
  if (inRanges(cp, ZERO_WIDTH)) return 0;
  return inRanges(cp, DOUBLE_WIDTH) ? 2 : 1;
}

/** Columns a string takes in a terminal, ignoring ANSI sequences. */
export function stringWidth(s: string): number {
  let width = 0;
  for (const ch of stripAnsi(s)) width += charWidth(ch.codePointAt(0) ?? 0);
  return width;
}

/** Cut a string (ANSI sequences allowed) to at most "width" columns, ending in "…" when cut. */
export function truncate(s: string, width: number): string {
  if (stringWidth(s) <= width) return s;
  if (width <= 0) return '';
  let out = '';
  let used = 0;
  let i = 0;
  while (i < s.length) {
    ANSI_PATTERN.lastIndex = i;
    const seq = ANSI_PATTERN.exec(s);
    if (seq && seq.index === i) {
      out += seq[0];
      i += seq[0].length;
      continue;
    }
    const cp = s.codePointAt(i) ?? 0;
    const ch = String.fromCodePoint(cp);
    const w = charWidth(cp);
    if (used + w > width - 1) break;
    out += ch;
    used += w;
    i += ch.length;
  }
  return out + '…' + (out.includes('\x1b') ? ansi.reset : '');
}

/** Pad with spaces on the right up to "width" columns. */
export function padEnd(s: string, width: number): string {
  return s + ' '.repeat(Math.max(0, width - stringWidth(s)));
}

/** Split plain text into pieces of at most "width" columns, with no regard for words. */
export function chunkByWidth(s: string, width: number): string[] {
  const limit = Math.max(2, width);
  const chunks: string[] = [];
  let current = '';
  let used = 0;
  for (const ch of s) {
    const w = charWidth(ch.codePointAt(0) ?? 0);
    if (used + w > limit) {
      chunks.push(current);
      current = '';
      used = 0;
    }
    current += ch;
    used += w;
  }
  chunks.push(current);
  return chunks;
}

/** Word-wrap plain text to "width" columns. Newlines in the text are kept. */
export function wrapText(text: string, width: number): string[] {
  const limit = Math.max(2, width);
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    let used = 0;
    for (const word of paragraph.split(' ')) {
      if (word === '') continue;
      const w = stringWidth(word);
      if (used > 0 && used + 1 + w <= limit) {
        line += ' ' + word;
        used += 1 + w;
        continue;
      }
      if (used > 0) lines.push(line);
      const pieces = chunkByWidth(word, limit);
      line = pieces.pop() ?? '';
      used = stringWidth(line);
      lines.push(...pieces);
    }
    lines.push(line);
  }
  return lines;
}

/** "/home/me/project" → "~/project". */
export function tildePath(path: string): string {
  const home = process.env.HOME;
  if (home && (path === home || path.startsWith(home + '/'))) return '~' + path.slice(home.length);
  return path;
}

/** Shorten a path from the left so its end stays readable: "…/deep/folder". */
export function shortPath(path: string, width: number): string {
  const shown = tildePath(path);
  if (stringWidth(shown) <= width) return shown;
  if (width <= 1) return '…'.slice(0, Math.max(0, width));
  const chars = [...shown];
  let tail = '';
  while (chars.length > 0 && stringWidth(chars[chars.length - 1] + tail) <= width - 1) tail = chars.pop() + tail;
  return '…' + tail;
}

// ---------------------------------------------------------------- keys

export type KeyName =
  | 'text' | 'paste' | 'enter' | 'newline' | 'backspace' | 'delete' | 'tab' | 'shift-tab' | 'esc'
  | 'up' | 'down' | 'left' | 'right' | 'word-left' | 'word-right' | 'home' | 'end' | 'pageup' | 'pagedown'
  | 'ctrl-a' | 'ctrl-c' | 'ctrl-d' | 'ctrl-e' | 'ctrl-k' | 'ctrl-l' | 'ctrl-u' | 'ctrl-w';

export interface Key {
  name: KeyName;
  /** The typed or pasted characters for "text" and "paste"; empty otherwise. */
  text: string;
}

const CONTROL_KEYS: Record<string, KeyName> = {
  '\r': 'enter', '\n': 'newline', '\t': 'tab', '\x7f': 'backspace', '\b': 'backspace',
  '\x01': 'ctrl-a', '\x03': 'ctrl-c', '\x04': 'ctrl-d', '\x05': 'ctrl-e', '\x0b': 'ctrl-k',
  '\x0c': 'ctrl-l', '\x15': 'ctrl-u', '\x17': 'ctrl-w',
};

const CSI_LETTER_KEYS: Record<string, KeyName> = {
  A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', Z: 'shift-tab',
};

const CSI_TILDE_KEYS: Record<string, KeyName> = {
  '1': 'home', '7': 'home', '4': 'end', '8': 'end', '3': 'delete', '5': 'pageup', '6': 'pagedown',
};

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const CSI_COMPLETE = /^\x1b\[([0-9;?<>=]*)[ -/]*([@-~])/;
const CSI_PARTIAL = /^\x1b\[[0-9;?<>=]*[ -/]*$/;

/**
 * Turns the raw characters a terminal sends into key presses. Input may arrive
 * split at any point, so an unfinished escape sequence or paste is kept until
 * the rest comes in; flush() is for the caller's timeout, when a lone ESC
 * turns out to be the Esc key itself.
 */
export class KeyDecoder {
  private buffer = '';
  private paste: string | null = null;

  get pending(): boolean {
    return this.buffer !== '' && this.paste === null;
  }

  feed(data: string): Key[] {
    this.buffer += data;
    const keys: Key[] = [];
    while (this.buffer !== '') {
      if (this.paste !== null) {
        if (!this.readPaste(keys)) break;
      } else if (this.buffer.startsWith('\x1b')) {
        if (!this.readEscape(keys)) break;
      } else {
        this.readPlain(keys);
      }
    }
    return keys;
  }

  flush(): Key[] {
    if (!this.pending) return [];
    const rest = this.buffer.slice(1);
    this.buffer = '';
    return [{ name: 'esc', text: '' }, ...this.feed(rest)];
  }

  private take(length: number): void {
    this.buffer = this.buffer.slice(length);
  }

  private readPaste(keys: Key[]): boolean {
    const end = this.buffer.indexOf(PASTE_END);
    if (end === -1) {
      // Keep back what could be the start of the end marker.
      const keep = Math.min(this.buffer.length, PASTE_END.length - 1);
      this.paste += this.buffer.slice(0, this.buffer.length - keep);
      this.buffer = this.buffer.slice(this.buffer.length - keep);
      return false;
    }
    const text = (this.paste + this.buffer.slice(0, end)).replace(/\r\n?/g, '\n');
    this.paste = null;
    this.take(end + PASTE_END.length);
    keys.push({ name: 'paste', text });
    return true;
  }

  /** Returns false when the sequence is not complete yet. */
  private readEscape(keys: Key[]): boolean {
    const next = this.buffer[1];
    if (next === undefined) return false;
    if (next === '[') {
      if (this.buffer.startsWith(PASTE_START)) {
        this.take(PASTE_START.length);
        this.paste = '';
        return true;
      }
      const match = CSI_COMPLETE.exec(this.buffer);
      if (!match) {
        if (CSI_PARTIAL.test(this.buffer)) return false;
        this.take(2);
        return true;
      }
      this.take(match[0].length);
      const params = match[1] ?? '';
      const final = match[2] ?? '';
      const name = final === '~' ? CSI_TILDE_KEYS[params.split(';')[0] ?? ''] : CSI_LETTER_KEYS[final];
      // Unknown sequences (mouse or focus reports, replies to queries) are dropped.
      if (name && !/[?<>=]/.test(params)) keys.push({ name, text: '' });
      return true;
    }
    if (next === 'O') {
      const letter = this.buffer[2];
      if (letter === undefined) return false;
      this.take(3);
      const name = CSI_LETTER_KEYS[letter];
      if (name) keys.push({ name, text: '' });
      return true;
    }
    if (next === '\x1b') {
      this.take(1);
      keys.push({ name: 'esc', text: '' });
      return true;
    }
    // Alt+key: Alt+Enter adds a line, Alt+Backspace deletes a word, Alt+b and Alt+f jump one, the rest is ignored.
    this.take(1 + (String.fromCodePoint(this.buffer.codePointAt(1) ?? 0).length));
    if (next === '\r') keys.push({ name: 'newline', text: '' });
    else if (next === '\x7f') keys.push({ name: 'ctrl-w', text: '' });
    else if (next === 'b') keys.push({ name: 'word-left', text: '' });
    else if (next === 'f') keys.push({ name: 'word-right', text: '' });
    return true;
  }

  private readPlain(keys: Key[]): void {
    const first = this.buffer[0] ?? '';
    if (first < ' ' || first === '\x7f') {
      this.take(1);
      const name = CONTROL_KEYS[first];
      if (name) keys.push({ name, text: '' });
      return;
    }
    let end = 1;
    while (end < this.buffer.length) {
      const ch = this.buffer[end] ?? '';
      if (ch < ' ' || ch === '\x7f') break;
      end++;
    }
    keys.push({ name: 'text', text: this.buffer.slice(0, end) });
    this.take(end);
  }
}

// ---------------------------------------------------------------- the terminal

/** How long a lone ESC waits for the rest of a sequence before it counts as the Esc key. */
const ESC_TIMEOUT_MS = 40;

let restoreActive: (() => void) | null = null;

/** Put the terminal back the way it was found. Safe to call at any time, any number of times. */
export function restoreTerminal(): void {
  restoreActive?.();
}

export interface TtyHandlers {
  onKey(key: Key): void;
  onResize(): void;
  /** The terminal went away (end of input). */
  onClose(): void;
  /** Called first when the terminal is being restored, to leave the screen tidy. */
  onRestore?(): void;
}

/** The interactive terminal: raw mode, optional alternate screen, key presses in, text out. */
export class Tty {
  private readonly stdin = process.stdin;
  private readonly stdout = process.stdout;
  private readonly decoder = new KeyDecoder();
  private escTimer: NodeJS.Timeout | null = null;
  private altScreen = false;
  private titled = '';
  private tidy: () => void = () => {};

  get cols(): number {
    return this.stdout.columns || 80;
  }

  get rows(): number {
    return this.stdout.rows || 24;
  }

  start(options: { altScreen: boolean }, handlers: TtyHandlers): void {
    this.altScreen = options.altScreen;
    this.tidy = () => handlers.onRestore?.();
    restoreActive = () => this.restore();
    // Writing to a terminal that has gone away must not take the process down before it can clean up.
    this.stdout.on('error', () => {});
    this.stdin.setRawMode(true);
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (data: string) => {
      if (this.escTimer) clearTimeout(this.escTimer);
      this.escTimer = null;
      for (const key of this.decoder.feed(data)) handlers.onKey(key);
      if (this.decoder.pending) {
        this.escTimer = setTimeout(() => {
          for (const key of this.decoder.flush()) handlers.onKey(key);
        }, ESC_TIMEOUT_MS);
      }
    });
    this.stdin.on('end', () => handlers.onClose());
    this.stdout.on('resize', () => handlers.onResize());
    this.stdin.resume();
    this.write((this.altScreen ? ansi.altScreenOn + ansi.clearAll : '') + ansi.pasteOn);
  }

  write(text: string): void {
    this.stdout.write(text);
  }

  /** Set the terminal's title, when it is another one than before. It is taken away again on restore. */
  title(text: string): void {
    if (text === this.titled) return;
    this.titled = text;
    this.write(ansi.title(text));
  }

  private restore(): void {
    restoreActive = null;
    if (this.escTimer) clearTimeout(this.escTimer);
    try {
      this.tidy();
      this.title('');
      this.write(ansi.reset + ansi.pasteOff + (this.altScreen ? ansi.altScreenOff : '') + ansi.showCursor);
      this.stdin.setRawMode(false);
    } catch {
      // The terminal is already gone; there is nothing left to restore.
    }
    this.stdin.pause();
  }
}
