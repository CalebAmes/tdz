// Step 1 of the launch pipeline: a request (or an ended session) → what a new session is made from.
import { MAX_COLS, MAX_ROWS, MIN_COLS, MIN_ROWS } from "../../../shared/api.ts";
import type { AgentKind, Session } from "../../../shared/api.ts";
import { accountCliOf } from "../../../shared/command.ts";
import type { Accounts } from "../accounts/index.ts";
import type { AgentLaunch } from "../context/agents.ts";
import { parseAgentKind, parseCommand } from "../db/profiles.ts";
import type { ProfileStore } from "../db/profiles.ts";
import { badInput } from "../errors.ts";
import { cleanName } from "../names.ts";
import { commandLabel, guessAgentKind } from "./command.ts";
import { resolveCwd } from "./cwd.ts";
import { needsProject, withProject } from "./pipeline.ts";

export const DEFAULT_COLS = 100;
export const DEFAULT_ROWS = 30;
export const NAME_MAX = 100;

/** What a new session is made from, after validation. */
export type Plan = {
  /** The name the person typed; null when they did not. */
  name: string | null;
  /** The name for when none is typed; null: made up from `label` and the folder. */
  madeName: string | null;
  label: string;
  agent: AgentKind;
  /** The command as the person wrote it. */
  originalCommand: string;
  profileId: string | null;
  /** The account its command runs in; null: none is chosen for it. */
  account: string | null;
  cwd: string;
  cols: number;
  rows: number;
  agentPath: string | null;
  agentName: string | null;
  /** An agent session's project folder (TDZ_PROJECT). */
  project: string | null;
  /** Make this worktree first and work there. Never set for a restart: that reuses the folder it has. */
  worktree: { branch: string; base: string | null } | null;
  /** The terminal is to be a client of this existing tmux session instead of running the command itself. */
  tmux: Session["tmux"];
  /** A restart: what was chosen for the one before. */
  atLimit?: Session["atLimit"];
  /** A restart: the session it is made from, whose place in the list it takes. */
  restarts?: string;
};

/** A terminal dimension from the client: a number, rounded and held within the allowed range. */
export function clampSize(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw badInput("cols and rows must be numbers");
  return Math.min(max, Math.max(min, Math.round(value)));
}
export const clampCols = (value: unknown, fallback = DEFAULT_COLS) => clampSize(value, fallback, MIN_COLS, MAX_COLS);
export const clampRows = (value: unknown, fallback = DEFAULT_ROWS) => clampSize(value, fallback, MIN_ROWS, MAX_ROWS);

/** A name as typed → cleaned; "" when nothing visible is left. */
export function parseName(value: unknown): string {
  if (typeof value !== "string") throw badInput("name must be text");
  const name = cleanName(value);
  if (name.length > NAME_MAX) throw badInput(`name is longer than ${NAME_MAX} characters`);
  return name;
}

const given = (value: unknown) => value !== undefined && value !== null;

function parseWorktree(value: unknown): Plan["worktree"] {
  if (!given(value)) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw badInput("worktree must be { branch, base? }");
  const { branch, base } = value as Record<string, unknown>;
  if (typeof branch !== "string" || branch === "") throw badInput("worktree.branch is required");
  if (given(base) && typeof base !== "string") throw badInput("worktree.base must be a branch, tag or commit");
  return { branch, base: typeof base === "string" && base !== "" ? base : null };
}

export type RequestDeps = {
  profiles: ProfileStore;
  /** Turns an agent folder's path into where a session from it starts and what TDZ remembers about launching it. Absent: no agents. */
  agents?: { launch(path: unknown): AgentLaunch };
  accounts: Pick<Accounts, "choose">;
};

/** CreateSessionInput → Plan. Everything that can be refused without touching anything is refused here. */
export function planFromInput(body: unknown, deps: RequestDeps): Plan {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
  const input = body as Record<string, unknown>;
  // From an agent folder: the folder is where it starts, and what TDZ remembers about launching
  // it applies unless this request says otherwise.
  let from: AgentLaunch | null = null;
  if (given(input.agentPath)) {
    if (!deps.agents) throw badInput("agents are not available");
    from = deps.agents.launch(input.agentPath);
  }
  const profileId = given(input.profileId) ? input.profileId : given(input.command) ? null : (from?.profileId ?? null);
  const commandText = given(input.command) ? input.command : (from?.command ?? null);

  let what: Pick<Plan, "label" | "agent" | "originalCommand" | "profileId">;
  let profileAccount: string | null = null;
  if (profileId !== null) {
    const profile = typeof profileId === "string" ? deps.profiles.find(profileId) : null;
    if (!profile) throw badInput("unknown profile");
    what = { label: profile.name, agent: profile.agent, originalCommand: profile.command, profileId: profile.id };
    profileAccount = profile.account;
  } else if (commandText !== null) {
    const command = parseCommand(commandText);
    what = { label: commandLabel(command), agent: input.agent === undefined ? guessAgentKind(command) : parseAgentKind(input.agent), originalCommand: command, profileId: null };
  } else if (from) {
    throw badInput(`no launch command is set for ${from.name} yet; choose a profile or a command`);
  } else {
    throw badInput("either profileId, command or agentPath is required");
  }

  // The project: only an agent session has one (a plain session's folder is its project).
  if (given(input.project) && !from) throw badInput("project goes with agentPath; a plain session works in its cwd");
  const project = given(input.project) ? resolveCwd(input.project) : null;
  const worktree = parseWorktree(input.worktree);
  if (worktree && from && project === null) throw badInput("a worktree for an agent session needs the project it is made in");
  if (needsProject(what.originalCommand) && project === null) {
    throw badInput(from ? `the command of ${from.name} needs a project folder ({project}); choose one` : "this command contains {project}, which only a session started from an agent with a project has");
  }
  withProject(what.originalCommand, project !== null); // refuses a placeholder where it cannot work (inside single quotes) — now, not after a worktree was made
  const account = deps.accounts.choose(accountCliOf(what.originalCommand, what.agent), input.account, [from?.account ?? null, profileAccount]);
  return {
    ...what,
    account,
    cwd: from ? from.cwd : resolveCwd(input.cwd),
    agentPath: from?.path ?? null,
    agentName: from?.name ?? null,
    name: (given(input.name) ? parseName(input.name) : "") || null, // no visible name: the default
    madeName: null,
    cols: clampCols(input.cols),
    rows: clampRows(input.rows),
    project,
    worktree,
    tmux: null,
  };
}
