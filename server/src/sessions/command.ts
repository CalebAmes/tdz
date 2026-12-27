// From "what the person asked to run" to what the session host is told to start.
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import type { AgentKind, CliName } from "../../../shared/api.ts";

/** The commands the fake agents can stand in for. */
const FAKEABLE = ["claude", "codex", "opencode"] as const;

/** Quotes `text` so a POSIX shell (sh, bash, zsh) reads it back as exactly one word. */
export function shellQuote(text: string): string {
  if (/^[A-Za-z0-9_\/.:@%+=,-]+$/.test(text)) return text;
  return "'" + text.replaceAll("'", "'\\''") + "'";
}

/** The command's first word when it is a plain word ("claude" in "claude -r"), else null. */
function firstWord(command: string): string | null {
  return /^[^\s'"\\$`;&|<>(){}*?!#~=]+(?=\s|$)/.exec(command)?.[0] ?? null;
}

/**
 * The word a command starts with and everything after it — for putting arguments right behind the
 * program. The word is a plain one, or a single-quoted absolute path (what fake-agent substitution
 * writes for a path with spaces). Null when the command starts with anything else.
 */
export function splitFirstWord(command: string): { word: string; rest: string } | null {
  const word = firstWord(command) ?? /^'\/[^']+'(?=\s|$)/.exec(command)?.[0] ?? null;
  return word === null ? null : { word, rest: command.slice(word.length) };
}

/** Which of the agent CLIs a command runs, judged by its first word as the person wrote it ("claude -r", "/opt/bin/codex"); null for anything else. */
export function cliOf(command: string): CliName | null {
  const word = firstWord(command);
  const name = word ? basename(word) : "";
  return (FAKEABLE as readonly string[]).includes(name) ? (name as CliName) : null;
}

export type ResolvedCommand = { command: string; fake: boolean };

/**
 * With fake agents on, a command whose first word is exactly claude / codex / opencode runs TDZ's
 * stand-in instead. Only that word changes; the arguments stay as typed. Anything else — a path
 * to the real binary, "env X=1 claude", "cd x && claude" — is left alone on purpose: substitution
 * must never surprise.
 */
export function resolveCommand(original: string, opts: { fakeAgents: boolean; fakeAgentBin: string }): ResolvedCommand {
  const word = firstWord(original);
  if (!opts.fakeAgents || !word || !(FAKEABLE as readonly string[]).includes(word)) return { command: original, fake: false };
  return { command: shellQuote(join(opts.fakeAgentBin, word)) + original.slice(word.length), fake: true };
}

/** The mascot for a command nobody labelled. */
export function guessAgentKind(command: string): AgentKind {
  if (command === "") return "shell";
  const word = firstWord(command);
  const name = word ? basename(word) : "";
  return (FAKEABLE as readonly string[]).includes(name) ? (name as AgentKind) : "custom";
}

/** A short label for a command without a profile: its first word, or "shell". */
export function commandLabel(command: string): string {
  if (command === "") return "shell";
  const word = firstWord(command);
  return word ? basename(word) : "custom";
}

// Words that are not programs: exec'ing them makes no sense, or changes what they mean.
const NOT_PROGRAMS = new Set([
  "cd", "exec", "eval", "source", ".", "export", "alias", "unalias", "set", "unset", "command", "builtin", "type", "time", "trap", "wait",
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function", "in",
  "noglob", "nocorrect", "local", "declare", "typeset", "readonly", "return", "exit", "true", "false", "echo", "printf", "test", "read", "ulimit", "umask",
]);

/**
 * Splits a command line that is one program with arguments — nothing the shell has to stay
 * around for — into the program word (as written) and the rest. Null for everything else, and
 * whenever in doubt: sequences, pipes, background jobs, redirections, groups, command
 * substitution, comments, variable assignments in front, shell builtins and keywords.
 * Quoted and escaped characters are arguments and do not count.
 */
export function splitSimpleCommand(command: string): { program: string; rest: string } | null {
  let quote: "'" | '"' | null = null;
  let programEnd = -1;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (c === "\\") {
      if (i + 1 >= command.length) return null; // a trailing backslash would swallow the line break after it
      i++;
      continue;
    }
    if (c === "`" || (c === "$" && command[i + 1] === "(")) return null; // command substitution, also inside double quotes
    if (quote === '"') {
      if (c === '"') quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (";&|<>(){}#\n\r".includes(c)) return null;
    else if ((c === " " || c === "\t") && programEnd < 0) programEnd = i;
  }
  if (quote) return null;
  const program = programEnd < 0 ? command : command.slice(0, programEnd);
  // A plain word, or a single-quoted absolute path (what fake-agent substitution produces for a path with spaces).
  const plain = /^[A-Za-z0-9_.\/+@%:,][A-Za-z0-9_.\/+@%:,-]*$/.test(program);
  const quotedPath = /^'\/[^']+'$/.test(program);
  if ((!plain && !quotedPath) || NOT_PROGRAMS.has(program)) return null;
  return { program, rest: programEnd < 0 ? "" : command.slice(programEnd) };
}

const SH_FAMILY = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/**
 * The text handed to the shell's -c.
 *
 * A simple command is exec'ed, so the shell is replaced by the program: the agent itself is then
 * the terminal's foreground process and the process the host watches — signals from stop/kill
 * reach it directly, its exit code is the session's, and no interactive shell sits in between
 * doing job control. Anything that is not simple runs exactly as typed.
 *
 * "exec claude" must not break setups where plain "claude" works but is not a program on PATH:
 * an alias, or a shell function (nvm-style lazy loaders). So the shell is asked first what the
 * word means (command -v, which sh, bash and zsh all have), and exec happens only when the
 * answer is an absolute path of an executable file — and it is that path which is exec'ed, not
 * the word. That matters for zsh, where command -v prints an alias's value rather than
 * "alias …": a value like "/opt/x/claude --flag" is not an executable file (falls back to
 * running the command as typed, alias intact), and a value that is just a path is exec'ed as
 * the alias meant. Builtins, keywords and functions answer with their bare name, unknown words
 * with nothing; all of those fall back too. Lines are separated by newlines, not ";", so the
 * command text cannot run into the words around it.
 */
export function shellScript(command: string, shell: string): string {
  // The wrapper is written in sh syntax; a shell of another family (fish, nu, …) gets the command as typed.
  const simple = SH_FAMILY.has(basename(shell)) ? splitSimpleCommand(command) : null;
  if (!simple) return command;
  return [
    `_tdz=$(command -v ${simple.program} 2>/dev/null)`,
    'if [ "${_tdz#/}" != "$_tdz" ] && [ -x "$_tdz" ] && [ ! -d "$_tdz" ]; then',
    `exec "$_tdz"${simple.rest}`,
    "else",
    command,
    "fi",
  ].join("\n");
}

/**
 * Program and arguments for the host. The command runs through the person's login shell, started
 * as an interactive one, so that PATH and whatever their profile files set up (nvm, homebrew, …)
 * apply exactly as in their own terminal. No command means that shell itself.
 */
export function shellInvocation(command: string, env: NodeJS.ProcessEnv = process.env, accountShell: string | null = userInfo().shell): { file: string; args: string[] } {
  // A server started by launchd has no SHELL; the account's shell is the next best answer.
  const file = env.SHELL || accountShell || "/bin/sh";
  return { file, args: command === "" ? ["-l"] : ["-l", "-i", "-c", shellScript(command, file)] };
}

// Variables that describe the server's own surroundings and would mislead a program in the session.
const DROPPED = new Set([
  "NODE_OPTIONS", "NODE_CHANNEL_FD", "NODE_UNIQUE_ID", "WATCH_REPORT_DEPENDENCIES", // set by dev watchers ("node --watch") and process managers; would leak into every nested node
  "INIT_CWD", "PWD", "OLDPWD", // the session has its own working directory
  "COLUMNS", "LINES", // the size of the terminal the server was started in
  // That terminal's identity: some CLIs pick terminal-specific escape codes from these, and the session's terminal is xterm.js.
  "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "TERM_SESSION_ID", "LC_TERMINAL", "LC_TERMINAL_VERSION", "ITERM_SESSION_ID", "ITERM_PROFILE", "VTE_VERSION", "WT_SESSION",
  "TMUX", "TMUX_PANE", "STY", // the session is not inside the server's tmux / screen
]);
const DROPPED_PREFIXES = [
  "npm_", // "npm start" leftovers
  "TDZ_", // this server's own settings (a TDZ started inside a session must not inherit our port)
  "KITTY_", "WEZTERM_", "ALACRITTY_", "KONSOLE_", "GNOME_TERMINAL_", // more terminal identity
];

/**
 * The environment of a program whose terminal is a TDZ session's (xterm.js in the browser): the
 * server's own, minus what describes the server's surroundings. Nothing in it belongs to one
 * session — it is also what TDZ's helper programs (the tmux client, tmux commands) run with.
 */
export function terminalEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || DROPPED.has(key) || DROPPED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    env[key] = value;
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  // A server started by launchd has no locale at all, and then every non-ASCII character breaks.
  if (!env.LANG && !env.LC_ALL) env.LANG = "en_US.UTF-8";
  return env;
}

/** The complete environment for a session's command. `fake`: the command is one of TDZ's stand-in agents. */
export function sessionEnv(sessionId: string, base: NodeJS.ProcessEnv = process.env, fake = false): Record<string, string> {
  const env = terminalEnv(base);
  env.TDZ_SESSION_ID = sessionId;
  // The stand-ins are TypeScript run by Node. A login shell may put another, older "node" first in
  // PATH; this tells them to use the one that is running the server.
  if (fake) env.FAKE_AGENT_NODE = process.execPath;
  return env;
}
