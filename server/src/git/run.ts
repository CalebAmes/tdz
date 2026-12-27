// Running git: as a child process with a deadline, never through a shell, in an environment that
// makes it answer the same way whatever the person's locale and whatever git variables the server
// happened to be started with — and, for everything that only looks, without letting the
// repository run programs of its own.
import { run } from "../child.ts";
import type { RunResult } from "../child.ts";

export const GIT_TIMEOUT_MS = 5000;
/** Checking out a whole tree (and running the repository's checkout hooks) takes longer than asking a question. */
export const GIT_WORKTREE_TIMEOUT_MS = 20_000;
/** After git ran out of time in a folder it is not asked there again for this long — doubled with every further time, up to the cap. */
const SLOW_PAUSE_MS = 30_000;
const SLOW_PAUSE_MAX_MS = 30 * 60_000;
const SLOW_FOLDERS_MAX = 500;

/** Runs git in `cwd`. Never rejects; look at `code` and `problem`. */
export type Git = (cwd: string, args: readonly string[], timeoutMs?: number) => Promise<RunResult>;

/** Paths come back as they are, not with their non-ASCII bytes escaped. */
export const GIT_PLAIN_PATHS = ["-c", "core.quotePath=false"];
/**
 * For commands that only look (status, rev-parse, worktree list, for-each-ref…) and that TDZ runs
 * unasked — on a folder merely typed into a box, on every live session's folder every 20 seconds.
 * A repository can name programs for git to run (a file-system monitor, hooks) and can carry a
 * bare repository inside it with a configuration of its own; looking must start none of them.
 * Only "git worktree add", which the person asks for, runs their hooks.
 */
const LOOK_ONLY = [...GIT_PLAIN_PATHS, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "safe.bareRepository=explicit"];

export function gitEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    // GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE…: a server started from a git hook or an odd shell must not aim git somewhere else.
    if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
  }
  env.LC_ALL = "C"; // messages in English: reasons are read from them
  env.GIT_TERMINAL_PROMPT = "0"; // never wait for someone to type a password
  env.GIT_OPTIONAL_LOCKS = "0"; // looking (status) must not hold the index lock while an agent in that folder commits
  return env;
}

/**
 * The runner for commands that only look. A folder git keeps running out of time in (a huge
 * repository, a network disk) is left alone for a growing while instead of costing one five-second
 * git every time somebody — or the 20-second refresh — asks.
 */
export function createGitRunner(base: NodeJS.ProcessEnv, now: () => number = Date.now): Git {
  const env = gitEnv(base);
  const slow = new Map<string, { times: number; until: number }>();
  return async (cwd, args, timeoutMs = GIT_TIMEOUT_MS) => {
    const paused = slow.get(cwd);
    if (paused && now() < paused.until) {
      return { code: null, stdout: "", stderr: "", truncated: false, problem: `ran out of time in this folder (${paused.times} time${paused.times === 1 ? "" : "s"} in a row) and is not asked there again for a while` };
    }
    const result = await run("git", [...LOOK_ONLY, ...args], { cwd, env, timeoutMs });
    if (result.problem?.startsWith("timed out")) {
      const times = (paused?.times ?? 0) + 1;
      slow.delete(cwd); // (re-inserted: the map keeps the order of last trouble)
      slow.set(cwd, { times, until: now() + Math.min(SLOW_PAUSE_MS * 2 ** (times - 1), SLOW_PAUSE_MAX_MS) });
      if (slow.size > SLOW_FOLDERS_MAX) slow.delete(slow.keys().next().value!);
    } else if (paused) {
      slow.delete(cwd);
    }
    return result;
  };
}

/** Why a git command failed, as a sentence fragment for the person: git's own "fatal: …" line when it gave one (one line, never the whole output). */
export function gitReason(result: RunResult): string {
  if (result.problem !== null) return `git ${result.problem}`;
  const lines = result.stderr.split("\n").map((line) => line.trim()).filter(Boolean);
  const told = lines.find((line) => /^(fatal|error): /.test(line)) ?? lines.at(-1);
  return told ? told.replace(/^(fatal|error): /, "").slice(0, 300) : `git ended with code ${result.code}`;
}
