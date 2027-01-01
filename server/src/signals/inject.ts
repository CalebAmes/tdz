// Launch-time hooks: how a CLI is told, on its own command line, to call bin/tdz-signal when it
// needs the person or has finished its turn. Step 4 of docs/launch-pipeline.md.
//
// TDZ never edits the CLIs' configuration files. What is added here lives only in this session's
// command line and data folder, and the person's own choices win: a command that already carries
// the flag is left alone, and each CLI can be switched off in Settings.hooks.
//
// Each CLI has its own small function below, with where the knowledge of its flags comes from. If a
// CLI changes, that function is the one place to correct. Checked with the real Claude Code 2.1.355;
// codex and opencode with the stand-ins only.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { CliName } from "../../../shared/api.ts";
import { codexConfigFile, readConfigText } from "../context/config-files.ts";
import { shellQuote } from "../sessions/command.ts";

export type HookLaunchInput = {
  /** Which CLI the command starts, from its first word as the person wrote it; null for anything else. */
  cli: CliName | null;
  /** The command after stand-in substitution ("" = a plain login shell). */
  command: string;
  sessionId: string;
  /** The session's data folder; exists. */
  sessionDir: string;
  /** The session's secret for POST /api/signal. */
  token: string;
  /** Where this server answers from the machine itself, e.g. "http://127.0.0.1:3333". */
  serverUrl: string;
  /** Settings.hooks[cli]. False: nothing is added to the command (the environment is still returned). */
  enabled: boolean;
};
export type HookLaunch = (input: HookLaunchInput) => { command: string; env: Record<string, string> };

export type HookLaunchOptions = {
  /** The program a session runs to signal: the path writeSignalTool returned. */
  signalTool: string;
  /** The home directory (codex's own configuration is looked at, see codexArgs). */
  home?: string;
  env?: NodeJS.ProcessEnv;
};

/**
 * Writes the program sessions signal with — <dataDir>/bin/tdz-signal, a two-line sh script that
 * runs <repo>/bin/tdz-signal with the Node that runs this server — and returns its path.
 *
 * One path, so that  "$TDZ_SIGNAL" needs-input "…"  works in every shell (zsh does not split an
 * unquoted variable into words) and as a program in codex's notify array. Written again at every
 * server start, so sessions that outlive an update of Node (a Homebrew upgrade moves it) find the
 * new one: their hooks hold this path, not Node's.
 */
export function writeSignalTool(dataDir: string, repoRoot: string, node: string = process.execPath): string {
  const dir = join(dataDir, "bin");
  const path = join(dir, "tdz-signal");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const script = ["#!/bin/sh", "# Written by TDZ at every start. Tells TDZ that the agent in this session needs you: see bin/tdz-signal in the TDZ folder.", `exec ${shellQuote(node)} ${shellQuote(join(repoRoot, "bin", "tdz-signal"))} "$@"`, ""].join("\n");
  // Replaced in one step: a hook running at this very moment reads the old file or the new one, never half of one.
  const fresh = `${path}.${process.pid}.new`;
  writeFileSync(fresh, script, { mode: 0o700 });
  chmodSync(fresh, 0o700); // whatever the umask made of it
  renameSync(fresh, path);
  return path;
}

/** The hook settings file written into the session's data folder for claude. */
export const CLAUDE_SETTINGS_FILE = "claude-settings.json";

/** Was this session's claude started with the hook that says it stopped on a limit? Not when it is older than that hook, or has none of TDZ's. */
export function saysLimits(sessionDir: string): boolean {
  try {
    return readFileSync(join(sessionDir, CLAUDE_SETTINGS_FILE), "utf8").includes('"StopFailure"');
  } catch {
    return false;
  }
}

/**
 * The command's first word and what follows it. The word is a plain one, or what shellQuote makes
 * of a path (stand-in substitution does that): single-quoted pieces, with \' for a quote in between.
 * Anything the shell would have to work out (variables, double quotes, assignments) gives null.
 */
function splitFirstWord(command: string): { word: string; rest: string } | null {
  const word = /^(?:'[^']*'|\\'|[^\s'"\\$`;&|<>(){}*?!#~=])+(?=\s|$)/.exec(command)?.[0];
  return word ? { word, rest: command.slice(word.length) } : null;
}

/**
 * claude: "--settings <file-or-json>" loads additional settings for this run only, on top of the
 * person's own (Claude Code CLI reference, "--settings"); hooks from every settings source are all
 * run (hooks reference: "Notification" fires when Claude needs permission or has waited a minute
 * for input, "Stop" when it has finished responding, "UserPromptSubmit" when the person sends a
 * prompt, "SessionStart" when a conversation begins, is resumed or cleared, "StopFailure" instead of
 * "Stop" when an API error ended the turn, with the kind of error as its matcher; a "command" hook gets
 * the event as JSON on stdin). The third one is there so that a prompt typed somewhere TDZ does not see (a
 * plain "tmux attach") clears the attention too; the fourth so that TDZ knows the conversation's id;
 * "rate_limit" is a usage limit that is used up, or the service being busy (see "The clock" in shared/api.ts).
 * A file rather than inline JSON keeps the command line readable in the session's header.
 * Returns the arguments to insert, or null when the person's command already has --settings (theirs wins).
 */
function claudeArgs(rest: string, sessionDir: string, signal: string): string | null {
  if (/(^|\s)--settings(\s|=|$)/.test(rest)) return null;
  const hook = (kind: string, matcher?: string) => [{ ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: "command", command: `${signal} ${kind}` }] }];
  const file = join(sessionDir, CLAUDE_SETTINGS_FILE);
  writeFileSync(file, JSON.stringify({ hooks: { Notification: hook("needs-input"), Stop: hook("turn-done"), UserPromptSubmit: hook("clear"), SessionStart: hook("session"), StopFailure: hook("limit", "rate_limit") } }, null, 2) + "\n", { mode: 0o600 });
  return `--settings ${shellQuote(file)}`;
}

/**
 * codex: "notify" is a program (argv array) that codex runs at the end of each turn with one more
 * argument, a JSON object { "type": "agent-turn-complete", "last-assistant-message": … } (codex
 * docs, config.md "notify"); "-c key=value" overrides a config key for this run, the value parsed
 * as TOML (codex --help, "-c, --config"). codex has ONE notify program, so an override would
 * silence the person's own: when their command or their config.toml already sets notify, nothing
 * is added (theirs wins; the screen still tells TDZ when codex asks something).
 */
function codexArgs(rest: string, signalTool: string, personHasNotify: () => boolean): string | null {
  if (/notify\s*=/.test(rest) || personHasNotify()) return null;
  // A TOML array of basic strings; JSON's string escapes are valid TOML.
  return `-c ${shellQuote(`notify=[${JSON.stringify(signalTool)},"turn-done"]`)}`;
}

/** True when the person's codex configuration names a notify program of its own. Unreadable or broken: false. */
function codexConfigHasNotify(file: string, home: string): boolean {
  const read = readConfigText(file, [home]);
  if (read.kind !== "text") return false;
  try {
    return parseToml(read.text).notify !== undefined;
  } catch {
    return false;
  }
}

export function createHookLaunch(options: HookLaunchOptions): HookLaunch {
  const home = options.home ?? homedir();
  const { signalTool } = options;
  const codexConfig = codexConfigFile(home, options.env);

  return ({ cli, command, sessionId, sessionDir, token, serverUrl, enabled }) => {
    // Hooks or not, every session can signal by hand:  "$TDZ_SIGNAL" needs-input "waiting for review"
    const env = { TDZ_URL: serverUrl, TDZ_SESSION_ID: sessionId, TDZ_SIGNAL_TOKEN: token, TDZ_SIGNAL: signalTool };
    const split = enabled && cli ? splitFirstWord(command) : null;
    if (!split) return { command, env };
    const args =
      cli === "claude" ? claudeArgs(split.rest, sessionDir, shellQuote(signalTool))
      : cli === "codex" ? codexArgs(split.rest, signalTool, () => codexConfigHasNotify(codexConfig, home))
      : null; // opencode has no launch-time hook; TDZ reads its screen instead
    return { command: args === null ? command : `${split.word} ${args}${split.rest}`, env };
  };
}
