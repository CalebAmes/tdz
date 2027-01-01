// Command lines of the three real tools, reduced to what the fake agent acts on.

import type { Flavor } from './engine.ts';
import { TEST_HOOKS } from './engine.ts';
import { definitionLines } from './render.ts';

export type Resume =
  | { kind: 'new' }
  /** The most recent session of this folder (--continue, resume --last). */
  | { kind: 'latest' }
  /** Let the user choose from a list (--resume without an id). */
  | { kind: 'pick' }
  | { kind: 'id'; id: string };

export interface RunOptions {
  flavor: Flavor;
  /** Answer one prompt on plain output and exit (claude -p, codex exec, opencode run). */
  oneShot: boolean;
  /** The one-shot prompt, or the first prompt of an interactive session. */
  prompt: string | null;
  resume: Resume;
  model: string | null;
  /** Never ask for permission. */
  autoApprove: boolean;
  /** opencode only: the project folder to work in. */
  project: string | null;
  /** claude only: the value of --settings, a file path or JSON text (its hooks are honoured, see hooks.ts). */
  settings: string | null;
  /** codex only: the -c / --config overrides as written, "key=value" (notify is honoured, see hooks.ts). */
  configOverrides: string[];
  /** claude only: the folders given with --add-dir (shown in the welcome box; nothing is read there). */
  addDirs: string[];
}

export type Parsed =
  | { kind: 'run'; options: RunOptions }
  | { kind: 'help' }
  | { kind: 'version' }
  /** claude -p /usage: how much of the limits is used (see usage.ts). */
  | { kind: 'usage'; json: boolean }
  /** claude auth login (see login.ts). */
  | { kind: 'login' }
  /** codex app-server: questions and answers as lines of JSON (see usage.ts). */
  | { kind: 'app-server' }
  | { kind: 'error'; message: string };

export const VERSION = '0.1.0';

export const DEFAULT_MODELS: Record<Flavor, string> = {
  claude: 'fake-sonnet-4-5',
  codex: 'gpt-5-fake-codex',
  opencode: 'fake/big-pickle',
};

export const MODEL_CHOICES: Record<Flavor, readonly string[]> = {
  claude: ['fake-sonnet-4-5', 'fake-opus-4-1', 'fake-haiku-4-5'],
  codex: ['gpt-5-fake-codex', 'gpt-5-fake', 'gpt-5-fake-mini'],
  opencode: ['fake/big-pickle', 'fake/neon-large', 'fake/ramen-mini'],
};

/** "bool" flags stand alone, "value" flags need a value, "optional" flags take one when it follows, "list" flags need a value and may be repeated. */
type FlagKind = 'bool' | 'value' | 'optional' | 'list';

interface FlagSpec {
  /** Every spelling, mapped to the canonical flag name. */
  names: Record<string, string>;
  kinds: Record<string, FlagKind>;
}

interface Scanned {
  flags: Map<string, string | true>;
  /** Every value of the "list" flags, in order. */
  lists: Map<string, string[]>;
  positionals: string[];
}

function scan(argv: string[], spec: FlagSpec): Scanned | { error: string } {
  const flags = new Map<string, string | true>();
  const lists = new Map<string, string[]>();
  const positionals: string[] = [];
  const set = (name: string, kind: FlagKind, value: string) => {
    if (kind === 'list') lists.set(name, [...(lists.get(name) ?? []), value]);
    else flags.set(name, value);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    const equals = arg.startsWith('--') ? arg.indexOf('=') : -1;
    const spelled = equals === -1 ? arg : arg.slice(0, equals);
    const name = spec.names[spelled];
    const kind = name === undefined ? undefined : spec.kinds[name];
    if (name === undefined || kind === undefined) return { error: `unknown option '${spelled}'` };
    if (equals !== -1) {
      if (kind === 'bool') return { error: `option '${spelled}' takes no value` };
      set(name, kind, arg.slice(equals + 1));
      continue;
    }
    const next = argv[i + 1];
    const nextIsValue = next !== undefined && !next.startsWith('-');
    if (kind === 'bool' || (kind === 'optional' && !nextIsValue)) {
      flags.set(name, true);
    } else if (next === undefined || (kind !== 'optional' && next.startsWith('--'))) {
      return { error: `option '${spelled}' needs a value` };
    } else {
      set(name, kind, next);
      i++;
    }
  }
  return { flags, lists, positionals };
}

function text(value: string | true | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

const COMMON_KINDS: Record<string, FlagKind> = { help: 'bool', version: 'bool', model: 'value' };

const SPECS: Record<Flavor, FlagSpec> = {
  claude: {
    names: {
      '-h': 'help', '--help': 'help', '-v': 'version', '--version': 'version', '--model': 'model',
      '-p': 'print', '--print': 'print', '-c': 'continue', '--continue': 'continue',
      '-r': 'resume', '--resume': 'resume', '--dangerously-skip-permissions': 'auto', '--settings': 'settings', '--add-dir': 'addDir',
      '-n': 'name', '--name': 'name', '--permission-mode': 'mode', '--append-system-prompt': 'append',
      '--output-format': 'format', '--verbose': 'verbose', '--no-session-persistence': 'unsaved', '--safe-mode': 'safe',
    },
    kinds: { ...COMMON_KINDS, print: 'bool', continue: 'bool', resume: 'optional', auto: 'bool', settings: 'value', addDir: 'list', format: 'value', verbose: 'bool', unsaved: 'bool', safe: 'bool', name: 'value', mode: 'value', append: 'value' },
  },
  codex: {
    names: {
      '-h': 'help', '--help': 'help', '-V': 'version', '--version': 'version', '-m': 'model', '--model': 'model',
      '--last': 'last', '--full-auto': 'auto', '-c': 'config', '--config': 'config',
    },
    kinds: { ...COMMON_KINDS, last: 'bool', auto: 'bool', config: 'list' },
  },
  opencode: {
    names: {
      '-h': 'help', '--help': 'help', '-v': 'version', '--version': 'version', '-m': 'model', '--model': 'model',
      '-c': 'continue', '--continue': 'continue', '-s': 'session', '--session': 'session', '--prompt': 'prompt',
    },
    kinds: { ...COMMON_KINDS, continue: 'bool', session: 'value', prompt: 'value' },
  },
};

export function parseArgs(flavor: Flavor, argv: string[]): Parsed {
  const scanned = scan(argv, SPECS[flavor]);
  if ('error' in scanned) return { kind: 'error', message: scanned.error };
  const { flags, lists, positionals } = scanned;
  if (flags.has('help')) return { kind: 'help' };
  if (flags.has('version')) return { kind: 'version' };

  const options: RunOptions = {
    flavor,
    oneShot: false,
    prompt: null,
    resume: { kind: 'new' },
    model: text(flags.get('model')),
    autoApprove: flags.has('auto'),
    project: null,
    settings: text(flags.get('settings')),
    configOverrides: lists.get('config') ?? [],
    addDirs: lists.get('addDir') ?? [],
  };
  const joined = (words: string[]) => (words.length > 0 ? words.join(' ') : null);

  if (flavor === 'claude') {
    if (positionals.length === 2 && positionals[0] === 'auth' && positionals[1] === 'login') return { kind: 'login' };
    options.oneShot = flags.has('print');
    options.prompt = joined(positionals);
    if (options.oneShot && options.prompt === '/usage') return { kind: 'usage', json: flags.get('format') === 'stream-json' };
    const id = flags.get('resume');
    if (typeof id === 'string') options.resume = { kind: 'id', id };
    else if (id === true) options.resume = { kind: 'pick' };
    else if (flags.has('continue')) options.resume = { kind: 'latest' };
    if (options.oneShot && options.resume.kind === 'pick') {
      return { kind: 'error', message: '--resume needs a session id when used with --print' };
    }
  } else if (flavor === 'codex') {
    const [command, ...rest] = positionals;
    if (command === 'app-server') return { kind: 'app-server' };
    if (command === 'exec' || command === 'e') {
      options.oneShot = true;
      options.prompt = joined(rest);
    } else if (command === 'resume') {
      if (rest.length > 1) return { kind: 'error', message: 'resume takes at most one session id' };
      const id = rest[0];
      options.resume = id !== undefined ? { kind: 'id', id } : flags.has('last') ? { kind: 'latest' } : { kind: 'pick' };
    } else {
      options.prompt = joined(positionals);
    }
    if (flags.has('last') && command !== 'resume') return { kind: 'error', message: "'--last' only goes with 'resume'" };
  } else {
    const [command, ...rest] = positionals;
    if (command === 'run') {
      options.oneShot = true;
      options.prompt = joined(rest);
    } else {
      if (rest.length > 0) return { kind: 'error', message: `unexpected argument '${rest[0]}'` };
      options.project = command ?? null;
      options.prompt = text(flags.get('prompt'));
    }
    const id = text(flags.get('session'));
    if (id !== null) options.resume = { kind: 'id', id };
    else if (flags.has('continue')) options.resume = { kind: 'latest' };
  }
  return { kind: 'run', options };
}

export function versionText(flavor: Flavor): string {
  switch (flavor) {
    case 'claude':
      return `${VERSION} (Claude Code, fake)`;
    case 'codex':
      return `codex-cli ${VERSION}-fake`;
    case 'opencode':
      return `${VERSION}-fake`;
  }
}

const USAGE: Record<Flavor, string[]> = {
  claude: [
    'Usage: claude [options] [prompt]',
    '       claude auth login                  pretend to sign in; the sign-in is kept in CLAUDE_CONFIG_DIR',
    '',
    'Fake Claude Code: starts an interactive session, or answers once with -p.',
    '',
    'Options:',
    '  -p, --print                      answer the prompt (argument or stdin) and exit; "/usage" prints made-up limits',
    '  --output-format <format>         with -p "/usage": "stream-json" prints lines of JSON (other answers stay plain text)',
    '  -c, --continue                   continue the most recent conversation in this folder',
    '  -r, --resume [sessionId]         resume a conversation; without an id, pick from a list',
    '  --model <model>                  model name to show',
    '  --dangerously-skip-permissions   never ask for permission',
    '  --settings <file-or-json>        extra settings; its Notification, Stop, UserPromptSubmit and SessionStart hooks are run',
    '  --add-dir <dir>                  another folder to work in (may be repeated); shown in the welcome box',
    '  -v, --version                    print the version',
    '  -h, --help                       print this help',
  ],
  codex: [
    'Usage: codex [options] [prompt]',
    '       codex exec [options] [prompt]      answer the prompt (argument or stdin) and exit',
    '       codex resume [--last] [sessionId]  resume a session; without an id, pick from a list',
    '       codex app-server                   answer initialize and account/rateLimits/read on stdin with made-up limits',
    '',
    'Fake Codex CLI.',
    '',
    'Options:',
    '  -m, --model <model>   model name to show',
    '  --full-auto           never ask for approval',
    '  -c, --config <k=v>    override a config value; notify=["program",…] is run when a turn ends',
    '  -V, --version         print the version',
    '  -h, --help            print this help',
  ],
  opencode: [
    'Usage: opencode [options] [project]',
    '       opencode run [options] [message..]  answer the message (arguments or stdin) and exit',
    '',
    'Fake opencode: a full-screen terminal UI.',
    '',
    'Options:',
    '  -c, --continue       continue the last session of this folder',
    '  -s, --session <id>   continue the session with this id',
    '  --prompt <text>      first prompt to send',
    '  -m, --model <model>  model name to show',
    '  -v, --version        print the version',
    '  -h, --help           print this help',
  ],
};

/** The test hooks as help lines, shared by --help and the /help of every flavour. */
export function testHookLines(width = 80): string[] {
  return ['Fake agent test hooks (prompt words):', ...definitionLines(TEST_HOOKS, width)];
}

export function helpText(flavor: Flavor): string {
  return [
    ...USAGE[flavor],
    '',
    ...testHookLines(),
    '',
    'Environment: FAKE_AGENT_SPEED (2 = twice as fast, 0 or "instant" = no delays),',
    '  FAKE_AGENT_SEED (same seed, same answers), FAKE_AGENT_HOME (where sessions are saved),',
    '  FAKE_AGENT_PROJECTS=1 (claude: save them in the config folder instead, as the real one does),',
    '  FAKE_AGENT_USAGE (which made-up limits; see the README), NO_COLOR (no colors).',
  ].join('\n');
}
