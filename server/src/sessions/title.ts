// Which terminal titles say what a session is about, and how they are written down. A title is text
// from a program: often it repeats what the made-up name says already (the folder, the program, the
// machine), and a shell sets one by itself. Only a title that says something else is kept.
//
// What the agent CLIs set (seen in Claude Code 2.1, Codex 0.172 and opencode 1.18):
//   claude    "✳ Claude Code", then "✳ <what it works on>"; the mark moves while it works
//   codex     the items of [tui].terminal_title joined with " | ": normally a spinner (or "[ ! ] Action
//             Required") and the project's name; the thread's title when the person chose or got one
//   opencode  "OpenCode", then "OC | <the session's title>"; "" when it quits
import { homedir, hostname, userInfo } from "node:os";
import { basename } from "node:path";
import { AGENT_MARK } from "../../../shared/titles.ts";
import type { SessionRecord } from "../db/sessions.ts";
import { cleanName } from "../names.ts";
import { commandLabel } from "./command.ts";

/** A title is cut to this many characters. */
export const TITLE_MAX = 80;

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "nu", "login"]);
/** Program names, and the words Codex puts beside the project for what it is doing. */
const SAYS_NOTHING = new Set([
  ...SHELLS, "claude", "claude code", "codex", "openai codex", "opencode", "oc", "tmux", "terminal", "node",
  "action required", "starting", "ready", "working", "thinking", "waiting",
]);
/** "kai@mac", "kai@mac: ~/code", "kai@mac ~/code": what shells announce themselves with. */
const SHELL_PROMPT = /^[\w.-]+@[\w.-]+(?::.*| +[~/].*)?$/;
/** A machine's name on a home network. tmux gives a new pane the name the machine had when it was made, which may no longer be its name. */
const LOCAL_MACHINE = /^\S+\.(?:local|lan|home|localdomain|internal)$/;
const PATH = /^(?:~|~\S*\/.*|\/.*\/.*|\/\S*|\.{1,2}\/\S*|…\S*\/\S*)$/;
const VERSION_OR_ID = /^v?\d+(?:\.\d+)+$|^[\da-f]{8}-[\da-f-]{27}$/;
const HAS_WORD_CHARACTER = /[\p{L}\p{N}]/u;
/** A letter carrying more than two combining marks is there to spill over the lines around it. */
const STACKED_MARKS = /(\p{M}{2})\p{M}+/gu;
/** opencode's own way to begin the title of a session. */
const OPENCODE = /^OC \| /;

/** What is known of a session that its title may merely repeat. */
export type TitledSession = Pick<SessionRecord, "agent" | "originalCommand" | "cwd" | "folder" | "project" | "agentName" | "tmux" | "madeName" | "title">;
export type Machine = { host: string; user: string; home: string };

const thisMachine = (): Machine => ({ host: hostname(), user: userInfo().username, home: homedir() });

/**
 * Is a shell at its prompt what a session's tmux pane shows, now that tmux says `command` runs there?
 * Asked of plain shells and of tmux sessions TDZ only looks into. In any other session TDZ started,
 * tmux names the script that runs the command there, a shell too, whatever the command is.
 */
export const atPrompt = ({ agent, tmux }: Pick<SessionRecord, "agent" | "tmux">, command: string) =>
  (agent === "shell" || tmux?.role === "attach") && SHELLS.has(command.replace(/^-/, ""));

/**
 * In a plain shell, and in a tmux session that TDZ only looks into, anything may have set the title:
 * mostly the shell itself, to its prompt or to the command it runs. There a title counts only with
 * the mark of an agent on it.
 */
const anythingMayRun = (session: TitledSession) =>
  session.agent === "shell" || session.tmux?.role === "attach" || session.originalCommand === "" || SHELLS.has(commandLabel(session.originalCommand));

/** Does this piece of a title only repeat what is known without it? */
function repeats(piece: string, session: TitledSession, machine: Machine): boolean {
  const text = piece.toLowerCase();
  const folders = [session.cwd, session.folder, session.project].filter((path) => path !== null).map((path) => basename(path).toLowerCase());
  const known = [...folders, session.agentName, session.madeName, session.originalCommand, commandLabel(session.originalCommand), session.tmux?.name, machine.host, machine.host.split(".")[0], machine.user];
  if (!HAS_WORD_CHARACTER.test(text) || SAYS_NOTHING.has(text.replace(/^-/, ""))) return true;
  if (known.some((name) => name && name.toLowerCase() === text)) return true;
  // Codex shortens a long folder name
  const cut = /^(.+?)(?:\.\.\.|…)$/.exec(text)?.[1];
  if (cut !== undefined && folders.some((folder) => folder.startsWith(cut))) return true;
  return SHELL_PROMPT.test(piece) || LOCAL_MACHINE.test(text) || VERSION_OR_ID.test(text) || PATH.test(piece);
}

/**
 * The title to keep for `session` now that its terminal says `steady` (see steadyTitle in
 * shared/titles.ts); null for none.
 */
export function titleFor(steady: string, session: TitledSession, machine: Machine = thisMachine()): string | null {
  const strict = anythingMayRun(session);
  // An agent takes its title away as it quits: what it worked on until then is what tells the ended session apart.
  // (In a shell it means that the program is gone, and the shell is there again.)
  if (steady === "") return strict ? null : session.title;
  const marked = steady.startsWith(AGENT_MARK + " ");
  const text = marked ? steady.slice(AGENT_MARK.length + 1) : steady;
  const pieces = cleanName(text).replace(STACKED_MARKS, "$1").split(" | ").map((piece) => piece.trim()).filter((piece) => !repeats(piece, session, machine));
  // ("claude - neon-market", "zsh · ~/code": every part of it known already)
  if (pieces.every((piece) => piece.split(/ [-–—·:] |: /).every((part) => repeats(part.trim(), session, machine)))) return null;
  const characters = Array.from(pieces.join(" | "));
  const title = characters.length > TITLE_MAX ? characters.slice(0, TITLE_MAX - 1).join("").trimEnd() + "…" : characters.join("");
  // (Codex has its mark only while it works: a title that was one a moment ago still is)
  return strict && !marked && !OPENCODE.test(text) && title !== session.title ? null : title;
}
