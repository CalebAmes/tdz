// From what was asked to what the session host starts: the steps of docs/launch-pipeline.md, in
// order, each one a small function of the feature it belongs to. Step 1 (profile / agent / command
// → the command as written) and the making of a worktree happen before this, in the manager;
// everything here is quick and touches nothing but the session's own directory.
import type { CliName, Settings } from "../../../shared/api.ts";
import { isSignIn } from "../accounts/index.ts";
import { badInput } from "../errors.ts";
import { attachClient, attachCommandLine, launchClient, writeRunScript } from "../tmux/launch.ts";
import type { TmuxClient } from "../tmux/launch.ts";
import { cliOf, resolveCommand, sessionEnv, shellInvocation, terminalEnv } from "./command.ts";

// ---- step 4: hooks (server/src/signals/inject.ts) ---------------------------------------------------
export type HookLaunchInput = {
  /** Which agent CLI the command runs, judged before stand-in substitution; null for anything else. */
  cli: CliName | null;
  /** The command after project and stand-in substitution; "" for a plain login shell. */
  command: string;
  sessionId: string;
  /** The session's private directory; it exists. */
  sessionDir: string;
  token: string;
  serverUrl: string;
  /** The person's hooks setting for this CLI (false when `cli` is null). */
  enabled: boolean;
};
/** Adds the CLI's launch-time hook arguments and returns the environment for signalling (TDZ_URL, TDZ_SESSION_ID, TDZ_SIGNAL_TOKEN, TDZ_SIGNAL) — hooks or not. */
export type HookLaunch = (input: HookLaunchInput) => { command: string; env: Record<string, string> };

/** Step 4 without hooks: the command as it is, and the signalling environment. `signalTool`: the path of the program to signal with. */
export function plainHookLaunch(signalTool: string): HookLaunch {
  return ({ command, sessionId, token, serverUrl }) => ({
    command,
    env: { TDZ_URL: serverUrl, TDZ_SESSION_ID: sessionId, TDZ_SIGNAL_TOKEN: token, TDZ_SIGNAL: signalTool },
  });
}

// ---- step 2: the project --------------------------------------------------------------------------
export const PROJECT_PLACEHOLDER = "{project}";

export const needsProject = (command: string) => command.includes(PROJECT_PLACEHOLDER);

/**
 * Tells the command where to work: every {project} becomes a reference to the environment variable
 * TDZ_PROJECT, which holds the folder. The folder's name itself is never written into the command
 * — a name is whatever somebody chose, and pasted into shell text it would be read as shell text.
 * A bare {project} becomes "$TDZ_PROJECT" (quoted, so a name with spaces stays one word); inside the
 * person's own double quotes it becomes $TDZ_PROJECT; inside single quotes nothing could make it
 * work (the shell expands nothing there), so that is refused. A command without the placeholder is
 * left alone — it has TDZ_PROJECT in its environment all the same.
 */
export function withProject(command: string, hasProject: boolean): string {
  if (!needsProject(command)) return command;
  if (!hasProject) throw badInput(`this command needs a project folder (it contains ${PROJECT_PLACEHOLDER}); start it from an agent with a project chosen`);
  let out = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (command.startsWith(PROJECT_PLACEHOLDER, i)) {
      if (quote === "'") throw badInput(`write ${PROJECT_PLACEHOLDER} outside single quotes: inside them the shell leaves it as it is`);
      i += PROJECT_PLACEHOLDER.length - 1;
      // Braces only where the next character would otherwise read as part of the variable's name.
      const variable = /^[A-Za-z0-9_]/.test(command.slice(i + 1)) ? "${TDZ_PROJECT}" : "$TDZ_PROJECT";
      out += quote === '"' ? variable : `"${variable}"`;
      continue;
    }
    if (char === "\\" && quote !== "'" && i + 1 < command.length) {
      out += char + command[++i]!; // an escaped character is not a quote
      continue;
    }
    if (quote === null && (char === "'" || char === '"')) quote = char;
    else if (quote === char) quote = null;
    out += char;
  }
  return out;
}

// ---- the whole pipeline ---------------------------------------------------------------------------
export type LaunchRequest = {
  id: string;
  /** The session's private directory; it exists. Hook files and the tmux run script are written into it. */
  sessionDir: string;
  token: string;
  /** Step 1's result: the command as the person wrote it ("" = a plain login shell). */
  command: string;
  cwd: string;
  /** The folder an agent session is to work in (the project, or the worktree made for it). */
  project: string | null;
  /** Step 5: shell lines to run right before the command, which make it run in its account (accounts/variables.ts). "" for a CLI's first account. */
  setup: string;
  /** Step 6: run inside a tmux session of this name (fixed text TDZ made up), through this tmux. Null: straight in the host's terminal. */
  tmux: { client: TmuxClient; name: string } | null;
};

export type LaunchSurroundings = {
  /** The environment sessions inherit. */
  env: NodeJS.ProcessEnv;
  settings: Pick<Settings, "fakeAgents" | "hooks">;
  fakeAgentBin: string;
  hookLaunch: HookLaunch;
  serverUrl: string;
};

/** What the host is told to run, and how the session describes it. */
export type Launch = {
  /** The command line the session shows: after project and stand-in substitution, without TDZ's own plumbing (hook arguments, tmux). */
  command: string;
  fake: boolean;
  file: string;
  args: string[];
  /** The folder the host starts it in. */
  cwd: string;
  env: Record<string, string>;
};

export function planLaunch(request: LaunchRequest, around: LaunchSurroundings): Launch {
  // 1 — which CLI this is, from the command as written.
  const cli = cliOf(request.command);
  // 2 — the project.
  const told = withProject(request.command, request.project !== null);
  // 3 — stand-ins.
  const { command, fake } = resolveCommand(told, { fakeAgents: around.settings.fakeAgents, fakeAgentBin: around.fakeAgentBin });
  // 4 — hooks, and the environment for signalling.
  const hooked = around.hookLaunch({
    cli,
    command,
    sessionId: request.id,
    sessionDir: request.sessionDir,
    token: request.token,
    serverUrl: around.serverUrl,
    enabled: cli !== null && !isSignIn(request.command) && around.settings.hooks[cli],
  });
  const env = { ...sessionEnv(request.id, around.env, fake), ...(request.project === null ? {} : { TDZ_PROJECT: request.project }), ...hooked.env };
  // 5 — the login shell, and in it the account.
  const shell = shellInvocation(hooked.command, around.env, undefined, request.setup);
  if (!request.tmux) return { command, fake, ...shell, cwd: request.cwd, env };
  // 6 — tmux: the shell runs in a pane, in the session's folder and with its environment, both
  // handed in through the run script. The host's terminal holds the tmux client, started in the
  // session's folder (tmux opens the session's later windows where its first client was started —
  // and is never told a folder in words) and with none of the session's own values: a tmux server
  // this client starts would keep them and hand them to every later session.
  const client = launchClient(request.tmux.client, request.tmux.name, request.sessionDir); // (may refuse: before anything is written)
  writeRunScript(request.sessionDir, request.tmux.client, request.cwd, shell, env);
  return { command, fake, ...client, cwd: request.cwd, env: terminalEnv(around.env) };
}

/**
 * A tmux client on a tmux session that exists: somebody else's (a session that is nothing but that
 * window onto it), or one TDZ started whose client went away. No shell, no hooks, and the session
 * is named to tmux by tmux's own id for it (`target`, e.g. "$12").
 */
export function planClient(tmux: TmuxClient, target: string, shown: { command: string; fake: boolean }, cwd: string, env: NodeJS.ProcessEnv): Launch {
  return { ...shown, ...attachClient(tmux, target), cwd, env: terminalEnv(env) };
}

/** How a session that only attaches to the tmux session `name` describes what it runs. */
export const attachShown = (name: string) => ({ command: attachCommandLine(name), fake: false });
