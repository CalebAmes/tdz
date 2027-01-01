// A TDZ session whose terminal is a tmux client: what the session host runs, and what runs inside
// tmux. See "tmux" in shared/api.ts and step 6 of docs/launch-pipeline.md.
//
// The command does not run in the host's terminal but in a pane of the tmux server, and a pane gets
// the environment of that server — whatever terminal first started it, possibly days ago — not
// the environment of the client that asked. So the session's own environment has to be handed over
// explicitly. It is written into a small script in the session's (private) directory rather than
// put on tmux's command line ("-e NAME=value", or "env NAME=value …"): command lines can be read by
// every user of the machine with ps, and the tmux server keeps the command line of the client that
// started it for as long as it lives. The same script records how the command ended — its exit
// status and its last screen — which a tmux client never learns.
//
// Nothing the person (or a repository, or an agent) can name is ever an argument to tmux: tmux
// reads its arguments as formats and commands ("#(…)" runs a program, a trailing ";" ends a
// command), so a folder goes into the script — as shell-quoted text — and never after "-c".
// The one path tmux does get is the script's own, inside TDZ's data folder: the installation's,
// not a session's — and checked all the same (tmuxTextProblem).
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { wrongState } from "../errors.ts";
import { shellQuote } from "../sessions/command.ts";
import { readSmallFile, writeSmallFile } from "../small-file.ts";

/** tmux sessions started by TDZ are named tdz-<id of the TDZ session> (ids have no "." or ":", which older versions of tmux replace in a name). */
export const TMUX_NAME_PREFIX = "tdz-";
export const tmuxNameFor = (sessionId: string) => TMUX_NAME_PREFIX + sessionId;

const RUN_FILE = "tmux-run.sh";
const EXIT_FILE = "tmux-exit";
const SCREEN_FILE = "tmux-screen";
const KNOWN_FILE = "tmux-id";
/** The folder the run script makes for what it is about to write, and removes again. */
const END_DIR = "tmux-end";
/** How long the run script gives tmux to hand over the pane's last screen before it goes on without it. */
const CAPTURE_TIMEOUT_S = 4;
/** How many lines above the visible ones are kept of a pane's last screen. */
const SCREEN_HISTORY_LINES = 1000;
const SCREEN_MAX_BYTES = 4 * 1024 * 1024;
/** The exit status the run script reports when it could not even enter the session's folder. */
const CANNOT_ENTER_STATUS = 97;

/** How an ended session reads while what ran in it lives on in tmux. The web app recognises the first four words. */
export const DETACHED_PREFIX = "detached — still running in tmux";
export const detachedLine = (name: string, why?: string) => `${DETACHED_PREFIX} as ${name}${why ? ` (${why})` : ""}`;

/** The tmux program and the flags every client TDZ starts gets (see clientFlags). */
export type TmuxClient = { file: string; flags: string[] };

/**
 * What a tmux client in a TDZ terminal is told about that terminal, which is xterm.js in a browser:
 * "-u" — it takes UTF-8, whatever the server's locale says; "-T RGB" — it shows 24-bit colours,
 * which tmux otherwise only believes of terminals it knows by name (without it colours are
 * rounded to the 256-colour palette). "-T" exists since tmux 3.2, hence `features`.
 */
export const clientFlags = (features: boolean) => (features ? ["-u", "-T", "RGB"] : ["-u"]);

/** Variables that are tmux's to set inside a pane; the outer terminal's values would be wrong there. */
const NOT_PASSED = new Set(["TERM", "TMUX", "TMUX_PANE"]);

/** tmux capture-pane for a pane's screen with its colours, wrapped lines joined, and some of what scrolled off. */
export const captureArgs = (paneId: string) => ["capture-pane", "-p", "-e", "-J", "-S", `-${SCREEN_HISTORY_LINES}`, "-t", paneId];

/** The same as plain text, with `lines` of what scrolled off: for reading and copying. */
export const textArgs = (paneId: string, lines: number) => ["capture-pane", "-p", "-J", "-S", String(-lines), "-t", paneId];

/**
 * Writes the script that runs `file args…` inside tmux — in `cwd`, with the session's environment
 * — and leaves its exit status and last screen in the session directory. Returns the script's path.
 */
export function writeRunScript(sessionDir: string, tmux: TmuxClient, cwd: string, command: { file: string; args: string[] }, env: Record<string, string>): string {
  const path = join(sessionDir, RUN_FILE);
  const exports = Object.entries(env)
    .filter(([name]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !NOT_PASSED.has(name))
    .map(([name, value]) => `export ${name}=${shellQuote(value)}`);
  const script = [
    "#!/bin/sh",
    "# Written by TDZ: what this session runs inside tmux. Private — it holds the session's environment.",
    ...exports,
    // A handler, not "ignore" (which the command would inherit): the command still gets every
    // signal, while this script stays to write down how the command ended — after Ctrl-C, and
    // after the hang-up that ends the tmux session.
    "trap : HUP INT QUIT TERM",
    // The pane starts where the tmux client was started — the folder the person chose, when all is
    // well. It is entered here all the same, as quoted text (tmux is never given it): a second belt,
    // and the place where "could not enter it" is said in words.
    `if cd -- ${shellQuote(cwd)}; then`,
    "  " + [command.file, ...command.args].map(shellQuote).join(" "),
    "  status=$?",
    "else",
    `  printf '%s\\n' ${shellQuote(`TDZ could not enter the folder ${cwd}`)}`,
    `  status=${CANNOT_ENTER_STATUS}`,
    "fi",
    // How it ended, for TDZ: what the command left on the screen (before the pane closes and takes
    // it along — the tmux client in TDZ's terminal only ever shows "[exited]") and its exit status.
    // Nothing here may keep this script from ending, because while it runs the session counts as
    // running. So: no signal interrupts it; both files are written inside a folder made afresh and
    // then moved into place — whatever the command left under their names (a pipe nobody reads
    // would hold an open() forever) is replaced, never opened; and tmux gets a few seconds to
    // answer, not for ever. The screen is moved into place only when tmux gave something: after a
    // STOP the pane is already gone, and the screen TDZ saved itself just before must stay.
    // (A private umask: the files are TDZ's, whatever umask the command has.)
    "(",
    "  trap '' HUP INT QUIT TERM",
    "  umask 077",
    `  end=${shellQuote(join(sessionDir, END_DIR))}`,
    '  rm -rf "$end"; mkdir "$end" || exit',
    `  (exec ${[tmux.file, "-u", ...captureArgs("").slice(0, -1)].map(shellQuote).join(" ")} "$TMUX_PANE" > "$end/screen" 2>/dev/null) < /dev/null &`,
    "  capture=$!",
    // (the signals above are ignored by everything started here as well: only KILL ends the capture — and the watcher)
    `  (sleep ${CAPTURE_TIMEOUT_S}; kill -9 "$capture") < /dev/null > /dev/null 2>&1 &`,
    "  watch=$!",
    `  wait "$capture" && [ -s "$end/screen" ] && mv -f "$end/screen" ${shellQuote(join(sessionDir, SCREEN_FILE))}`,
    '  kill -9 "$watch"',
    `  printf '%s\\n' "$status" > "$end/exit" && mv -f "$end/exit" ${shellQuote(join(sessionDir, EXIT_FILE))}`,
    '  rm -rf "$end"',
    ") 2> /dev/null", // (a shell's own remarks — "Killed", a folder that is gone — are not the command's last words)
    'exit "$status"',
    "",
  ].join("\n");
  writeFileSync(path, script, { mode: 0o600 });
  return path;
}

/**
 * Why a path cannot be part of the command text handed to tmux; null when it can. tmux reads "#"
 * as the start of a format, a word ending in ";" as the end of a command, and a line break ends
 * the line. (Everything else is plain text to it, and quoted for the shell.)
 */
export function tmuxTextProblem(path: string): string | null {
  if (path.includes("#")) return 'it contains "#", which tmux reads as the start of a format';
  if (/[\r\n]/.test(path)) return "it contains a line break";
  if (/;(\/|$)/.test(path)) return 'a folder in it has a name ending in ";", which tmux reads as the end of a command';
  return null;
}

/** Why no session can be started inside tmux from this folder in TDZ's data folder; null when they can. */
export function dataFolderProblem(path: string): string | null {
  const problem = tmuxTextProblem(path);
  return problem === null ? null : `TDZ's data folder cannot be used with tmux (${path}: ${problem})`;
}

/**
 * The tmux client for a session TDZ starts itself:  tmux new-session -A -s tdz-<id> "exec /bin/sh '<session directory>/tmux-run.sh'"
 * — to be started IN THE FOLDER THE SESSION WORKS IN: a tmux session remembers the folder of the
 * client that made it and opens every later window (prefix-c) there. That is how the folder
 * reaches tmux without ever being an argument to it; were the client started in the session's
 * own directory, new windows would open beside the run script, which holds the session's
 * environment and its signal token.
 * The script is named by its full path. That path is the installation's (TDZ's data folder and
 * an id TDZ made up), not something a session can choose; it is quoted for the shell, and a data
 * folder whose path tmux itself would read something into is refused in plain words.
 * -A attaches if the session already exists. tmux hands the command to the person's shell; this
 * line reads the same in every common one.
 */
export function launchClient(tmux: TmuxClient, name: string, sessionDir: string): { file: string; args: string[] } {
  const script = join(sessionDir, RUN_FILE);
  const problem = dataFolderProblem(script);
  if (problem !== null) throw wrongState(problem);
  return { file: tmux.file, args: [...tmux.flags, "new-session", "-A", "-s", name, `exec /bin/sh ${shellQuote(script)}`] };
}

/** What the pane of a session runs when Claude is opened again in it (see respawnPane in index.ts). The run script is the new one by then. */
export const respawnArgs = (paneId: string, sessionDir: string) => ["respawn-pane", "-t", paneId, `exec /bin/sh ${shellQuote(join(sessionDir, RUN_FILE))}`];

/** What the last run left about its end must not be taken for the next one's; nor its tmux session, when the next one gets its own (`andSession`). */
export function forgetRun(sessionDir: string, andSession: boolean): void {
  for (const name of [EXIT_FILE, SCREEN_FILE, ...(andSession ? [KNOWN_FILE] : [])]) rmSync(join(sessionDir, name), { force: true, recursive: true });
}

/** The tmux client for a tmux session that exists, named by tmux's own id for it ("$12") — never by its name. */
export function attachClient(tmux: TmuxClient, sessionId: string): { file: string; args: string[] } {
  return { file: tmux.file, args: [...tmux.flags, "attach-session", "-t", sessionId] };
}

/** How attaching reads as a command line (what such a session shows as its command). */
export const attachCommandLine = (name: string) => ["tmux", "attach-session", "-t", name].map(shellQuote).join(" ");

/** The exit status the run script left in `sessionDir`; null when it did not get to write one. */
export function readExitStatus(sessionDir: string): number | null {
  const text = readSmallFile(join(sessionDir, EXIT_FILE), 64)?.trim() ?? "";
  return /^\d{1,3}$/.test(text) ? Number(text) : null;
}

// ---- what TDZ remembers of a tmux session it started ---------------------------------------------

/**
 * tmux's id for the session and the processes it started in its panes, noted when the session
 * starts. A session stays the same session when someone renames it, and these say so: the id as
 * long as the tmux server lives, the processes to tell it from another session that a later tmux
 * server gave the same id — and to stop them should tmux not answer.
 */
export type KnownTmux = { id: string; panes: number[] };

export function rememberTmux(sessionDir: string, known: KnownTmux): void {
  try {
    // (the session is running by now and can put anything under this name: written so that it cannot make the server wait)
    writeSmallFile(join(sessionDir, KNOWN_FILE), JSON.stringify(known) + "\n");
  } catch {
    // the session's folder is gone; then there is nothing to remember it for
  }
}

export function rememberedTmux(sessionDir: string): KnownTmux | null {
  try {
    const value = JSON.parse(readSmallFile(join(sessionDir, KNOWN_FILE), 4096) ?? "") as { id?: unknown; panes?: unknown };
    const panes = Array.isArray(value.panes) ? value.panes.filter((pid): pid is number => Number.isInteger(pid) && pid > 1) : [];
    return typeof value.id === "string" && /^\$\d{1,9}$/.test(value.id) && panes.length > 0 ? { id: value.id, panes } : null;
  } catch {
    return null;
  }
}

// ---- the last screen ------------------------------------------------------------------------------

/** Keeps a pane's screen (as capture-pane printed it) as the session's last one — unless one is already there. */
export function saveFinalScreen(sessionDir: string, captured: string): void {
  if (captured.trim() === "") return;
  try {
    writeFileSync(join(sessionDir, SCREEN_FILE), captured, { mode: 0o600, flag: "wx" });
  } catch {
    // already saved (by the run script), or the session's folder is gone
  }
}

// Escape sequences (colours and the like) and the frame characters agents draw boxes with — for reading a line as text.
const ESCAPES = /\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const FRAME_EDGES = /^[\s\u2500-\u257f]+|[\s\u2500-\u257f]+$/gu;
const HAS_WORD_CHARACTER = /[\p{L}\p{N}]/u;

/**
 * The last screen of a session that ran inside tmux, as the run script (or TDZ, when it stopped the
 * session) saved it: `data` reproduces it in a freshly reset terminal; `lastLine` is its last line
 * that says something, read the way the session host reads a screen. Null when nothing was saved.
 */
export function readFinalScreen(sessionDir: string): { data: string; lastLine: string } | null {
  const text = readSmallFile(join(sessionDir, SCREEN_FILE), SCREEN_MAX_BYTES);
  if (text === null) return null;
  const lines = text.replace(/\r/g, "").split("\n");
  while (lines.length > 0 && lines.at(-1)!.replace(ESCAPES, "").trim() === "") lines.pop();
  if (lines.length === 0) return null;
  const said = lines.map((line) => line.replace(ESCAPES, "").replace(FRAME_EDGES, "")).findLast((line) => HAS_WORD_CHARACTER.test(line)) ?? "";
  return { data: lines.join("\r\n") + "\r\n", lastLine: said };
}
