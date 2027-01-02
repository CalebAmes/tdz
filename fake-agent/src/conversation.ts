// One running conversation: the session being recorded plus everything a turn needs.
// Shared by the interactive flavours and the one-shot mode.

import { spawn } from 'node:child_process';
import type { Flavor, Pace, Step, TurnResult, TurnView, Usage } from './engine.ts';
import { hasWord, planTurn, runTurn } from './engine.ts';
import type { History, Session } from './history.ts';
import { sessionTitle } from './history.ts';
import type { Hooks } from './hooks.ts';
import type { AfterLimit, Limit } from './limit.ts';
import { limitFor, limitMessage } from './limit.ts';
import { HookRunner, NO_HOOKS } from './hooks.ts';
import { blocksToMarkdown } from './render.ts';
import type { Rng } from './ipsum.ts';

export interface ConversationSetup {
  flavor: Flavor;
  cwd: string;
  model: string;
  /** Permission questions are possible at all (false for one-shot runs). */
  canAsk: boolean;
  /** The user said never to ask (--dangerously-skip-permissions, --full-auto). */
  autoApprove: boolean;
  history: History;
  rng: Rng;
  pace: Pace;
  /** Commands to run when the agent asks, finishes a turn, or is given a prompt (see hooks.ts). */
  hooks?: Hooks;
  /** Further folders the agent was told to work in (claude --add-dir). Only shown. */
  addDirs?: string[];
}

export class Conversation {
  readonly flavor: Flavor;
  readonly cwd: string;
  readonly addDirs: readonly string[];
  readonly history: History;
  readonly pace: Pace;
  readonly rng: Rng;
  model: string;
  session: Session;
  readonly totals: Usage = { inputTokens: 0, outputTokens: 0, seconds: 0 };
  private readonly canAsk: boolean;
  private autoApprove: boolean;
  private readonly hooks: HookRunner;
  /** The limit the last prompt ran into, and what happens next. */
  limited: { limit: Limit; after: AfterLimit } | null = null;
  /** The prompt being answered. */
  private asking: string | null = null;
  /** What runs in the background: one command line each. */
  readonly background: string[] = [];
  /** It was told to take its time when it is asked to end. */
  slowToEnd = false;

  constructor(setup: ConversationSetup) {
    this.flavor = setup.flavor;
    this.cwd = setup.cwd;
    this.addDirs = setup.addDirs ?? [];
    this.model = setup.model;
    this.history = setup.history;
    this.pace = setup.pace;
    this.rng = setup.rng;
    this.canAsk = setup.canAsk;
    this.autoApprove = setup.autoApprove;
    this.session = this.history.create(this.flavor, this.cwd, this.model);
    this.hooks = new HookRunner(setup.hooks ?? NO_HOOKS, { flavor: this.flavor, cwd: this.cwd, sessionId: () => this.session.id, transcript: () => this.history.fileOf(this.session), background: () => this.background });
  }

  /** Drop the current session and start an empty one. */
  startNew(): void {
    this.session = this.history.create(this.flavor, this.cwd, this.model);
    this.hooks.started('clear');
  }

  /** Continue a saved session. */
  resume(session: Session): void {
    this.session = session;
  }

  /** The conversation is there to be talked in; to be called once it is known which one. */
  opened(): void {
    this.hooks.started(this.session.turns.length > 0 ? 'resume' : 'startup');
  }

  /** Go on with a copy of the conversation, as one of this account. */
  takeCopy(): void {
    this.session = this.history.copy(this.session);
    this.history.save(this.session);
    this.hooks.started('fork');
  }

  /** The program was told to end: what was being answered is not lost. */
  saveUnfinished(): void {
    if (this.asking === null) return;
    this.session.turns.push({ prompt: this.asking, at: new Date().toISOString(), outcome: 'interrupted', steps: [] });
    this.asking = null;
    this.history.save(this.session);
  }

  /** The test hooks that are about the program and not about its answer. */
  private prepare(prompt: string): void {
    if (this.flavor !== 'claude') return;
    if (hasWord(prompt, 'stubborn')) this.slowToEnd = true;
    if (!hasWord(prompt, 'background')) return;
    // (the name of a snapshot of the shell's settings is how a command of the real one is told from its other processes)
    spawn('/bin/sh', ['-c', ': /shell-snapshots/snapshot-sh-fake.sh; sleep 300; exit'], { stdio: 'ignore' }).on('error', () => {}).unref();
    this.background.push('sleep 300');
  }

  /** Run one prompt through the view and record the result in the session file. */
  async ask(prompt: string, view: TurnView, signal: AbortSignal): Promise<TurnResult> {
    this.limited = this.flavor === 'claude' ? limitFor(prompt) : null;
    const plan: Step[] = this.limited
      ? [{ kind: 'think', ms: 700 }, { kind: 'limit', message: limitMessage(this.limited.limit) }]
      : planTurn(prompt, this.rng, { askPermission: this.canAsk && !this.autoApprove });
    this.asking = prompt;
    await this.hooks.promptSubmitted(prompt);
    this.prepare(prompt);
    const result = await runTurn(plan, view, { pace: this.pace, signal, prompt, cwd: this.cwd, rng: this.rng, onAsk: (call) => this.hooks.permissionAsked(call) });
    if (result.always) this.autoApprove = true;
    this.asking = null;
    this.session.turns.push({ prompt, at: new Date().toISOString(), outcome: result.outcome, steps: result.shown });
    this.history.save(this.session);
    this.totals.inputTokens += result.usage.inputTokens;
    this.totals.outputTokens += result.usage.outputTokens;
    this.totals.seconds += result.usage.seconds;
    // As with the real tools: an interrupted turn is not a finished one.
    if (result.outcome === 'limited' && this.limited) {
      this.hooks.limitHit(limitMessage(this.limited.limit));
    } else if (result.outcome !== 'interrupted') {
      const said = result.shown.findLast((step) => step.kind === 'text');
      this.hooks.turnEnded(prompt, said ? blocksToMarkdown(said.blocks) : '');
    }
    return result;
  }
}

/** "1234" → "1.2k". */
export function formatTokens(count: number): string {
  return count < 1000 ? String(count) : (count / 1000).toFixed(1) + 'k';
}

/** A made-up price, so cost lines have something to show. */
export function formatCost(usage: Usage): string {
  return '$' + ((usage.inputTokens * 3 + usage.outputTokens * 15) / 1_000_000).toFixed(4);
}

export function formatAge(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  if (minutes < 60 * 24) return Math.round(minutes / 60) + 'h ago';
  return Math.round(minutes / (60 * 24)) + 'd ago';
}

/** One line for a list of sessions: first prompt, size, age. */
export function describeSession(session: Session): string {
  const count = session.turns.length;
  return `${sessionTitle(session)} · ${count} ${count === 1 ? 'prompt' : 'prompts'} · ${formatAge(session.updatedAt)}`;
}
