// Entry point: fake-agent --flavor claude|codex|opencode [arguments of the real tool]

import { writeSync } from 'node:fs';
import type { RunOptions } from './args.ts';
import { DEFAULT_MODELS, helpText, parseArgs, VERSION, versionText } from './args.ts';
import { Conversation } from './conversation.ts';
import type { Flavor } from './engine.ts';
import { createPace, FLAVORS, hasWord, parseSpeed, SimulatedCrash } from './engine.ts';
import { claudeSkin } from './flavors/claude.ts';
import { codexSkin } from './flavors/codex.ts';
import { OpenCodeApp } from './flavors/opencode.ts';
import { accountFolder, History } from './history.ts';
import type { Hooks } from './hooks.ts';
import { claudeHooks, codexHooks, NO_HOOKS } from './hooks.ts';
import { InlineApp } from './inline.ts';
import { createRng } from './ipsum.ts';
import { runOneShot } from './oneshot.ts';
import { signIn } from './login.ts';
import { restoreTerminal } from './term.ts';
import { printClaudeUsage, runCodexAppServer } from './usage.ts';

const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const SLOW_END_MS = 4000;
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

const LAUNCHER_USAGE = [
  'Usage: fake-agent --flavor claude|codex|opencode [arguments of the real tool]',
  '',
  'An offline stand-in for the three agent CLIs. Try:',
  '  fake-agent --flavor claude --help',
  '  fake-agent --flavor codex --help',
  '  fake-agent --flavor opencode --help',
].join('\n');

let programName = 'fake-agent';
/** The conversation of this run, once there is one. */
let current: Conversation | null = null;

/** Thrown for mistakes of the caller; the message is printed without a stack. */
class UserError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode: number) {
    super(message);
    this.exitCode = exitCode;
  }
}

function takeFlavor(argv: string[]): { flavor: Flavor | null; rest: string[] } {
  const at = argv.findIndex((arg) => arg === '--flavor' || arg.startsWith('--flavor='));
  if (at === -1) return { flavor: null, rest: argv };
  const arg = argv[at] as string;
  const inline = arg.includes('=');
  const value = inline ? arg.slice(arg.indexOf('=') + 1) : argv[at + 1];
  const flavor = FLAVORS.find((name) => name === value);
  if (!flavor) throw new UserError(`--flavor must be one of: ${FLAVORS.join(', ')}`, EXIT_USAGE);
  return { flavor, rest: [...argv.slice(0, at), ...argv.slice(at + (inline ? 1 : 2))] };
}

async function readStdin(): Promise<string> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text.trim();
}

/**
 * With a terminal on both ends the session is interactive. Otherwise, or when
 * asked to, answer one prompt, taken from the arguments or else from stdin.
 */
async function oneShotPrompt(options: RunOptions): Promise<string | null> {
  const interactive = process.stdin.isTTY && !options.oneShot;
  if (interactive) {
    if (!process.stdout.isTTY) throw new UserError('interactive mode needs a terminal on stdout', EXIT_USAGE);
    return null;
  }
  const prompt = options.prompt ?? (process.stdin.isTTY ? '' : await readStdin());
  if (prompt === '') throw new UserError('no prompt given (pass it as an argument or on stdin)', EXIT_USAGE);
  return prompt;
}

/** The hooks given on the command line, in the way of the flavour. */
function readHooks(options: RunOptions): Hooks {
  try {
    if (options.flavor === 'claude') return options.settings === null ? NO_HOOKS : claudeHooks(options.settings);
    return options.flavor === 'codex' ? codexHooks(options.configOverrides) : NO_HOOKS;
  } catch (error) {
    throw new UserError((error as Error).message, EXIT_USAGE);
  }
}

function openConversation(options: RunOptions): Conversation {
  const speed = parseSpeed(process.env.FAKE_AGENT_SPEED);
  if (speed === null) throw new UserError('FAKE_AGENT_SPEED must be a number (0 or more) or "instant"', EXIT_USAGE);
  const hooks = readHooks(options);
  if (options.project !== null) {
    try {
      process.chdir(options.project);
    } catch {
      throw new UserError(`cannot use '${options.project}' as the project folder`, EXIT_USAGE);
    }
  }
  const conversation = new Conversation({
    flavor: options.flavor,
    cwd: process.cwd(),
    model: options.model ?? DEFAULT_MODELS[options.flavor],
    canAsk: !options.oneShot && Boolean(process.stdin.isTTY),
    autoApprove: options.autoApprove,
    history: new History(),
    rng: createRng(process.env.FAKE_AGENT_SEED),
    pace: createPace(speed),
    hooks,
    addDirs: options.addDirs,
  });
  const { resume } = options;
  if (resume.kind === 'latest' || resume.kind === 'id') {
    const session = resume.kind === 'id'
      ? conversation.history.load(options.flavor, resume.id)
      : conversation.history.latest(options.flavor, conversation.cwd);
    if (!session) {
      const what = resume.kind === 'id' ? `No conversation found with session ID: ${resume.id}` : 'No conversation found to continue';
      throw new UserError(what, EXIT_FAILURE);
    }
    const moved = session.account !== undefined && session.account !== accountFolder();
    if (moved && session.turns.some((turn) => hasWord(turn.prompt, 'unmovable'))) throw new UserError('this conversation does not open in another account', EXIT_FAILURE);
    conversation.resume(session);
  }
  current = conversation;
  return conversation;
}

async function main(argv: string[]): Promise<number> {
  const { flavor, rest } = takeFlavor(argv);
  if (flavor === null) {
    if (rest.includes('--version')) console.log(`fake-agent ${VERSION}`);
    else if (rest.includes('--help') || rest.includes('-h')) console.log(LAUNCHER_USAGE);
    else throw new UserError('missing --flavor\n' + LAUNCHER_USAGE, EXIT_USAGE);
    return 0;
  }
  programName = flavor;
  const parsed = parseArgs(flavor, rest);
  switch (parsed.kind) {
    case 'error':
      throw new UserError(`${parsed.message}\nTry '${flavor} --help'.`, EXIT_USAGE);
    case 'help':
      console.log(helpText(flavor));
      return 0;
    case 'version':
      console.log(versionText(flavor));
      return 0;
    case 'usage':
      return printClaudeUsage(parsed.json);
    case 'login':
      return signIn();
    case 'app-server':
      return runCodexAppServer();
    case 'run':
      break;
  }
  const { options } = parsed;
  const prompt = await oneShotPrompt(options);
  const conversation = openConversation(options);
  if (prompt !== null) return runOneShot(conversation, prompt);
  switch (flavor) {
    case 'claude':
      return new InlineApp(claudeSkin, conversation, options).run();
    case 'codex':
      return new InlineApp(codexSkin, conversation, options).run();
    case 'opencode':
      return new OpenCodeApp(conversation, options).run();
  }
}

/** Every abnormal end comes through here: terminal back to normal first, then the message. */
function die(error: unknown): never {
  restoreTerminal();
  const known = error instanceof UserError || error instanceof SimulatedCrash;
  const detail = known ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error);
  try {
    // Synchronous, so the message is out before the process ends.
    writeSync(2, `${programName}: ${known ? 'error' : 'internal error'}: ${detail}\n`);
  } catch {
    // Nobody is listening.
  }
  process.exit(error instanceof UserError ? error.exitCode : EXIT_FAILURE);
}

process.on('uncaughtException', die);
process.on('unhandledRejection', die);
for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES)) {
  process.on(signal, () => {
    current?.saveUnfinished();
    const end = () => {
      restoreTerminal();
      process.exit(code);
    };
    if (!current?.slowToEnd) end();
    setTimeout(end, SLOW_END_MS);
  });
}

main(process.argv.slice(2)).then((code) => {
  // Output to a terminal is written at once, so exiting right away is safe; a
  // pipe may still hold unwritten output, so there the process ends by itself.
  if (process.stdout.isTTY) process.exit(code);
  process.exitCode = code;
}, die);
