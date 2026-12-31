// The keys a phone keyboard lacks, and the bytes a terminal sends for them.
// Pure functions (no DOM) so the mapping is unit-tested (keys.test.ts). The sequences are the
// ones xterm.js itself sends for the same keys on a real keyboard (see its Keyboard.ts), so an
// agent cannot tell the key bar from a keyboard.

export type KeyId =
  | 'esc'
  | 'tab'
  | 'shift-tab'
  | 'enter'
  | 'backspace'
  | 'delete'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'home'
  | 'end'
  | 'pageup'
  | 'pagedown'
  | 'ctrl-c'
  | 'ctrl-d'
  | 'slash';

export type TermModes = {
  /** DECCKM: the program asked for "application" cursor keys (ESC O A instead of ESC [ A). */
  applicationCursor: boolean;
};

const ESC = '\x1b';

/** Cursor-style keys: the final letter of their sequence. */
const CURSOR_FINAL: Partial<Record<KeyId, string>> = { up: 'A', down: 'B', right: 'C', left: 'D', home: 'H', end: 'F' };
/** Keys sent as ESC [ n ~. */
const TILDE_CODE: Partial<Record<KeyId, number>> = { delete: 3, pageup: 5, pagedown: 6 };
/** Keys that are always the same bytes. */
const FIXED: Partial<Record<KeyId, string>> = {
  esc: ESC,
  tab: '\t',
  'shift-tab': ESC + '[Z',
  enter: '\r',
  backspace: '\x7f',
  'ctrl-c': '\x03',
  'ctrl-d': '\x04',
  slash: '/',
};

/**
 * The bytes for one key. With `ctrl` the cursor and page keys carry the Ctrl modifier the way
 * xterm encodes it (ESC [ 1 ; 5 A); keys that have no Ctrl form are sent plain.
 */
export function keySequence(key: KeyId, modes: TermModes, ctrl = false): string {
  const final = CURSOR_FINAL[key];
  if (final) {
    if (ctrl) return ESC + '[1;5' + final;
    return ESC + (modes.applicationCursor ? 'O' : '[') + final;
  }
  const tilde = TILDE_CODE[key];
  if (tilde !== undefined) return ESC + '[' + tilde + (ctrl ? ';5' : '') + '~';
  if (key === 'backspace' && ctrl) return '\b'; // xterm: Ctrl+Backspace is ^H
  return FIXED[key] ?? '';
}

/**
 * Shift+Enter: a new line in the prompt, not "send". A terminal has no byte of its own for it
 * (xterm.js sends the plain Enter), so it goes out as Alt+Enter, which the agents and zsh all
 * read as a line break. Unlike a bare line feed, a shell does not take it for "run this".
 */
export const NEW_LINE = ESC + '\r';

/** Whether a key press is Shift+Enter alone. Not while an input method is composing: Enter then picks a word. */
export function isNewLineKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing'>): boolean {
  return event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing;
}

/** Whether a key press is Ctrl+Shift+C, which copies in the terminals of Linux and Windows. (Ctrl+C is the program's.) */
export function isCopyKey(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  return event.key.toLowerCase() === 'c' && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey;
}

/** The Mac's keys for going by word and by line in any text: Option or Cmd with an arrow or Backspace. */
export type JumpId = 'word-left' | 'word-right' | 'line-start' | 'line-end' | 'delete-word' | 'delete-line';

const OPTION_JUMPS: Record<string, JumpId> = { ArrowLeft: 'word-left', ArrowRight: 'word-right', Backspace: 'delete-word' };
const COMMAND_JUMPS: Record<string, JumpId> = { ArrowLeft: 'line-start', ArrowRight: 'line-end', Backspace: 'delete-line' };

/** Which jump a key press on a Mac's keyboard is, or null. Option with anything else types a character and is left alone. */
export function jumpOf(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing'>): JumpId | null {
  if (event.shiftKey || event.ctrlKey || event.isComposing || event.altKey === event.metaKey) return null;
  return (event.altKey ? OPTION_JUMPS : COMMAND_JUMPS)[event.key] ?? null;
}

/**
 * What the jumps send: the line editing keys that the agents, zsh and bash all know without any
 * setup (Esc b, Esc f, ^A, ^E, Esc DEL, ^U). Home and End would not do: zsh leaves them unbound.
 * ^U clears back to the start of the line, but in zsh the whole line, which has no key for less.
 */
const JUMP_BYTES: Record<JumpId, string> = {
  'word-left': ESC + 'b',
  'word-right': ESC + 'f',
  'line-start': '\x01',
  'line-end': '\x05',
  'delete-word': ESC + '\x7f',
  'delete-line': '\x15',
};
/** The same moves as cursor keys (Ctrl+Left, Home), for where those bytes mean something else. */
const JUMP_CURSOR_KEY: Partial<Record<JumpId, { key: KeyId; ctrl: boolean }>> = {
  'word-left': { key: 'left', ctrl: true },
  'word-right': { key: 'right', ctrl: true },
  'line-start': { key: 'home', ctrl: false },
  'line-end': { key: 'end', ctrl: false },
};

export type JumpTarget = {
  /** A full-screen editor like vim, where ^A adds one to a number and Esc leaves insert mode. */
  editor: boolean;
  /** The bytes of tmux's prefix key when the terminal is a tmux client: tmux would keep them for itself. */
  tmuxPrefix: string | null;
};

/** The bytes for one jump; empty when there is nothing safe to send. */
export function jumpSequence(jump: JumpId, modes: TermModes, target: JumpTarget): string {
  const bytes = JUMP_BYTES[jump];
  const isPrefix = bytes === target.tmuxPrefix;
  const cursor = JUMP_CURSOR_KEY[jump];
  if (cursor && (target.editor || isPrefix)) return keySequence(cursor.key, modes, cursor.ctrl);
  return isPrefix ? '' : bytes;
}

/** Punctuation with a control character of its own (as xterm maps them). */
const CTRL_PUNCTUATION: Record<string, string> = {
  ' ': '\x00',
  '@': '\x00',
  '2': '\x00',
  '[': ESC,
  '3': ESC,
  '\\': '\x1c',
  '4': '\x1c',
  ']': '\x1d',
  '5': '\x1d',
  '^': '\x1e',
  '6': '\x1e',
  '_': '\x1f',
  '-': '\x1f',
  '7': '\x1f',
  '?': '\x7f',
  '8': '\x7f',
};

/**
 * What Ctrl plus a typed character sends: a-z (either case) become ^A..^Z, a few punctuation
 * keys their control character. Null when the character has no Ctrl form (it is then sent as
 * typed and the modifier is used up anyway).
 */
export function ctrlChar(ch: string): string | null {
  if (ch.length !== 1) return null;
  const code = ch.toLowerCase().charCodeAt(0);
  if (code >= 97 && code <= 122) return String.fromCharCode(code - 96);
  return CTRL_PUNCTUATION[ch] ?? null;
}

/**
 * The sticky Ctrl key: a tap arms it for the next key ("one-shot"), a second tap soon after
 * locks it until tapped again, a later second tap turns it off.
 */
export type CtrlState = 'off' | 'armed' | 'locked';
export const CTRL_LOCK_WINDOW_MS = 400;

export function tapCtrl(state: CtrlState, msSinceArmed: number): CtrlState {
  if (state === 'off') return 'armed';
  if (state === 'armed') return msSinceArmed <= CTRL_LOCK_WINDOW_MS ? 'locked' : 'off';
  return 'off';
}

/** The state after a key was sent with Ctrl held by the sticky key. */
export function afterCtrlUse(state: CtrlState): CtrlState {
  return state === 'locked' ? 'locked' : 'off';
}

/** Typed text with the sticky Ctrl applied: one character becomes its control character. */
export function withCtrl(text: string): string {
  return ctrlChar(text) ?? text;
}

/** Keys that repeat while held, like on a keyboard. */
export const REPEATING: ReadonlySet<KeyId> = new Set<KeyId>(['up', 'down', 'left', 'right', 'backspace', 'delete', 'pageup', 'pagedown']);
