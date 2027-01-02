// What an agent does with one prompt, independent of how a flavour draws it:
// planTurn decides the steps (think, talk, use tools, ask permission, test
// hooks), runTurn plays them through a TurnView.

import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Rng } from './ipsum.ts';
import * as ipsum from './ipsum.ts';
import type { Block } from './render.ts';
import { countWords } from './render.ts';

export type Flavor = 'claude' | 'codex' | 'opencode';
export const FLAVORS: readonly Flavor[] = ['claude', 'codex', 'opencode'];

export interface ToolCall {
  tool: 'read' | 'edit' | 'bash' | 'write';
  /** The file path, or the command line for bash. */
  target: string;
  /** One line saying what happened, e.g. "Read 120 lines". */
  summary: string;
  /** Command output or diff lines. */
  output: string[];
  needsPermission: boolean;
  /** For "write": the text really appended to the target file in the working directory. */
  append?: string;
}

export type Step =
  | { kind: 'think'; ms: number }
  | { kind: 'text'; blocks: Block[] }
  | { kind: 'tool'; call: ToolCall }
  | { kind: 'spam'; lines: number }
  | { kind: 'limit'; message: string }
  | { kind: 'crash' }
  | { kind: 'exit'; code: number };

/** The steps worth keeping in the history: what was said and done. */
export type ShownStep = Extract<Step, { kind: 'text' | 'tool' }>;

export type Decision = 'yes' | 'always' | 'no';
/** 'limited': a usage limit is used up (see limit.ts). */
export type Outcome = 'done' | 'interrupted' | 'denied' | 'limited';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  seconds: number;
}

/** Words in the prompt that trigger special behaviour, for testing whatever hosts the agent. */
export const TEST_HOOKS: readonly (readonly [string, string])[] = [
  ['danger', 'always ask for permission before a tool call'],
  ['spam', 'print about 2000 lines as fast as possible'],
  ['long', 'a very long answer (about a minute at normal speed)'],
  ['wide', 'lines wider than the terminal, and a table'],
  ['unicode', 'CJK, emoji, box drawing and combining characters'],
  ['write', 'really append to fake-agent-notes.md in the working directory'],
  ['limit', 'claude: use up the session limit ("limit 20s"; with "menu", "wait", "weekly" or "again", see the README)'],
  ['crash', 'fail with an error, exit code 1'],
  ['exit N', 'answer, then exit with code N'],
  ['background', 'claude: leave a real "sleep" running, and say so when the turn ends'],
  ['stubborn', 'claude: from then on take four seconds to end when told to'],
  ['reask', 'claude: when this conversation is opened again, ask "Resume this conversation?" first'],
  ['recap', 'claude: the same, with "Resume from summary" among the answers'],
  ['unmovable', 'claude: make this conversation fail to open in another account'],
];

export const NOTES_FILE = 'fake-agent-notes.md';
export const SPAM_LINES = 2000;
/** Pause between two words of a streamed answer, at normal speed. */
export const WORD_MS = 30;
const LONG_ANSWER_MS = 60_000;
const SPAM_BATCH = 25;

/** Thrown through a turn when the user interrupts it. */
export class Interrupted extends Error {}

/** Thrown by the "crash" test hook; nothing catches it on purpose. */
export class SimulatedCrash extends Error {
  constructor() {
    super('simulated crash: the neural link dropped (the prompt contained "crash")');
    this.name = 'SimulatedCrash';
  }
}

// ---------------------------------------------------------------- pace

/** All waiting goes through a Pace so that FAKE_AGENT_SPEED can scale or remove it. */
export interface Pace {
  /** Resolves after ms (scaled); rejects with Interrupted as soon as the signal aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/**
 * "speed" is a multiplier: 2 is twice as fast, 0.5 half as fast, 0 or "instant" removes
 * every delay. Even then each sleep gives way to pending input, so a turn can still be interrupted.
 */
export function createPace(speed: number): Pace {
  return {
    sleep(ms, signal) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Interrupted());
        if (speed === 0 || ms === 0) return setImmediate(resolve);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Interrupted());
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms / speed);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

/** Reads FAKE_AGENT_SPEED; null when it is not a usable value. */
export function parseSpeed(value: string | undefined): number | null {
  if (value === undefined || value === '') return 1;
  if (value === 'instant') return 0;
  const speed = Number(value);
  return Number.isFinite(speed) && speed >= 0 ? speed : null;
}

// ---------------------------------------------------------------- planning

export function hasWord(prompt: string, word: string): boolean {
  return new RegExp('\\b' + word + '\\b', 'i').test(prompt);
}

function readCall(rng: Rng): ToolCall {
  const lines = ipsum.randomInt(rng, 12, 480);
  return { tool: 'read', target: ipsum.filePath(rng), summary: `Read ${lines} lines`, output: [], needsPermission: false };
}

function editCall(rng: Rng, needsPermission: boolean): ToolCall {
  const target = ipsum.filePath(rng);
  return { tool: 'edit', target, summary: 'Updated with 2 additions and 1 removal', output: ipsum.diffLines(rng), needsPermission };
}

function bashCall(rng: Rng, needsPermission: boolean): ToolCall {
  const { command, output } = needsPermission ? ipsum.riskyCommand(rng) : ipsum.shellCommand(rng);
  return { tool: 'bash', target: command, summary: `Ran ${command}`, output, needsPermission };
}

function writeCall(rng: Rng): ToolCall {
  const append = `## ${new Date().toISOString()}\n\n${ipsum.sentence(rng)}\n\n`;
  return { tool: 'write', target: NOTES_FILE, summary: 'Appended 1 note', output: [], needsPermission: false, append };
}

/**
 * Decide what happens for one prompt. "askPermission" is false when nobody can
 * be asked (one-shot runs) or when the user said not to ask.
 */
export function planTurn(prompt: string, rng: Rng, options: { askPermission: boolean }): Step[] {
  const steps: Step[] = [{ kind: 'think', ms: ipsum.randomInt(rng, 700, 1600) }];
  if (hasWord(prompt, 'crash')) return [...steps, { kind: 'crash' }];

  const toolCount = ipsum.randomInt(rng, 0, 3);
  for (let i = 0; i < toolCount; i++) {
    if (rng() < 0.5) steps.push({ kind: 'text', blocks: [ipsum.paragraph(rng, 1)] });
    const roll = rng();
    steps.push({ kind: 'tool', call: roll < 0.5 ? readCall(rng) : roll < 0.75 ? editCall(rng, false) : bashCall(rng, false) });
  }
  const risky = hasWord(prompt, 'danger') || rng() < 1 / 3;
  if (risky && options.askPermission) {
    steps.push({ kind: 'tool', call: rng() < 0.5 ? editCall(rng, true) : bashCall(rng, true) });
  }
  if (hasWord(prompt, 'write')) steps.push({ kind: 'tool', call: writeCall(rng) });

  const special: Step[] = [];
  if (hasWord(prompt, 'spam')) special.push({ kind: 'spam', lines: SPAM_LINES });
  if (hasWord(prompt, 'long')) special.push({ kind: 'text', blocks: ipsum.longAnswer(rng, LONG_ANSWER_MS / WORD_MS) });
  if (hasWord(prompt, 'wide')) special.push({ kind: 'text', blocks: ipsum.wideBlocks(rng) });
  if (hasWord(prompt, 'unicode')) special.push({ kind: 'text', blocks: ipsum.unicodeBlocks() });
  steps.push(...(special.length > 0 ? special : [{ kind: 'text', blocks: ipsum.answer(rng) } as const]));

  const exit = /\bexit\s+(\d{1,3})\b/i.exec(prompt);
  if (exit) {
    const code = Math.min(255, Number(exit[1]));
    steps.push({ kind: 'text', blocks: [{ kind: 'para', text: `Exiting with code ${code}, as asked.` }] });
    steps.push({ kind: 'exit', code });
  }
  return steps;
}

// ---------------------------------------------------------------- running

export interface TurnContext {
  pace: Pace;
  signal: AbortSignal;
}

/** How a flavour shows a turn. Every waiting method must reject with Interrupted when ctx.signal aborts. */
export interface TurnView {
  thinking(ms: number, ctx: TurnContext): Promise<void>;
  /** Stream an answer. */
  text(blocks: Block[], ctx: TurnContext): Promise<void>;
  /** Show a tool call and its result. */
  tool(call: ToolCall, ctx: TurnContext): Promise<void>;
  askPermission(call: ToolCall, ctx: TurnContext): Promise<Decision>;
  /** Print many lines at once, with no animation. */
  bulk(lines: string[]): void;
  interrupted(): void;
  /** The turn is over, however it ended. */
  finished(usage: Usage): void;
}

export interface TurnResult {
  outcome: Outcome;
  /** Set when the prompt asked the agent to exit. */
  exitCode: number | null;
  /** The user answered a permission question with "don't ask again". */
  always: boolean;
  shown: ShownStep[];
  usage: Usage;
}

function appendNote(cwd: string, call: ToolCall): void {
  const file = join(cwd, call.target);
  const header = existsSync(file) ? '' : '# Fake agent notes\n\n';
  appendFileSync(file, header + (call.append ?? ''));
}

/** Play a planned turn. Rejects only for the crash hook (SimulatedCrash) and real errors. */
export async function runTurn(
  plan: Step[],
  view: TurnView,
  options: TurnContext & { prompt: string; cwd: string; rng: Rng; /** Called just before the user is asked for permission. */ onAsk?: (call: ToolCall) => void },
): Promise<TurnResult> {
  const ctx: TurnContext = { pace: options.pace, signal: options.signal };
  const started = Date.now();
  const shown: ShownStep[] = [];
  let outcome: Outcome = 'done';
  let exitCode: number | null = null;
  let always = false;

  const say = async (step: Extract<Step, { kind: 'text' }>) => {
    shown.push(step);
    await view.text(step.blocks, ctx);
  };

  try {
    steps: for (const step of plan) {
      switch (step.kind) {
        case 'think':
          await view.thinking(step.ms, ctx);
          break;
        case 'text':
          await say(step);
          break;
        case 'tool': {
          if (step.call.needsPermission && !always) {
            options.onAsk?.(step.call);
            const decision = await view.askPermission(step.call, ctx);
            if (decision === 'no') {
              outcome = 'denied';
              await say({ kind: 'text', blocks: [{ kind: 'para', text: "Understood, I won't do that. Tell me how you'd like to proceed." }] });
              break steps;
            }
            always = decision === 'always';
          }
          if (step.call.append !== undefined) appendNote(options.cwd, step.call);
          shown.push(step);
          await view.tool(step.call, ctx);
          break;
        }
        case 'spam':
          for (let done = 0; done < step.lines; done += SPAM_BATCH) {
            const count = Math.min(SPAM_BATCH, step.lines - done);
            view.bulk(Array.from({ length: count }, (_, i) => ipsum.spamLine(options.rng, done + i)));
            await ctx.pace.sleep(0, ctx.signal);
          }
          break;
        case 'limit':
          outcome = 'limited';
          await say({ kind: 'text', blocks: [{ kind: 'para', text: step.message }] });
          break steps;
        case 'crash':
          throw new SimulatedCrash();
        case 'exit':
          exitCode = step.code;
          break;
      }
    }
  } catch (error) {
    if (!(error instanceof Interrupted)) throw error;
    outcome = 'interrupted';
    view.interrupted();
  }

  const words = shown.reduce((sum, step) => sum + (step.kind === 'text' ? countWords(step.blocks) : 0), 0);
  const tools = shown.filter((step) => step.kind === 'tool').length;
  const usage: Usage = {
    inputTokens: 900 + options.prompt.length + tools * 180,
    outputTokens: Math.round(words * 1.3) + tools * 45,
    seconds: Math.round((Date.now() - started) / 1000),
  };
  view.finished(usage);
  return { outcome, exitCode, always, shown, usage };
}
