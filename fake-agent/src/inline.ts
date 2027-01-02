// The interactive loop of the inline flavours (claude, codex): a transcript that
// scrolls, an input area that stays at the bottom, menus, slash commands.
// What it all looks like comes from an InlineSkin.

import type { RunOptions } from './args.ts';
import { MODEL_CHOICES, testHookLines } from './args.ts';
import type { Conversation } from './conversation.ts';
import { describeSession } from './conversation.ts';
import type { Decision, ToolCall, TurnContext, TurnView, Usage } from './engine.ts';
import { hasWord, WORD_MS } from './engine.ts';
import type { InputLayout } from './editor.ts';
import { LineEditor } from './editor.ts';
import type { LiveFrame } from './live.ts';
import { LiveRegion } from './live.ts';
import type { Block, BlockTheme } from './render.ts';
import { definitionLines, renderBlock, revealWords, wordsIn } from './render.ts';
import type { Choice } from './select.ts';
import { SelectList } from './select.ts';
import type { Key } from './term.ts';
import { ansi, restoreTerminal, Tty } from './term.ts';
import { accountFolder } from './history.ts';
import { terminalTitle } from './title.ts';

export interface InputState {
  layout: InputLayout;
  isEmpty: boolean;
  /** Index into the skin's modes (Shift+Tab cycles). */
  mode: number;
  /** A passing message for the hint line, such as "press Ctrl-C again to exit". */
  notice: string | null;
  /** A turn is running. */
  working: boolean;
  /** Waiting for a usage limit to reset: when it does, in ms since 1970. */
  waitingFor: number | null;
}

export interface SlashCommand {
  about: string;
  run(app: InlineApp): void | Promise<void>;
}

export interface InlineSkin {
  theme: BlockTheme;
  /** Two columns put before the first line of an answer. */
  bullet: string;
  /** Labels of the modes Shift+Tab cycles through. */
  modes: readonly string[];
  commands: Record<string, SlashCommand>;
  welcome(conversation: Conversation, width: number): string[];
  /** The user's prompt as it stays in the transcript. */
  echo(prompt: string, width: number): string[];
  /** A short remark from the program itself. */
  note(text: string, width: number): string[];
  /** The input area, with the cursor position relative to its first line. */
  input(state: InputState, conversation: Conversation, width: number): LiveFrame & { cursor: { row: number; col: number } };
  /** The line shown while the agent works. "turn" counts the turns so far. */
  status(frame: number, seconds: number, turn: number): string;
  toolHead(call: ToolCall, width: number): string[];
  toolResult(call: ToolCall, width: number): string[];
  permission(call: ToolCall, width: number): { heading: string[]; choices: Choice<Decision>[] };
  menu(heading: string[], list: SelectList<unknown>, width: number): string[];
  interrupted(width: number): string[];
  /** Printed after each turn. */
  finished(usage: Usage, width: number): string[];
  /** Printed when leaving. */
  goodbye(conversation: Conversation): string[];
}

/** A piece of the transcript: its lines for a given terminal width. */
export type Item = (width: number) => string[];

const SPINNER_MS = 120;
/** The mark in the title moves once per this many steps of the spinner. */
const TITLE_EVERY = 8;
const TOOL_MS = 450;
const RESIZE_SETTLE_MS = 60;
const INPUT_MAX_ROWS = 8;
const QUIT_WINDOW_MS = 2000;

const KEY_HELP: readonly (readonly [string, string])[] = [
  ['Enter', 'send'],
  ['Ctrl-J', 'new line'],
  ['Esc', 'interrupt the answer'],
  ['Ctrl-C', 'interrupt, or clear the input; twice to quit'],
  ['Ctrl-D', 'quit'],
  ['Shift-Tab', 'next mode, where there are modes'],
];

interface Menu {
  /** Builds the heading for a width. */
  heading: Item;
  list: SelectList<unknown>;
  close(value: unknown): void;
}

/** An answer on its way out: "words" of it are visible, "printed" of its lines have scrolled into the transcript. */
interface Streaming {
  lines: Item;
  words: number;
  printed: number;
}

export class InlineApp implements TurnView {
  readonly conversation: Conversation;
  private readonly skin: InlineSkin;
  private readonly options: RunOptions;
  private readonly tty = new Tty();
  private readonly live = new LiveRegion(this.tty);
  private readonly editor = new LineEditor();
  /** Everything printed so far, kept so that it can be laid out again after a resize. */
  private transcript: Item[] = [];
  private streaming: Streaming | null = null;
  private menu: Menu | null = null;
  /** The turn in progress, if any. */
  private turn: { abort: AbortController; started: number; spinner: NodeJS.Timeout } | null = null;
  private frame = 0;
  /** The prompt being answered; it joins the conversation when its turn is over. */
  private asked: string | null = null;
  private mode = 0;
  private notice: string | null = null;
  private quitArmed: NodeJS.Timeout | null = null;
  private resizeTimer: NodeJS.Timeout | null = null;
  private wait: { resetsAt: number; timer: NodeJS.Timeout } | null = null;
  private finish: (code: number) => void = () => {};
  private fail: (error: unknown) => void = () => {};
  private closed = false;

  constructor(skin: InlineSkin, conversation: Conversation, options: RunOptions) {
    this.skin = skin;
    this.conversation = conversation;
    this.options = options;
  }

  /** Run until the user leaves; resolves with the exit code. The terminal is restored by then. */
  run(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.finish = resolve;
      this.fail = reject;
      this.tty.start({ altScreen: false }, {
        onKey: (key) => this.guard(() => this.onKey(key)),
        onResize: () => this.onResize(),
        onClose: () => this.quit(0),
        // Also on a crash or a signal, the input box must not be left behind.
        onRestore: () => this.live.render({ lines: [], cursor: null }),
      });
      this.guard(() => this.begin());
    });
  }

  // -------------------------------------------------------------- for skins and commands

  /** Add to the transcript: fixed lines, or lines that depend on the terminal width. */
  print(item: string[] | Item): void {
    if (this.closed) return;
    const render = typeof item === 'function' ? item : () => item;
    this.transcript.push(render);
    this.live.print(render(this.tty.cols), this.compose());
  }

  /** A remark from the program itself. */
  say(text: string): void {
    this.print((width) => [...this.skin.note(text, width), '']);
  }

  quit(code: number): void {
    if (this.closed) return;
    this.live.render({ lines: [], cursor: null });
    this.closed = true;
    this.turn?.abort.abort();
    if (this.quitArmed) clearTimeout(this.quitArmed);
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.endWait();
    const goodbye = this.conversation.session.turns.length > 0 ? this.skin.goodbye(this.conversation) : [];
    this.tty.write(goodbye.map((line) => line + '\r\n').join(''));
    restoreTerminal();
    this.finish(code);
  }

  showHelp(): void {
    const commands = Object.entries(this.skin.commands).map(([name, command]) => ['/' + name, command.about] as const);
    this.print((width) => [
      'Commands:',
      ...definitionLines(commands, width - 1),
      '',
      'Keys:',
      ...definitionLines(KEY_HELP, width - 1),
      '',
      ...testHookLines(width - 1),
      '',
    ]);
  }

  /** Forget the conversation; with "wipe", clear the screen as well. */
  startOver(wipe: boolean): void {
    this.conversation.startNew();
    if (!wipe) return;
    this.transcript = [];
    this.repaint();
    this.welcome();
  }

  async chooseModel(): Promise<void> {
    const choices = MODEL_CHOICES[this.conversation.flavor].map((model) => ({ label: model, value: model }));
    const model = await this.choose(() => ['Select model', ''], choices);
    if (model === null) return;
    this.conversation.model = model;
    this.say(`Model set to ${model}`);
  }

  /** Show the working indicator for a while, as /compact does. */
  async pretendToWork(ms: number): Promise<void> {
    const turn = this.startTurn();
    try {
      await this.conversation.pace.sleep(ms, turn.abort.signal);
    } finally {
      this.endTurn();
    }
  }

  // -------------------------------------------------------------- start-up

  private async begin(): Promise<void> {
    if (this.options.resume.kind === 'pick' && !(await this.pickSession())) return;
    this.conversation.opened();
    if (!(await this.settleAccount()) || !(await this.settleResume())) return;
    this.welcome();
    for (const turn of this.conversation.session.turns) {
      this.print((width) => [...this.skin.echo(turn.prompt, width), '']);
      for (const step of turn.steps) {
        if (step.kind === 'text') this.print((width) => [...this.answerLines(step.blocks, width), '']);
        else this.print((width) => [...this.skin.toolHead(step.call, width), ...this.skin.toolResult(step.call, width), '']);
      }
      if (turn.outcome === 'interrupted') this.print((width) => [...this.skin.interrupted(width), '']);
    }
    this.draw();
    if (this.options.prompt !== null) await this.submit(this.options.prompt);
  }

  private welcome(): void {
    this.print((width) => [...this.skin.welcome(this.conversation, width), '']);
  }

  /** A conversation begun in another account (config folder): the question the real claude asks then, in words of our own. False: the person left. */
  private async settleAccount(): Promise<boolean> {
    const { account } = this.conversation.session;
    if (account === undefined || account === accountFolder() || process.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG === '1') return true;
    const answer = await this.choose(() => ['This session belongs to another account', ''], [
      { label: 'Exit', value: 'exit' },
      { label: 'Change login', value: 'login' },
      { label: 'Continue in a copy', value: 'copy' },
    ]);
    if (answer === 'copy') this.conversation.takeCopy();
    else this.quit(0);
    return answer === 'copy';
  }

  /** What the real claude may ask before it goes on with a conversation that is long or some time old. False: the person left. */
  private async settleResume(): Promise<boolean> {
    const asked = (word: string) => this.conversation.session.turns.some((turn) => hasWord(turn.prompt, word));
    const recap = asked('recap');
    if (this.conversation.flavor !== 'claude' || (!recap && !asked('reask'))) return true;
    const answer = recap
      ? await this.choose(() => ['This session is 5h 2m old and 130k tokens.', ''], [
        { label: 'Resume from summary (recommended)', value: 'summary' },
        { label: 'Resume full session as-is', value: 'full' },
      ])
      : await this.choose(() => ['Resume this conversation?', ''], [
        { label: 'Yes, resume', value: 'full' },
        { label: 'No, exit', value: 'exit' },
      ]);
    if (answer === 'exit') this.quit(0);
    return answer !== 'exit';
  }

  private async pickSession(): Promise<boolean> {
    const sessions = this.conversation.history.list(this.conversation.flavor);
    if (sessions.length === 0) {
      this.print(['No conversations found to resume.']);
      this.quit(1);
      return false;
    }
    const choices = sessions.map((session) => ({ label: describeSession(session), value: session }));
    const session = await this.choose(() => ['Resume a session', ''], choices);
    if (session === null) {
      this.quit(0);
      return false;
    }
    this.conversation.resume(session);
    return true;
  }

  // -------------------------------------------------------------- drawing

  /** The lines that are redrawn in place: the growing line of an answer, then a menu or the input area. */
  private compose(): LiveFrame {
    const width = this.tty.cols;
    const top: string[] = [];
    if (this.streaming) {
      const growing = revealWords(this.streaming.lines(width), this.streaming.words).slice(this.streaming.printed);
      if (growing.length > 0) top.push(...growing, '');
    }
    if (this.menu) {
      return { lines: [...top, ...this.skin.menu(this.menu.heading(width), this.menu.list, width)], cursor: null };
    }
    if (this.turn) {
      const seconds = Math.floor((Date.now() - this.turn.started) / 1000);
      top.push(this.skin.status(this.frame, seconds, this.conversation.session.turns.length), '');
    }
    const state: InputState = {
      layout: this.editor.layout(Math.max(4, width - 6), INPUT_MAX_ROWS),
      isEmpty: this.editor.isEmpty,
      mode: this.mode,
      notice: this.notice,
      working: this.turn !== null,
      waitingFor: this.wait?.resetsAt ?? null,
    };
    const input = this.skin.input(state, this.conversation, width);
    return { lines: [...top, ...input.lines], cursor: { row: top.length + input.cursor.row, col: input.cursor.col } };
  }

  private draw(): void {
    if (this.closed) return;
    this.live.render(this.compose());
    const { flavor, cwd, session } = this.conversation;
    this.tty.title(terminalTitle(flavor, { topic: session.turns[0]?.prompt ?? this.asked, cwd, frame: this.turn && !this.menu ? Math.floor(this.frame / TITLE_EVERY) : null }));
  }

  /**
   * Clear everything, scrollback included, and print the transcript again for
   * the current width. After a resize the terminal has re-wrapped what was on
   * screen in its own way, so nothing there can be trusted or patched up.
   */
  private repaint(): void {
    if (this.closed) return;
    const width = this.tty.cols;
    const lines = this.transcript.flatMap((item) => item(width));
    if (this.streaming) {
      const revealed = revealWords(this.streaming.lines(width), this.streaming.words);
      this.streaming.printed = Math.max(0, revealed.length - 1);
      lines.push(...revealed.slice(0, this.streaming.printed));
    }
    this.tty.write(ansi.clearAll);
    this.live.forget();
    this.live.print(lines, this.compose());
  }

  private onResize(): void {
    // A window being dragged sends many sizes; wait for the last one.
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => this.repaint(), RESIZE_SETTLE_MS);
  }

  private answerLines(blocks: Block[], width: number): string[] {
    const lines = blocks.flatMap((block, i) => [...(i > 0 ? [''] : []), ...renderBlock(block, width - 2, this.skin.theme)]);
    return lines.map((line, i) => (i === 0 ? this.skin.bullet : line === '' ? '' : '  ') + line);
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

  private choose<T>(heading: Item, choices: Choice<T>[]): Promise<T | null> {
    return new Promise((resolve) => {
      this.menu = { heading, list: new SelectList<unknown>(choices), close: (value) => resolve(value as T | null) };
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
    if (key.name === 'ctrl-c') return this.onCtrlC();
    this.disarmQuit();
    switch (key.name) {
      case 'esc':
        this.turn?.abort.abort();
        if (this.wait && this.editor.isEmpty) {
          this.endWait();
          this.say('Automatic continue cancelled');
        }
        break;
      case 'enter': {
        if (this.turn || this.editor.text.trim() === '') break;
        const text = this.editor.submit();
        return text.startsWith('/') ? this.command(text) : this.submit(text);
      }
      case 'ctrl-d':
        if (this.editor.isEmpty && !this.turn) return this.quit(0);
        break;
      case 'shift-tab':
        this.mode = (this.mode + 1) % this.skin.modes.length;
        break;
      case 'ctrl-l':
        return this.repaint();
      default:
        this.editor.handle(key);
    }
    this.draw();
  }

  /** Ctrl-C interrupts a running turn, else clears the input, else (pressed twice) quits. */
  private onCtrlC(): void {
    if (this.turn) {
      this.turn.abort.abort();
    } else if (!this.editor.isEmpty) {
      this.editor.clear();
    } else if (this.quitArmed) {
      return this.quit(130);
    } else {
      this.notice = 'Press Ctrl-C again to exit';
      this.quitArmed = setTimeout(() => {
        this.disarmQuit();
        this.draw();
      }, QUIT_WINDOW_MS);
    }
    this.draw();
  }

  private disarmQuit(): void {
    if (this.quitArmed) clearTimeout(this.quitArmed);
    this.quitArmed = null;
    this.notice = null;
  }

  // -------------------------------------------------------------- turns

  private startTurn(): { abort: AbortController } {
    const spinner = setInterval(() => {
      this.frame++;
      this.draw();
    }, SPINNER_MS);
    this.turn = { abort: new AbortController(), started: Date.now(), spinner };
    this.draw();
    return this.turn;
  }

  private endTurn(): void {
    if (this.turn) clearInterval(this.turn.spinner);
    this.turn = null;
    this.draw();
  }

  private async command(text: string): Promise<void> {
    const name = text.trim().slice(1).split(/\s+/)[0] ?? '';
    const command = this.skin.commands[name];
    this.print((width) => [...this.skin.echo(text.trim(), width), '']);
    if (!command) return this.say(`Unknown command: /${name} (try /help)`);
    await command.run(this);
  }

  /** What follows on a limit that is used up: a menu, or waiting for the reset and continuing by itself. */
  private async afterLimit(): Promise<void> {
    const { limit, after } = this.conversation.limited ?? {};
    if (!limit || after === 'stop' || this.closed) return;
    const choices = [
      { label: 'Stop and wait for limit to reset', value: 'stop' },
      { label: 'Upgrade your plan', value: 'upgrade' },
      { label: 'Add funds to continue with extra usage', value: 'funds' },
    ];
    if (after === 'menu') {
      const chosen = await this.choose(() => ['What do you want to do?', 'Enter to confirm · Esc to cancel', ''], choices);
      if (chosen !== null && chosen !== 'stop') this.say('You just spent money (not really): ' + chosen);
      return;
    }
    const timer = setTimeout(() => this.guard(() => {
      this.endWait();
      this.say('Usage limit reset · Continuing automatically');
      return this.submit('Continue the task you were working on.');
    }), Math.max(0, limit.resetsAt - Date.now()) + 1000);
    this.wait = { resetsAt: limit.resetsAt, timer };
    this.draw();
  }

  private endWait(): void {
    if (this.wait) clearTimeout(this.wait.timer);
    this.wait = null;
  }

  private async submit(prompt: string): Promise<void> {
    this.endWait();
    this.print((width) => [...this.skin.echo(prompt, width), '']);
    this.asked = prompt;
    const turn = this.startTurn();
    try {
      const result = await this.conversation.ask(prompt, this, turn.abort.signal);
      if (result.exitCode !== null) this.quit(result.exitCode);
    } finally {
      this.asked = null;
      this.endTurn();
    }
    await this.afterLimit();
  }

  // -------------------------------------------------------------- TurnView

  thinking(ms: number, ctx: TurnContext): Promise<void> {
    return ctx.pace.sleep(ms, ctx.signal);
  }

  async text(blocks: Block[], ctx: TurnContext): Promise<void> {
    // Laying out is only repeated when the width changes.
    let laidOut: { width: number; lines: string[] } | null = null;
    const lines: Item = (width) => {
      if (laidOut?.width !== width) laidOut = { width, lines: this.answerLines(blocks, width) };
      return laidOut.lines;
    };
    const streaming: Streaming = { lines, words: 0, printed: 0 };
    this.streaming = streaming;
    try {
      while (streaming.words < wordsIn(lines(this.tty.cols))) {
        streaming.words++;
        // Lines that are complete scroll into the transcript; the last one keeps growing in place.
        const revealed = revealWords(lines(this.tty.cols), streaming.words);
        const complete = revealed.slice(streaming.printed, -1);
        streaming.printed += complete.length;
        if (complete.length > 0) this.live.print(complete, this.compose());
        else this.draw();
        await ctx.pace.sleep(WORD_MS, ctx.signal);
      }
    } finally {
      // Finished or interrupted: what was revealed so far becomes part of the transcript.
      this.streaming = null;
      const { words, printed } = streaming;
      if (!this.closed) this.live.print([...revealWords(lines(this.tty.cols), words).slice(printed), ''], this.compose());
      this.transcript.push((width) => [...revealWords(lines(width), words), '']);
    }
  }

  async tool(call: ToolCall, ctx: TurnContext): Promise<void> {
    this.print((width) => this.skin.toolHead(call, width));
    try {
      await ctx.pace.sleep(TOOL_MS, ctx.signal);
    } finally {
      this.print((width) => [...this.skin.toolResult(call, width), '']);
    }
  }

  async askPermission(call: ToolCall): Promise<Decision> {
    const choices = this.skin.permission(call, this.tty.cols).choices;
    return (await this.choose((width) => this.skin.permission(call, width).heading, choices)) ?? 'no';
  }

  bulk(lines: string[]): void {
    this.print(lines);
  }

  interrupted(): void {
    this.print((width) => [...this.skin.interrupted(width), '']);
  }

  finished(usage: Usage): void {
    this.print((width) => this.skin.finished(usage, width));
  }
}
