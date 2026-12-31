// The look of opencode: a full-screen program on the alternate screen. The whole
// screen is redrawn from the state on every change and on every resize.

import type { RunOptions } from '../args.ts';
import { testHookLines } from '../args.ts';
import type { Conversation } from '../conversation.ts';
import { describeSession, formatCost, formatTokens } from '../conversation.ts';
import type { Decision, ToolCall, TurnContext, TurnView, Usage } from '../engine.ts';
import { WORD_MS } from '../engine.ts';
import { LineEditor } from '../editor.ts';
import type { Session } from '../history.ts';
import { FrameWriter } from '../live.ts';
import type { Block, BlockTheme } from '../render.ts';
import { definitionLines, renderBlock, revealWords, wordsIn } from '../render.ts';
import type { Choice } from '../select.ts';
import { SelectList } from '../select.ts';
import type { Key } from '../term.ts';
import { ansi, padEnd, restoreTerminal, shortPath, stringWidth, style, truncate, Tty, wrapText } from '../term.ts';
import { terminalTitle } from '../title.ts';

const ORANGE = 215;
const BLUE = 75;
const GREEN = 114;
const RED = 203;
const GRAY = 244;

const LOGO = [
  '█▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█',
  '█░░█ █░░█ █▀▀▀ █░░█ █░░░ █░░█ █░░█ █▀▀▀',
  '▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀  ▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀  ▀▀▀▀',
];
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const SPINNER_MS = 100;
const TOOL_MS = 450;
const INPUT_MAX_ROWS = 6;
const TOOL_MARKS: Record<ToolCall['tool'], string> = { read: '→ Read', edit: '← Edit', bash: '$', write: '← Write' };

const COMMANDS: readonly (readonly [string, string])[] = [
  ['/help', 'show this help'],
  ['/new', 'start a new session'],
  ['/sessions', 'switch to another saved session'],
  ['/exit', 'leave'],
];

const KEY_HELP: readonly (readonly [string, string])[] = [
  ['Enter', 'send'],
  ['Ctrl-J', 'new line'],
  ['Esc', 'interrupt the answer'],
  ['PgUp/PgDn', 'scroll'],
  ['Ctrl-C', 'clear the input; exit when it is empty'],
];

const theme: BlockTheme = { code: (line) => style.fg(BLUE, line), accent: (text) => style.fg(ORANGE, text) };
const bar = (text: string, color: number) => style.fg(color, '┃') + ' ' + text;

/** One item of the conversation as shown in the message pane. */
type Entry =
  | { kind: 'user'; text: string }
  /** "words" is how much of the answer has been revealed so far. */
  | { kind: 'text'; blocks: Block[]; words: number }
  | { kind: 'tool'; call: ToolCall; done: boolean }
  | { kind: 'raw'; lines: string[] };

interface Menu {
  /** A permission question sits in the input area; other menus take over the message pane. */
  place: 'input' | 'pane';
  /** Builds the heading for a width. */
  heading(width: number): string[];
  list: SelectList<unknown>;
  close(value: unknown): void;
}

function diffLine(line: string): string {
  return line.startsWith('+') ? style.fg(GREEN, line) : line.startsWith('-') ? style.fg(RED, line) : line;
}

function entryLines(entry: Entry, width: number): string[] {
  switch (entry.kind) {
    case 'user':
      return wrapText(entry.text, width - 2).map((line) => bar(line, BLUE));
    case 'text': {
      const lines = entry.blocks.flatMap((block, i) => [...(i > 0 ? [''] : []), ...renderBlock(block, width, theme)]);
      return revealWords(lines, entry.words);
    }
    case 'tool': {
      const head = style.fg(entry.done ? GRAY : ORANGE, TOOL_MARKS[entry.call.tool]) + ' ' + truncate(entry.call.target, width - 9);
      const detail = entry.done ? entry.call.output.map((line) => '  ' + diffLine(truncate(line, width - 2))) : [];
      return [head, ...detail];
    }
    case 'raw':
      return entry.lines;
  }
}

export class OpenCodeApp implements TurnView {
  private readonly conversation: Conversation;
  private readonly options: RunOptions;
  private readonly tty = new Tty();
  private readonly frames = new FrameWriter(this.tty);
  private readonly editor = new LineEditor();
  private entries: Entry[] = [];
  private menu: Menu | null = null;
  private turn: { abort: AbortController; spinner: NodeJS.Timeout } | null = null;
  private frame = 0;
  /** How many lines the message pane is scrolled up from its end. */
  private scroll = 0;
  private drawQueued = false;
  private closed = false;
  private finish: (code: number) => void = () => {};
  private fail: (error: unknown) => void = () => {};

  constructor(conversation: Conversation, options: RunOptions) {
    this.conversation = conversation;
    this.options = options;
  }

  /** Run until the user leaves; resolves with the exit code. The terminal is restored by then. */
  run(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.finish = resolve;
      this.fail = reject;
      this.tty.start({ altScreen: true }, {
        onKey: (key) => this.guard(() => this.onKey(key)),
        onResize: () => {
          // The terminal has re-arranged what was on it; the same frame must be written again.
          this.frames.forget();
          this.draw();
        },
        onClose: () => this.quit(0),
      });
      this.load(this.conversation.session);
      this.draw();
      const first = this.options.prompt;
      if (first !== null) this.guard(() => this.submit(first));
    });
  }

  // -------------------------------------------------------------- state

  /** Show a saved session in the message pane. */
  private load(session: Session): void {
    this.entries = session.turns.flatMap((turn): Entry[] => [
      { kind: 'user', text: turn.prompt },
      ...turn.steps.map((step): Entry =>
        step.kind === 'text' ? { kind: 'text', blocks: step.blocks, words: Infinity } : { kind: 'tool', call: step.call, done: true },
      ),
      ...(turn.outcome === 'interrupted' ? [this.note(style.fg(RED, 'Interrupted'))] : []),
    ]);
    this.scroll = 0;
  }

  private note(...lines: string[]): Entry {
    return { kind: 'raw', lines };
  }

  private quit(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.turn?.abort.abort();
    restoreTerminal();
    this.finish(code);
  }

  // -------------------------------------------------------------- drawing

  private requestDraw(): void {
    if (this.drawQueued) return;
    this.drawQueued = true;
    setImmediate(() => {
      this.drawQueued = false;
      this.draw();
    });
  }

  private draw(): void {
    if (this.closed) return;
    const { cols, rows } = this.tty;
    const bottom = this.bottomLines(cols);
    const paneRows = Math.max(0, rows - bottom.lines.length);
    const lines = [...this.paneLines(cols, paneRows), ...bottom.lines].slice(-rows);
    const cursorRow = lines.length - bottom.lines.length + bottom.cursor.row;
    let screen = ansi.hideCursor;
    for (let row = 0; row < rows; row++) {
      screen += ansi.moveTo(row, 0) + ansi.eraseLine + truncate(lines[row] ?? '', cols);
    }
    if (!this.menu && cursorRow >= 0) screen += ansi.moveTo(cursorRow, Math.min(bottom.cursor.col, cols - 1)) + ansi.showCursor;
    this.frames.write(screen);
    const topic = this.entries.find((entry) => entry.kind === 'user');
    this.tty.title(terminalTitle('opencode', { topic: topic?.text ?? null, cwd: this.conversation.cwd, frame: null }));
  }

  /** The message pane: the logo on a fresh start, a menu, or the end of the conversation. */
  private paneLines(cols: number, rows: number): string[] {
    const width = Math.max(10, cols - 4);
    let content: string[];
    if (this.menu?.place === 'pane') {
      content = this.menuLines(this.menu, width, rows);
    } else if (this.entries.length === 0) {
      return this.homeLines(cols, rows);
    } else {
      const all = this.entries.flatMap((entry) => [...entryLines(entry, width), '']);
      this.scroll = Math.max(0, Math.min(this.scroll, all.length - rows));
      content = all.slice(Math.max(0, all.length - rows - this.scroll), all.length - this.scroll);
    }
    const lines = content.slice(0, rows).map((line) => '  ' + line);
    return [...lines, ...Array.from({ length: rows - lines.length }, () => '')];
  }

  private homeLines(cols: number, rows: number): string[] {
    const logo = cols > stringWidth(LOGO[0] ?? '') ? LOGO.map((line) => style.fg(ORANGE, line)) : [style.bold('opencode')];
    const content = [...logo, '', style.dim('fake · ipsum only'), '', style.dim('/help commands · ctrl+c exit')];
    const top = Math.max(0, Math.floor((rows - content.length) / 2));
    const centered = content.map((line) => ' '.repeat(Math.max(0, Math.floor((cols - stringWidth(line)) / 2))) + line);
    const lines = [...Array.from({ length: top }, () => ''), ...centered].slice(0, rows);
    return [...lines, ...Array.from({ length: rows - lines.length }, () => '')];
  }

  private menuLines(menu: Menu, width: number, rows: number): string[] {
    const heading = menu.heading(width);
    const choices = menu.list.window(Math.max(1, rows - heading.length - 2)).map(({ choice, selected }) => {
      const label = truncate(choice.label, width - 2);
      return selected ? style.fg(ORANGE, '❯ ' + label) : '  ' + label;
    });
    return [...heading, ...choices, '', style.dim('↑/↓ select · enter · esc cancel')];
  }

  /** Everything below the message pane, and where the cursor goes in it. */
  private bottomLines(cols: number): { lines: string[]; cursor: { row: number; col: number } } {
    const width = Math.max(10, cols - 4);
    const { totals } = this.conversation;
    const usage = `${formatTokens(totals.inputTokens + totals.outputTokens)} tokens · ${formatCost(totals)}`;
    const room = cols - 4 - stringWidth(usage);
    const status = ' ' + style.dim(room >= 8 ? padEnd(shortPath(this.conversation.cwd, room), room + 2) + usage : usage);

    if (this.menu?.place === 'input') {
      const { heading, list } = this.menu;
      const buttons = list.choices.map((choice, i) => (i === list.index ? style.inverse(` ${choice.label} `) : ` ${choice.label} `));
      // Side by side when they fit, else one below the other.
      const row = buttons.join(' ');
      const lines = [...heading(width - 2), '', ...(stringWidth(row) <= width - 2 ? [row] : buttons), style.dim('←/→ select · enter · esc reject')];
      return { lines: [...lines.map((line) => ' ' + bar(line, ORANGE)), status], cursor: { row: 0, col: 0 } };
    }

    const layout = this.editor.layout(width - 2, INPUT_MAX_ROWS);
    const typed = this.editor.isEmpty ? [style.dim('Ask anything… "/help" for commands')] : layout.lines;
    const working = this.turn
      ? [`  ${style.fg(ORANGE, SPINNER[this.frame % SPINNER.length] ?? '')} ${style.dim('working · esc interrupt')}`, '']
      : [];
    const agent = style.fg(BLUE, 'Build') + style.dim(' · ' + this.conversation.model);
    const lines = [...working, ...[...typed, agent].map((line) => ' ' + bar(line, BLUE)), status];
    return { lines, cursor: { row: working.length + layout.row, col: 3 + layout.col } };
  }

  // -------------------------------------------------------------- keys

  /** Errors in key handling must end the program (through run()), not vanish in a callback. */
  private guard(action: () => void | Promise<void>): void {
    try {
      const pending = action();
      if (pending) pending.catch(this.fail);
    } catch (error) {
      this.fail(error);
    }
  }

  private choose<T>(place: Menu['place'], heading: Menu['heading'], choices: Choice<T>[]): Promise<T | null> {
    return new Promise((resolve) => {
      this.menu = { place, heading, list: new SelectList<unknown>(choices), close: (value) => resolve(value as T | null) };
      this.draw();
    });
  }

  private onKey(key: Key): void | Promise<void> {
    if (this.menu) {
      const value = this.menu.list.handle(key);
      if (value !== undefined) {
        const menu = this.menu;
        this.menu = null;
        menu.close(value);
      }
      return this.draw();
    }
    const page = Math.max(1, Math.floor(this.tty.rows / 2));
    switch (key.name) {
      case 'ctrl-c':
        if (this.editor.isEmpty) return this.quit(130);
        this.editor.clear();
        break;
      case 'ctrl-d':
        if (this.editor.isEmpty) return this.quit(0);
        break;
      case 'esc':
        this.turn?.abort.abort();
        break;
      case 'pageup':
        this.scroll += page;
        break;
      case 'pagedown':
        this.scroll = Math.max(0, this.scroll - page);
        break;
      case 'enter': {
        if (this.turn || this.editor.text.trim() === '') break;
        const text = this.editor.submit();
        return text.startsWith('/') ? this.command(text) : this.submit(text);
      }
      default:
        this.editor.handle(key);
    }
    this.draw();
  }

  private async command(text: string): Promise<void> {
    const name = text.trim().slice(1).split(/\s+/)[0] ?? '';
    switch (name) {
      case 'help':
        this.entries.push(this.note(...this.helpLines()));
        break;
      case 'new':
        this.conversation.startNew();
        this.entries = [];
        break;
      case 'sessions':
        await this.switchSession();
        break;
      case 'exit':
        return this.quit(0);
      default:
        this.entries.push(this.note(style.fg(RED, `Unknown command: /${name} (try /help)`)));
    }
    this.scroll = 0;
    this.draw();
  }

  private helpLines(): string[] {
    const width = Math.max(10, this.tty.cols - 4);
    return [
      style.bold('Commands'),
      ...definitionLines(COMMANDS, width),
      '',
      style.bold('Keys'),
      ...definitionLines(KEY_HELP, width),
      '',
      `Session: ${this.conversation.session.id}`,
      '',
      ...testHookLines(width),
    ];
  }

  private async switchSession(): Promise<void> {
    const sessions = this.conversation.history.list('opencode');
    if (sessions.length === 0) {
      this.entries.push(this.note(style.dim('No saved sessions yet.')));
      return;
    }
    const choices = sessions.map((session) => ({ label: describeSession(session), value: session }));
    const session = await this.choose('pane', () => [style.bold('Sessions'), ''], choices);
    if (session === null) return;
    this.conversation.resume(session);
    this.load(session);
  }

  private async submit(prompt: string): Promise<void> {
    this.entries.push({ kind: 'user', text: prompt });
    this.scroll = 0;
    const spinner = setInterval(() => {
      this.frame++;
      this.requestDraw();
    }, SPINNER_MS);
    this.turn = { abort: new AbortController(), spinner };
    this.draw();
    try {
      const result = await this.conversation.ask(prompt, this, this.turn.abort.signal);
      if (result.exitCode !== null) this.quit(result.exitCode);
    } finally {
      clearInterval(spinner);
      this.turn = null;
      this.draw();
    }
  }

  // -------------------------------------------------------------- TurnView

  thinking(ms: number, ctx: TurnContext): Promise<void> {
    return ctx.pace.sleep(ms, ctx.signal);
  }

  async text(blocks: Block[], ctx: TurnContext): Promise<void> {
    const entry: Entry = { kind: 'text', blocks, words: 0 };
    this.entries.push(entry);
    // Counted again on every step: a resize changes how the text is laid out.
    const total = () => wordsIn(entryLines({ ...entry, words: Infinity }, Math.max(10, this.tty.cols - 4)));
    while (entry.words < total()) {
      entry.words++;
      this.requestDraw();
      await ctx.pace.sleep(WORD_MS, ctx.signal);
    }
    entry.words = Infinity;
    this.requestDraw();
  }

  async tool(call: ToolCall, ctx: TurnContext): Promise<void> {
    const entry: Entry = { kind: 'tool', call, done: false };
    this.entries.push(entry);
    this.requestDraw();
    await ctx.pace.sleep(TOOL_MS, ctx.signal);
    entry.done = true;
    this.requestDraw();
  }

  async askPermission(call: ToolCall): Promise<Decision> {
    const what = call.tool === 'bash' ? '$ ' + call.target : 'edit ' + call.target;
    const heading = (width: number) => [
      style.fg(ORANGE, '△') + ' ' + style.bold('Permission required'),
      ...wrapText(what, width - 2).map((line) => '  ' + line),
    ];
    const choices: Choice<Decision>[] = [
      { label: 'Allow once', value: 'yes', hotkey: 'y' },
      { label: 'Allow always', value: 'always', hotkey: 'a' },
      { label: 'Reject', value: 'no', hotkey: 'n' },
    ];
    return (await this.choose('input', heading, choices)) ?? 'no';
  }

  bulk(lines: string[]): void {
    const last = this.entries[this.entries.length - 1];
    if (last?.kind === 'raw') last.lines.push(...lines);
    else this.entries.push(this.note(...lines));
    this.requestDraw();
  }

  interrupted(): void {
    this.entries.push(this.note(style.fg(RED, 'Interrupted')));
    this.requestDraw();
  }

  finished(usage: Usage): void {
    this.entries.push(this.note(style.fg(BLUE, '▣') + style.dim(` Build · ${this.conversation.model} · ${usage.seconds}s`)));
    this.requestDraw();
  }
}
