// Binds one xterm.js terminal on the page to one session on the server (/ws/term/:id).
// No React in here: the component in TerminalPane.tsx owns the DOM node and the lifetime,
// this module owns the terminal, the socket and the rules for who decides the size.
//
// Size rule (see shared/api.ts): one viewer sets the terminal size, the others follow it.
//  - "owner": we fit the terminal to our box and tell the server when that size changes.
//  - "following": we show the terminal at the size another device chose, with the font shrunk
//    so the whole screen stays visible.
// A terminal becomes the owner only when (a) it is the session's only viewer, (b) the person
// presses TAKE OVER, or (c) the session already has exactly the size this terminal would pick
// (nothing to decide then). Typing does NOT claim the size: with two devices typing in turn
// the size would flip on every key, and each flip makes the agent repaint everything.
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { MAX_COLS, MAX_ROWS, MIN_COLS, MIN_ROWS, WS_CLOSE_REFUSED, WS_CLOSE_UNKNOWN_SESSION } from '../../../../shared/api.ts';
import type { TermClientMessage, TermServerMessage } from '../../../../shared/api.ts';
import { hasCommandKey } from '../../lib/shortcuts.ts';
import { openLiveSocket } from '../../lib/liveSocket.ts';
import type { LiveSocket } from '../../lib/liveSocket.ts';
import { isNewLineKey, jumpOf, jumpSequence, NEW_LINE } from './keys.ts';
import { silenceQueryReplies } from './queries.ts';
import { joinRows, spotAt } from './selectText.ts';
import type { Span } from './selectText.ts';
import type { SendStep } from './compose/sendPlan.ts';
import { keepCursorInView } from './cursorInView.ts';
import type { Screen } from '../../../../shared/asking.ts';
import { readTerminalFontFamily, readTerminalTheme, terminalFontReady } from './theme.ts';
import { prefixBytes } from './tmuxKeys.ts';
import { enableTouchGestures } from './touchGestures.ts';

export type TermLink =
  | 'connecting' // first connection under way
  | 'open'
  | 'reconnecting'
  | 'unknown-session' // the server does not know this session (deleted?)
  | 'refused'; // the server will not let this page attach

export type TermExit = { exitCode: number | null; signal: string | null };

export type TermState = {
  link: TermLink;
  /** The current connection has delivered its snapshot: what is on screen is the real thing. */
  synced: boolean;
  /** This terminal decides the size. */
  owner: boolean;
  /** It is shown at a size another device chose (and the person can take over). False while that is still being worked out. */
  following: boolean;
  /** Size of the session's terminal as the server last reported it. */
  cols: number;
  rows: number;
  /** Set once the command has ended; the screen stays, read-only. */
  exit: TermExit | null;
  /** Last error message the server sent for this terminal. */
  error: string | null;
  hasSelection: boolean;
  /** The view is scrolled up into the scrollback (new output is below). */
  scrolledUp: boolean;
  /** The terminal has the keyboard focus. */
  focused: boolean;
};

export type Delivery = 'delivered' | 'inserted' | 'failed';

/** The terminal modes that decide what a key or a paste must send. */
export type InputModes = {
  applicationCursor: boolean;
  bracketedPaste: boolean;
};

export type TermHandle = {
  /** Make this device the one that sets the terminal size (TAKE OVER). */
  claimSize: () => void;
  /** Tell the terminal how many viewers the session has (from the live session list), so a follower left alone takes the size. */
  noteViewers: (count: number) => void;
  setFontSize: (px: number) => void;
  focus: () => void;
  blur: () => void;
  /**
   * Touch screens: whether focusing the terminal may raise the on-screen keyboard. Off, a tap
   * on the terminal focuses it without a keyboard (inputmode "none"); a hardware keyboard still works.
   */
  setSoftKeyboard: (allowed: boolean) => void;
  /** Sends bytes to the program as if typed (key bar). Dropped while there is no live session. */
  sendInput: (data: string) => void;
  /**
   * Sends a message (compose bar) step by step and resolves "delivered" once the server
   * confirms that all of it reached the session; "inserted" when a guarded step (the Enter
   * after a paste) was held back because `holdGuarded` said so, and the rest was confirmed;
   * "failed" if the confirmation did not come in time or the connection changed on the way
   * (then part of it may be lost: the caller offers to send it again). A confirmation that
   * comes after "failed", on the same connection, calls `onLateConfirm`: it did arrive.
   * Steps still run after dispose() while the socket lasts: a paste without its Enter is worse.
   */
  deliver: (steps: SendStep[], holdGuarded?: () => boolean, onLateConfirm?: () => void) => Promise<Delivery>;
  /** The live screen (not the scrollback) as plain text rows, and the cursor's row. */
  screen: () => Screen;
  /** Rewrites what is typed into the terminal before it is sent (the key bar's sticky Ctrl). */
  setInputTransform: (transform: ((data: string) => string) | null) => void;
  inputModes: () => InputModes;
  /** Whether this terminal is a tmux client, and its prefix key as tmux names it (null: not known). */
  setTmux: (tmux: { prefix: string | null } | null) => void;
  scrollToBottom: () => void;
  /**
   * The scrollback and the screen as plain text, for selecting on a phone; with a place on the
   * screen (client coordinates), also what a press there selects (selectText.ts).
   */
  getText: (press?: { x: number; y: number }) => { text: string; spot: Span | null };
  getSelection: () => string;
  dispose: () => void;
};

export type AttachOptions = {
  sessionId: string;
  fontSize: number;
  onState: (state: TermState) => void;
  /** A pinch on the terminal ended at this scale. */
  onPinch?: (scale: number) => void;
  /** A long press on the terminal, in client coordinates. */
  onHold?: (x: number, y: number) => void;
};

const SCROLLBACK = 5000;
/** Wait this long after the last layout change before asking the server to resize: every resize makes the agent repaint everything. */
const RESIZE_DEBOUNCE_MS = 150;
const PING_MS = 30_000;
/** How long a message may take to be confirmed ("marked") before it counts as not sent. */
const DELIVERY_TIMEOUT_MS = 4000;
/** A follower that sees it is the only viewer left waits this long before taking the size (viewer counts flicker while pages load and reconnect). */
const ALONE_CLAIM_MS = 1000;
/** Smallest font used to squeeze a terminal sized by another device into our box. */
const MIN_FOLLOW_FONT_PX = 4;
/** Room xterm keeps free at the right edge for its scrollbar (the fit addon subtracts the same). */
const SCROLLBAR_PX = 14;

const encoder = new TextEncoder();
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

type CellSize = { width: number; height: number };
/** Size of one character cell in CSS pixels. xterm has no public API for this; the official fit addon reads the same field. */
function cellSize(term: Terminal): CellSize | null {
  const core = (term as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: CellSize } } } } })._core;
  const cell = core?._renderService?.dimensions?.css?.cell;
  return cell && cell.width > 0 && cell.height > 0 ? cell : null;
}

export function attachTerminal(mount: HTMLElement, options: AttachOptions): TermHandle {
  let disposed = false;
  let opened = false; // term.open() has run (it waits for the font)
  let fontSize = options.fontSize;
  let socket: LiveSocket | null = null;
  let resizeTimer: number | undefined;
  let aloneTimer: number | undefined;
  let frame = 0;
  /** The size we last asked the server for, so we do not ask twice while the answer is on its way. */
  let requested: { cols: number; rows: number } | null = null;
  /** Counts connections, so work queued for an earlier one can tell it is stale. */
  let connectionNo = 0;
  let applyingSnapshot = false;
  let snapshotNo = 0;
  // Output arrives as bytes, and a character can be cut in two by a frame boundary. xterm 6
  // loses some characters (zero-width joiners in emoji) when it is handed such split bytes,
  // so the bytes are decoded here, by one streaming decoder per snapshot, and written as text.
  let decoder = new TextDecoder();

  let state: TermState = { link: 'connecting', synced: false, owner: false, following: false, cols: 80, rows: 24, exit: null, error: null, hasSelection: false, scrolledUp: false, focused: false };
  function update(patch: Partial<TermState>) {
    state = { ...state, ...patch };
    if (!disposed) options.onState(state);
  }

  const term = new Terminal({
    allowProposedApi: true, // the unicode addon is a "proposed" API
    cols: state.cols,
    rows: state.rows,
    fontFamily: readTerminalFontFamily(),
    fontSize,
    scrollback: SCROLLBACK,
    theme: readTerminalTheme(),
    cursorBlink: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  // Without unicode 11 widths, emoji count as one cell and every box an agent draws around them is crooked.
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri, '_blank', 'noopener,noreferrer')));
  silenceQueryReplies(term);

  // ---- size --------------------------------------------------------------------------------

  function send(message: TermClientMessage) {
    socket?.send(JSON.stringify(message));
  }

  /** The size that fills our box at the person's chosen font size, within the server's limits. */
  function fittedSize(): { cols: number; rows: number } | null {
    if (term.options.fontSize !== fontSize) term.options.fontSize = fontSize; // a follower may have it shrunk
    const proposed = fit.proposeDimensions();
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return null; // not laid out (hidden)
    return { cols: clamp(proposed.cols, MIN_COLS, MAX_COLS), rows: clamp(proposed.rows, MIN_ROWS, MAX_ROWS) };
  }

  function requestResizeSoon() {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (disposed || !state.owner || !state.synced || state.exit) return;
      const want = fittedSize();
      if (!want) return;
      const same = (o: { cols: number; rows: number } | null) => o !== null && o.cols === want.cols && o.rows === want.rows;
      if (same(state) || same(requested)) return; // never send a resize that changes nothing
      requested = want;
      send({ t: 'resize', ...want });
    }, RESIZE_DEBOUNCE_MS);
  }

  /** Largest font (up to the person's own) at which a cols x rows screen fits completely into our box. */
  function fontThatFits(cols: number, rows: number): number {
    if (term.options.fontSize !== fontSize) term.options.fontSize = fontSize;
    const box = { width: mount.clientWidth - SCROLLBAR_PX - paddingX(), height: mount.clientHeight - paddingY() };
    const cell = cellSize(term);
    if (!cell || box.width <= 0 || box.height <= 0) return fontSize;
    const ratio = Math.min(box.width / (cols * cell.width), box.height / (rows * cell.height));
    if (ratio >= 1) return fontSize;
    let size = Math.max(MIN_FOLLOW_FONT_PX, Math.floor(fontSize * ratio * 2) / 2);
    // Cell sizes do not scale exactly with the font size, so check, and step down if needed.
    for (; size > MIN_FOLLOW_FONT_PX; size -= 0.5) {
      term.options.fontSize = size;
      const c = cellSize(term);
      if (!c || (cols * c.width <= box.width && rows * c.height <= box.height)) break;
    }
    return size;
  }
  function paddingX() {
    const s = term.element ? getComputedStyle(term.element) : null;
    return s ? parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) : 0;
  }
  function paddingY() {
    const s = term.element ? getComputedStyle(term.element) : null;
    return s ? parseFloat(s.paddingTop) + parseFloat(s.paddingBottom) : 0;
  }

  /** Bring the terminal on the page in line with who owns the size. Safe to call at any time. */
  function syncSize() {
    if (disposed || !opened || !state.synced || applyingSnapshot) return;
    if (state.owner && !state.exit) {
      const want = fittedSize();
      if (!want) return;
      if (term.cols !== want.cols || term.rows !== want.rows) term.resize(want.cols, want.rows);
      requestResizeSoon();
    } else {
      // Someone else's size (or the final screen of an ended session): show exactly that grid.
      if (term.cols !== state.cols || term.rows !== state.rows) term.resize(state.cols, state.rows);
      const size = fontThatFits(state.cols, state.rows);
      if (term.options.fontSize !== size) term.options.fontSize = size;
    }
  }
  function syncSizeNextFrame() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(syncSize);
  }
  const observer = new ResizeObserver(syncSizeNextFrame);

  function claimSize() {
    window.clearTimeout(aloneTimer);
    aloneTimer = undefined;
    if (state.owner || state.exit || !state.synced) return;
    update({ owner: true, following: false });
    syncSize();
  }

  /**
   * Settle who owns the size once a snapshot is on screen. Until this has run the view shows
   * neither the fitted terminal nor the "sized by another device" bar, so the bar (which takes
   * room) cannot change the very size being compared.
   */
  function decideSize() {
    if (state.exit) {
      update({ following: false });
    } else if (!state.owner) {
      const mine = fittedSize();
      const same = mine !== null && mine.cols === state.cols && mine.rows === state.rows;
      update({ owner: same, following: !same });
    }
    syncSize();
  }

  function noteViewers(count: number) {
    if (count > 1 || !state.following) {
      window.clearTimeout(aloneTimer);
      aloneTimer = undefined;
    } else if (aloneTimer === undefined) {
      // not restarted by every later report: the list is pushed again and again while output flows
      aloneTimer = window.setTimeout(claimSize, ALONE_CLAIM_MS);
    }
  }

  // ---- server messages ---------------------------------------------------------------------

  function onControl(message: TermServerMessage) {
    if (disposed && message.t !== 'marked') return;
    switch (message.t) {
      case 'snapshot': {
        requested = null;
        // Alone on this session, the size is ours. (state.owner is only still set here when the
        // server resends a snapshot on the same connection; a new connection starts undecided.)
        const owner = state.owner || message.session.viewers <= 1;
        const { cols, rows } = message;
        // A snapshot only draws correctly on a freshly reset terminal of the size it was taken
        // for, so our own sizing is held back until it is on screen. (The server may send
        // another snapshot later on the same connection; the newest one wins.)
        const snapshot = ++snapshotNo;
        applyingSnapshot = true;
        decoder = new TextDecoder();
        update({ synced: true, owner, following: false, cols, rows, error: null });
        inOrder(() => {
          term.reset();
          term.resize(cols, rows);
        });
        term.write(message.data);
        inOrder(() => {
          if (snapshot !== snapshotNo) return;
          applyingSnapshot = false;
          decideSize();
        });
        break;
      }
      case 'resize':
        requested = null;
        update({ cols: message.cols, rows: message.rows, owner: message.yours, following: !message.yours && !state.exit && !applyingSnapshot });
        inOrder(syncSize); // the server sends this at the exact point in the output where the size changes
        break;
      case 'exit':
        failMarks();
        term.options.disableStdin = true;
        term.options.cursorBlink = false;
        update({ exit: { exitCode: message.exitCode, signal: message.signal }, following: false });
        inOrder(syncSize);
        break;
      case 'marked':
        onMarked(message.id);
        break;
      case 'error':
        update({ error: message.message });
        break;
    }
  }

  /**
   * Run fn once everything written to the terminal so far has been drawn. xterm parses writes
   * in the background, in order, so this keeps resets and resizes at their place in the stream.
   * Skipped when the connection it belonged to is gone.
   */
  function inOrder(fn: () => void) {
    const connection = connectionNo;
    term.write('', () => {
      if (!disposed && connection === connectionNo) fn();
    });
  }

  function onMessage(data: string | ArrayBuffer) {
    // after dispose() the socket may live on for a moment to finish a delivery: only its answer matters
    if (disposed && typeof data !== 'string') return;
    if (typeof data === 'string') {
      let message: TermServerMessage;
      try {
        message = JSON.parse(data) as TermServerMessage;
      } catch {
        return; // not a control message we understand
      }
      onControl(message);
      return;
    }
    // Output only means something on top of this connection's snapshot.
    if (!state.synced) return;
    try {
      term.write(decoder.decode(data, { stream: true }));
    } catch {
      // xterm refuses more data when it is hopelessly behind. Start over from a fresh
      // snapshot rather than show a screen with a hole in it.
      socket?.reconnect();
    }
  }

  // ---- input -------------------------------------------------------------------------------

  function sendInput(bytes: Uint8Array<ArrayBuffer>) {
    if (state.synced && !state.exit) socket?.send(bytes);
  }
  let inputTransform: ((data: string) => string) | null = null;
  function sendText(text: string) {
    if (text !== '') sendInput(encoder.encode(text));
  }
  /** Input that does not come through xterm (key bar, compose bar, gestures). Like typing, it brings the view back to the bottom. */
  function sendTyped(text: string) {
    if (!state.synced || state.exit) return;
    toBottom();
    sendText(text);
  }
  /** Back to the live screen, ending any glide a flick left running. */
  function toBottom() {
    gestures.stopGlide();
    term.scrollToBottom();
  }

  // ---- delivery of whole messages ("mark" / "marked", see shared/api.ts) ----------------------

  let markNo = 0;
  const marks = new Map<number, { resolve: (delivered: boolean) => void; timer: number; onLate?: () => void }>();
  /** Marks given up on (timed out) that may still be answered on this connection. */
  const lateMarks = new Map<number, () => void>();
  /** Deliveries still sending their steps; the socket is closed only after them (dispose). */
  const delivering = new Set<Promise<Delivery>>();

  function settleMark(id: number, delivered: boolean) {
    const mark = marks.get(id);
    if (!mark) return;
    marks.delete(id);
    window.clearTimeout(mark.timer);
    mark.resolve(delivered);
  }
  function onMarked(id: number) {
    const late = lateMarks.get(id);
    lateMarks.delete(id);
    if (late) late();
    else settleMark(id, true);
  }
  function giveUpMark(id: number) {
    const onLate = marks.get(id)?.onLate;
    if (onLate) lateMarks.set(id, onLate);
    settleMark(id, false);
  }
  /** The connection is gone or replaced: nothing still waiting will be answered. */
  function failMarks() {
    lateMarks.clear();
    for (const id of [...marks.keys()]) settleMark(id, false);
  }

  async function runDelivery(steps: SendStep[], holdGuarded?: () => boolean, onLateConfirm?: () => void): Promise<Delivery> {
    const connection = connectionNo;
    const live = () => connection === connectionNo && state.synced && !state.exit;
    if (!live()) return 'failed';
    let held = false;
    for (const step of steps) {
      if (step.delayMs > 0) await new Promise((resolve) => window.setTimeout(resolve, step.delayMs));
      if (step.guard && holdGuarded?.()) {
        held = true;
        break;
      }
      if (!live() || !socket?.send(encoder.encode(step.data))) return 'failed';
      if (!disposed) toBottom();
    }
    const id = ++markNo;
    const answered = new Promise<boolean>((resolve) => {
      marks.set(id, { resolve, timer: window.setTimeout(() => giveUpMark(id), DELIVERY_TIMEOUT_MS), onLate: onLateConfirm });
    });
    send({ t: 'mark', id });
    if (!(await answered)) return 'failed';
    return held ? 'inserted' : 'delivered';
  }
  function deliver(steps: SendStep[], holdGuarded?: () => boolean, onLateConfirm?: () => void): Promise<Delivery> {
    const run = runDelivery(steps, holdGuarded, onLateConfirm);
    delivering.add(run);
    void run.finally(() => delivering.delete(run));
    return run;
  }

  let tmux: { prefix: string | null } | null = null;
  /** A program like vim has the screen. It asks to be told about the focus, which sets it apart from a tmux started by hand or over ssh. */
  const inEditor = () => tmux === null && term.buffer.active.type === 'alternate' && term.modes.applicationCursorKeysMode && term.modes.sendFocusMode;
  const inputModes = (): InputModes => ({ applicationCursor: term.modes.applicationCursorKeysMode, bracketedPaste: term.modes.bracketedPasteMode });

  const commandKey = hasCommandKey();
  /** What a key sends that xterm.js gets wrong or leaves to the browser; null for all others. */
  function ownKey(event: KeyboardEvent): string | null {
    if (isNewLineKey(event)) return NEW_LINE;
    const jump = commandKey ? jumpOf(event) : null;
    return jump && jumpSequence(jump, inputModes(), { editor: inEditor(), tmuxPrefix: tmux && prefixBytes(tmux.prefix) });
  }
  term.attachCustomKeyEventHandler((event) => {
    const bytes = ownKey(event);
    if (bytes === null) return true;
    if (event.type === 'keydown' && bytes !== '') term.input(bytes); // as if typed: through onData, and back to the bottom
    event.preventDefault(); // or the browser follows up: with a keypress, which xterm sends as Enter, or on Cmd+Left by going back a page
    return false;
  });

  function noteScroll() {
    const buffer = term.buffer.active;
    const scrolledUp = buffer.viewportY < buffer.baseY;
    if (scrolledUp !== state.scrolledUp) update({ scrolledUp });
  }

  const inputHandlers = [
    term.onData((text) => sendText(inputTransform ? inputTransform(text) : text)),
    // mouse reports in the legacy encoding arrive as "binary strings": one char per byte
    term.onBinary((binary) => sendInput(Uint8Array.from(binary, (ch) => ch.charCodeAt(0) & 0xff))),
    term.onSelectionChange(() => update({ hasSelection: term.hasSelection() })),
    term.onScroll(noteScroll),
    term.onWriteParsed(noteScroll),
  ];

  const gestures = enableTouchGestures(term, mount, { sendInput: sendTyped, onPinch: (scale) => options.onPinch?.(scale), onHold: (x, y) => options.onHold?.(x, y) });
  let stopCursorInView = () => {};
  let softKeyboard = true;
  const onFocus = () => update({ focused: true });
  const onBlur = () => update({ focused: false });
  function applySoftKeyboard() {
    if (softKeyboard) term.textarea?.removeAttribute('inputmode');
    else term.textarea?.setAttribute('inputmode', 'none');
  }

  // ---- lifetime ----------------------------------------------------------------------------

  const pingTimer = window.setInterval(() => send({ t: 'ping' }), PING_MS);

  void terminalFontReady(fontSize).then(() => {
    if (disposed) return;
    term.open(mount);
    opened = true;
    observer.observe(mount);
    term.textarea?.addEventListener('focus', onFocus);
    term.textarea?.addEventListener('blur', onBlur);
    applySoftKeyboard();
    stopCursorInView = keepCursorInView(term, mount, () => cellSize(term)?.height ?? 0);

    socket = openLiveSocket({
      path: '/ws/term/' + encodeURIComponent(options.sessionId),
      onStatus(status) {
        if (status === 'open') {
          // A new connection starts from nothing: its snapshot replaces whatever is on screen.
          connectionNo++;
          failMarks();
          applyingSnapshot = false;
          term.options.disableStdin = false;
          term.options.cursorBlink = true;
          update({ link: 'open', synced: false, owner: false, following: false, exit: null });
        } else if (status === 'retrying') {
          connectionNo++;
          failMarks();
          update({ link: 'reconnecting', synced: false, owner: false, following: false });
        }
      },
      onMessage,
      shouldRetry(event) {
        if (event.code === WS_CLOSE_UNKNOWN_SESSION) update({ link: 'unknown-session', synced: false, following: false });
        else if (event.code === WS_CLOSE_REFUSED) update({ link: 'refused', synced: false, following: false });
        // An ended session has nothing more to say: its final screen simply stays.
        else return state.exit === null;
        return false;
      },
    });
  });

  return {
    claimSize,
    noteViewers,
    setFontSize(px) {
      fontSize = px;
      syncSize();
    },
    focus: () => term.focus(),
    blur: () => term.blur(),
    setSoftKeyboard(allowed) {
      softKeyboard = allowed;
      applySoftKeyboard();
    },
    sendInput: sendTyped,
    deliver,
    screen() {
      const buffer = term.buffer.active;
      const rows: string[] = [];
      for (let y = buffer.baseY; y < buffer.baseY + term.rows; y++) rows.push(buffer.getLine(y)?.translateToString(true) ?? '');
      return { rows, cursorRow: buffer.cursorY };
    },
    setInputTransform(transform) {
      inputTransform = transform;
    },
    inputModes,
    setTmux(next) {
      tmux = next;
    },
    scrollToBottom: toBottom,
    getText(press) {
      const buffer = term.buffer.active;
      const rows: { text: string; wrapped: boolean }[] = [];
      for (let y = 0; y < buffer.length; y++) {
        const line = buffer.getLine(y);
        rows.push({ text: line?.translateToString(true) ?? '', wrapped: line?.isWrapped ?? false });
      }
      const screen = press && term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!screen) return { text: joinRows(rows).text, spot: null };
      const cell = (at: number, size: number, count: number) => clamp(Math.floor((at / size) * count), 0, count - 1);
      const row = buffer.viewportY + cell(press.y - screen.top, screen.height, term.rows);
      const before = buffer.getLine(row)?.translateToString(false, 0, cell(press.x - screen.left, screen.width, term.cols)) ?? '';
      const { text, offset } = joinRows(rows, { row, offset: before.length });
      return { text, spot: offset === null ? null : spotAt(text, offset) };
    },
    getSelection: () => term.getSelection(),
    dispose() {
      disposed = true;
      window.clearInterval(pingTimer);
      window.clearTimeout(resizeTimer);
      window.clearTimeout(aloneTimer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      // A message still on its way gets its last steps (its Enter) out before the socket goes.
      const closing = socket;
      if (delivering.size === 0) closing?.close();
      else void Promise.race([Promise.allSettled([...delivering]), new Promise((resolve) => window.setTimeout(resolve, DELIVERY_TIMEOUT_MS))]).then(() => closing?.close());
      gestures.dispose();
      stopCursorInView();
      term.textarea?.removeEventListener('focus', onFocus);
      term.textarea?.removeEventListener('blur', onBlur);
      for (const handler of inputHandlers) handler.dispose();
      term.dispose();
    },
  };
}
