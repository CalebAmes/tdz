// The launch-time hooks of the real tools, honoured by the stand-ins so that whatever hosts them
// (TDZ's "the agent needs you" signals) can be built and tested offline.
//
//   claude --settings <file-or-json>   hooks.Notification run when a permission dialog comes up,
//                                      hooks.Stop when a turn ends, hooks.UserPromptSubmit when a
//                                      prompt is sent, hooks.StopFailure instead of Stop when a
//                                      usage limit is used up, hooks.SessionStart when a conversation
//                                      begins, is resumed or cleared; each is a shell command that gets the event
//                                      as a JSON object on stdin.
//   codex -c 'notify=["prog","arg"]'   the program is run when a turn ends, with the event as a
//                                      JSON object in one more argument.
//   opencode                           has no such thing.
//
// Hook commands run on their own: detached from the terminal, output discarded, killed after a
// while. Whatever they do, the agent's UI is not disturbed and does not wait.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Flavor, ToolCall } from './engine.ts';

/** A hook as claude has them (a shell command line) or as codex has it (a program and its arguments). */
export type HookCommand = { shell: string } | { argv: string[] };

export interface Hooks {
  /** Run when the agent asks for permission. */
  permission: HookCommand[];
  /** Run when a turn ends by itself (not when it is interrupted). */
  turnEnd: HookCommand[];
  /** Run when the user sends a prompt. */
  prompt: HookCommand[];
  /** Run when a turn ends on an error. */
  failure: HookCommand[];
  /** Run when a conversation begins, is resumed, cleared or copied. */
  start: HookCommand[];
}

export const NO_HOOKS: Hooks = { permission: [], turnEnd: [], prompt: [], failure: [], start: [] };

const HOOK_TIMEOUT_MS = 10_000;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The "command" hooks of one event in claude's settings: [{ matcher?, hooks: [{ type: "command", command }] }]. */
function commandsOf(event: unknown): HookCommand[] {
  if (!Array.isArray(event)) return [];
  return event.flatMap((group) => (isObject(group) && Array.isArray(group.hooks) ? group.hooks : []))
    .filter((hook): hook is { command: string } => isObject(hook) && hook.type === 'command' && typeof hook.command === 'string')
    .map((hook) => ({ shell: hook.command }));
}

/** The hooks in the value of claude's --settings: JSON text, or the path of a JSON file. Throws with a message for the user. */
export function claudeHooks(setting: string): Hooks {
  let text = setting;
  if (!setting.trimStart().startsWith('{')) {
    try {
      text = readFileSync(setting, 'utf8');
    } catch {
      throw new Error(`cannot read the settings file '${setting}'`);
    }
  }
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    throw new Error('--settings is not valid JSON');
  }
  const hooks = isObject(settings) && isObject(settings.hooks) ? settings.hooks : {};
  return { permission: commandsOf(hooks.Notification), turnEnd: commandsOf(hooks.Stop), prompt: commandsOf(hooks.UserPromptSubmit), failure: commandsOf(hooks.StopFailure), start: commandsOf(hooks.SessionStart) };
}

/**
 * The notify program among codex's -c key=value overrides (the last one wins; other keys are
 * accepted and ignored). The value must be an array of double-quoted strings — what is both TOML
 * and JSON. Throws with a message for the user.
 */
export function codexHooks(overrides: readonly string[]): Hooks {
  let argv: string[] | null = null;
  for (const override of overrides) {
    const equals = override.indexOf('=');
    if (equals === -1) throw new Error(`-c needs key=value, got '${override}'`);
    if (override.slice(0, equals).trim() !== 'notify') continue;
    let value: unknown;
    try {
      value = JSON.parse(override.slice(equals + 1));
    } catch {
      value = null;
    }
    if (!Array.isArray(value) || value.length === 0 || !value.every((part) => typeof part === 'string')) {
      throw new Error('notify must be an array of strings, like notify=["program","argument"]');
    }
    argv = value as string[];
  }
  return argv ? { ...NO_HOOKS, turnEnd: [{ argv }] } : NO_HOOKS;
}

/** Start one hook command with its event. Resolves when it is over; the agent may exit before that, unless it is `awaited`. Never throws. */
const launch = (command: HookCommand, event: Record<string, unknown>, cwd: string, awaited: boolean) => new Promise<void>((over) => {
  const json = JSON.stringify(event);
  try {
    const options = { cwd, detached: true, stdio: ['pipe', 'ignore', 'ignore'] as ['pipe', 'ignore', 'ignore'] };
    const child = 'shell' in command
      ? spawn(command.shell, { ...options, shell: true })
      : spawn(command.argv[0] as string, [...command.argv.slice(1), json], options);
    child.on('error', () => over()); // no such program: the hook is simply not run
    child.stdin.on('error', () => {}); // it did not read its input
    child.stdin.end('shell' in command ? json : '');
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL'); // its whole process group
      } catch {
        // already gone
      }
    }, HOOK_TIMEOUT_MS);
    if (!awaited) timer.unref();
    child.on('exit', () => {
      clearTimeout(timer);
      over();
    });
    if (!awaited) child.unref();
  } catch {
    over(); // a hook must never take the agent down
  }
});

/** What claude calls the tools in its messages. */
const TOOL_NAMES: Record<ToolCall['tool'], string> = { read: 'Read', edit: 'Edit', bash: 'Bash', write: 'Write' };

export interface HookContext {
  flavor: Flavor;
  cwd: string;
  /** The id of the conversation as it is now (it changes with /clear and on resume). */
  sessionId(): string;
  /** Where that conversation is saved. */
  transcript(): string;
  /** What runs in the background: one command line each. */
  background(): string[];
}

/** Fires the hooks at the right moments, with the events the real tools send. */
export class HookRunner {
  private readonly hooks: Hooks;
  private readonly context: HookContext;
  private turns = 0;

  constructor(hooks: Hooks, context: HookContext) {
    this.hooks = hooks;
    this.context = context;
  }

  private async run(commands: HookCommand[], event: Record<string, unknown>, awaited = false): Promise<void> {
    await Promise.all(commands.map((command) => launch(command, event, this.context.cwd, awaited)));
  }

  private claudeEvent(name: string, more: Record<string, unknown>): Record<string, unknown> {
    return { hook_event_name: name, session_id: this.context.sessionId(), transcript_path: this.context.transcript(), cwd: this.context.cwd, ...more };
  }

  started(source: 'startup' | 'resume' | 'clear' | 'fork'): void {
    void this.run(this.hooks.start, this.claudeEvent('SessionStart', { source }));
  }

  /** The turn begins once these are over, as with claude: what they say comes before anything the turn does. */
  promptSubmitted(prompt: string): Promise<void> {
    return this.run(this.hooks.prompt, this.claudeEvent('UserPromptSubmit', { prompt }), true);
  }

  permissionAsked(call: ToolCall): void {
    const message = `Claude needs your permission to use ${TOOL_NAMES[call.tool]}`;
    void this.run(this.hooks.permission, this.claudeEvent('Notification', { message, notification_type: 'permission_prompt' }));
  }

  /** A turn ended because a usage limit is used up. */
  limitHit(message: string): void {
    void this.run(this.hooks.failure, this.claudeEvent('StopFailure', { error: 'rate_limit', last_assistant_message: message }));
  }

  /** A turn ended by itself; `lastMessage` is the last thing the agent said in it. */
  turnEnded(prompt: string, lastMessage: string): void {
    this.turns++;
    const event = this.context.flavor === 'codex'
      ? { type: 'agent-turn-complete', 'thread-id': this.context.sessionId(), 'turn-id': String(this.turns), cwd: this.context.cwd, 'input-messages': [prompt], 'last-assistant-message': lastMessage }
      : this.claudeEvent('Stop', {
          stop_hook_active: false,
          background_tasks: this.context.background().map((command, i) => ({ id: `task-${i + 1}`, type: 'shell', status: 'running', description: command, command })),
        });
    void this.run(this.hooks.turnEnd, event);
  }
}
