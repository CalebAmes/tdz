// Git for the API and the session manager: facts about a folder, the worktrees and branches of
// its repository, and making and removing worktrees. See "Worktrees" in shared/api.ts.
import { rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GitInfo, Session, Worktree } from "../../../shared/api.ts";
import { isDir, lstatOrNull, makeDirs, realPathOf } from "../disk.ts";
import { ApiFailure, badInput, wrongState } from "../errors.ts";
import { displayPath, isInside } from "../paths.ts";
import { resolveCwd } from "../sessions/cwd.ts";
import { run } from "../child.ts";
import { GitFailure, SHORT_HEAD_LENGTH, gitInfo, gitPlace, gitStatus } from "./info.ts";
import type { GitPlace } from "./info.ts";
import { gitRefusal } from "./refusals.ts";
import { GIT_PLAIN_PATHS, GIT_WORKTREE_TIMEOUT_MS, createGitRunner, gitEnv, gitReason } from "./run.ts";
import { parseWorktreeList } from "./worktree-list.ts";

const BRANCH_MAX = 200;
const BRANCH_LIST_MAX = 200;
/** Worktrees whose status is asked at the same moment. */
const STATUS_PARALLEL = 6;

export type GitDeps = {
  /** The environment git runs in (cleaned of GIT_* first). */
  env: NodeJS.ProcessEnv;
  home: string;
  /** The person's umask, for the checkouts made for them; absent: this process's own (see server/src/main.ts). */
  userUmask?: number;
  /** How long "git worktree add" may take; 20 s unless a test says otherwise. */
  worktreeTimeoutMs?: number;
  /** For each live session the folders it works in (its cwd, and its project if it has one). */
  liveFolders: () => string[][];
};

export type GitService = ReturnType<typeof createGit>;

const failed = (doing: string, reason: string) => new ApiFailure(500, doing, reason);

/**
 * TDZ's own rule for a NEW branch name, before git is asked: only letters, digits, ".", "_", "-"
 * and "/" — far less than git allows. The name becomes a folder name, and folder names later meet
 * shells, tmux and other tools that read "#", "$", ";" or a quote as something to act on. Git's own
 * rules (check-ref-format) come after it.
 */
function branchProblem(branch: unknown): string | null {
  if (typeof branch !== "string" || branch === "") return "a branch name is required";
  if (branch.length > BRANCH_MAX) return `the branch name is longer than ${BRANCH_MAX} characters`;
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) return 'a new branch name can hold letters, digits, ".", "_", "-" and "/" only';
  if (branch.startsWith("-")) return 'a branch name cannot start with "-"';
  if (branch.includes("..")) return 'a branch name cannot contain ".."';
  if (branch === "HEAD") return "not a valid branch name: HEAD";
  return null;
}

/** "a, b (and 3 more)" */
const someOf = (names: string[], total: number) => names.join(", ") + (total > names.length ? ` (and ${total - names.length} more)` : "");

export function createGit(deps: GitDeps) {
  const git = createGitRunner(deps.env);

  /** The folder a request names: "~" accepted, must exist, links resolved. */
  const folder = (value: unknown) => resolveCwd(value);

  async function placeOf(dir: string): Promise<GitPlace> {
    const place = await gitPlace(git, dir);
    if (!place) throw badInput(`${displayPath(dir, deps.home)} is not inside a git repository`);
    return place;
  }

  /** How many live sessions work in each of `paths`; a session counts for the innermost of them that holds one of its folders. */
  function liveIn(paths: string[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const folders of deps.liveFolders()) {
      const homes = new Set<string>();
      for (const dir of folders) {
        const inner = paths.filter((path) => isInside(path, dir)).sort((a, b) => b.length - a.length)[0];
        if (inner !== undefined) homes.add(inner);
      }
      for (const path of homes) counts.set(path, (counts.get(path) ?? 0) + 1);
    }
    return counts;
  }

  async function worktreesOf(root: string): Promise<Worktree[]> {
    const listed = await git(root, ["worktree", "list", "--porcelain"]);
    if (listed.code !== 0) throw new GitFailure(gitReason(listed));
    const entries = parseWorktreeList(listed.stdout);
    const dirty = new Map<string, boolean>();
    // Only folders that are there can be asked; a status that fails reads as clean here (removal asks again, strictly).
    const askable = entries.filter((entry) => !entry.bare && !entry.prunable && isDir(entry.path));
    for (let at = 0; at < askable.length; at += STATUS_PARALLEL) {
      await Promise.all(askable.slice(at, at + STATUS_PARALLEL).map(async (entry) => {
        dirty.set(entry.path, await gitStatus(git, entry.path).then((status) => status.dirty, () => false));
      }));
    }
    const live = liveIn(entries.map((entry) => entry.path));
    return entries.map((entry, index) => ({
      path: entry.path,
      display: displayPath(entry.path, deps.home),
      branch: entry.branch,
      head: entry.head.slice(0, SHORT_HEAD_LENGTH),
      dirty: dirty.get(entry.path) ?? false,
      main: index === 0,
      locked: entry.locked,
      liveSessions: live.get(entry.path) ?? 0,
    }));
  }

  /**
   * Makes a worktree with a new branch next to the repository `dir` is in:
   * <parent of the main checkout>/<repo name>.worktrees/<branch, "/" as "-">.
   */
  async function create(dir: string, branchGiven: unknown, baseGiven: unknown): Promise<Worktree> {
    const problem = branchProblem(branchGiven);
    if (problem) throw badInput(problem);
    const branch = branchGiven as string;
    let base: string | null = null;
    if (baseGiven !== undefined && baseGiven !== null && baseGiven !== "") {
      if (typeof baseGiven !== "string" || baseGiven.startsWith("-") || /[\s\p{Cc}]/u.test(baseGiven) || baseGiven.length > BRANCH_MAX) throw badInput("base must be a branch, tag or commit");
      base = baseGiven;
    }
    const place = await placeOf(dir);
    const valid = await git(place.root, ["check-ref-format", "--branch", branch]);
    if (valid.problem !== null) throw failed("git failed", gitReason(valid));
    // It answers with the name it understood: "@" and "@{-1}" are shorthands for existing branches, not names for a new one.
    if (valid.code !== 0 || valid.stdout.trim() !== branch) throw badInput(`not a valid branch name: ${branch}`);
    const exists = await git(place.root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (exists.problem !== null) throw failed("git failed", gitReason(exists));
    if (exists.code === 0) throw wrongState(`the branch ${branch} already exists`);
    // Branch names are paths: "feature" cannot exist next to "feature/login", nor "main/x" next to "main".
    const above = branch.split("/").slice(0, -1).map((_part, index, parts) => parts.slice(0, index + 1).join("/"));
    const near = await git(place.root, ["for-each-ref", "--format=%(refname:short)", ...[...above, branch].map((name) => `refs/heads/${name}`)]);
    if (near.code !== 0) throw failed("git failed", gitReason(near));
    const inTheWay = near.stdout.split("\n").find((name) => above.includes(name) || name.startsWith(`${branch}/`));
    if (inTheWay) throw wrongState(`a branch named ${inTheWay} already exists, so ${branch} cannot be created`);
    const from = await git(place.root, ["rev-parse", "--verify", "--quiet", `${base ?? "HEAD"}^{commit}`]);
    if (from.problem !== null) throw failed("git failed", gitReason(from));
    if (from.code !== 0) throw base === null ? wrongState("the repository has no commits yet; a worktree needs one to start from") : badInput(`no such branch, tag or commit: ${base}`);

    const container = join(dirname(place.mainRoot), `${place.repoName}.worktrees`);
    const path = join(container, branch.replaceAll("/", "-"));
    // A link there would put the checkout wherever it leads, under a path that says otherwise.
    if (lstatOrNull(container)?.isSymbolicLink()) throw wrongState(`${displayPath(container, deps.home)} is a link; TDZ makes worktrees in a real folder next to the repository`);
    if (lstatOrNull(path)) throw wrongState(`the folder ${displayPath(path, deps.home)} already exists`);
    const parentWasThere = lstatOrNull(container) !== null;
    try {
      makeDirs(dirname(path));
    } catch (err) {
      throw failed("could not create the worktree", `cannot make ${displayPath(dirname(path), deps.home)}: ${(err as Error).message}`);
    }
    // The server keeps its own files private (umask 077); a checkout made for the person gets the
    // modes their own "git worktree add" would give it: git runs under the umask the server was
    // started with. The script is fixed text — the umask and every git argument are arguments to it.
    // (the person's own checkout hooks run here, as they would for their own "git worktree add")
    const add = [...GIT_PLAIN_PATHS, "worktree", "add", "-b", branch, path, ...(base === null ? [] : [base])];
    const options = { cwd: place.root, env: gitEnv(deps.env), timeoutMs: deps.worktreeTimeoutMs ?? GIT_WORKTREE_TIMEOUT_MS };
    const added =
      deps.userUmask === undefined
        ? await run("git", add, options)
        : await run("/bin/sh", ["-c", 'umask "$1" && shift && exec git "$@"', "sh", (deps.userUmask & 0o777).toString(8).padStart(3, "0"), ...add], options);
    const listed = async () => (await worktreesOf(place.root)).find((entry) => entry.path === path);
    if (added.problem?.startsWith("timed out")) {
      // Out of time (a slow checkout hook, a huge tree) does not mean nothing happened: say what is there now.
      const there = await listed().catch(() => undefined);
      if (there) return there;
      throw failed("could not create the worktree", `${gitReason(added)}; ${lstatOrNull(path) ? `the folder ${displayPath(path, deps.home)} was made, but git does not list it as a worktree` : "no folder was made"}`);
    }
    if (added.code !== 0) {
      if (!parentWasThere) {
        try {
          rmdirSync(dirname(path)); // the folder made for it a moment ago; git may have left something in it, then it stays
        } catch {
          // not empty
        }
      }
      throw gitRefusal(added, "could not create the worktree");
    }
    const made = await listed();
    if (!made || realPathOf(path) !== path) throw failed("could not create the worktree", `git reported success, but ${displayPath(path, deps.home)} is not among the repository's worktrees`);
    return made;
  }

  /** Removes a linked worktree (never the main checkout, never a branch). Refuses one with uncommitted changes or live sessions unless `force`. */
  async function remove(pathGiven: unknown, force: boolean): Promise<void> {
    const path = folder(pathGiven);
    const place = await placeOf(path);
    if (place.root !== path) throw badInput(`${displayPath(path, deps.home)} is a folder inside the worktree ${displayPath(place.root, deps.home)}; name the worktree itself`);
    const entry = (await worktreesOf(place.mainRoot)).find((worktree) => worktree.path === path);
    if (!entry) throw badInput(`${displayPath(path, deps.home)} is not a worktree git knows`);
    if (entry.main || !place.worktree) throw wrongState("this is the main checkout; TDZ only removes worktrees");
    if (!force) {
      if (entry.liveSessions > 0) throw wrongState(`${entry.liveSessions === 1 ? "a session is" : `${entry.liveSessions} sessions are`} still running in it`);
      // Asked again, and strictly: "could not tell" must not pass for "clean".
      const status = await gitStatus(git, path, { ignored: true }).catch((err: unknown) => {
        throw wrongState(`could not check it for uncommitted changes (${(err as Error).message})`);
      });
      if (status.dirty) throw wrongState(`it has uncommitted changes or untracked files: ${status.changed.join(", ") || "(more than can be listed)"}`);
      // Git removes what it ignores without a word (.env, local settings, build output): that is lost work too.
      if (status.ignoredCount > 0) throw wrongState(`it has files git ignores, which would be deleted with it: ${someOf(status.ignored, status.ignoredCount)}`);
    }
    // Aimed at the repository itself by its folder: the main checkout may be a bare repository, which git only works in when told so.
    const removed = await git(dirname(place.commonDir), [`--git-dir=${place.commonDir}`, "worktree", "remove", ...(force ? ["--force"] : []), path], GIT_WORKTREE_TIMEOUT_MS);
    if (removed.code !== 0) throw gitRefusal(removed, "could not remove the worktree");
  }

  /** Git's own failures become API failures with git's reason; anything else is passed on as the bug it is. */
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (err) {
      throw err instanceof GitFailure ? failed("git failed", err.message) : err;
    }
  };

  return {
    /** GitInfo for a folder from a request; null when it is not in a repository. */
    info: (dirGiven: unknown): Promise<GitInfo | null> => guarded(() => gitInfo(git, folder(dirGiven))),

    /** What a session's card shows about `dir`; null when it is not in a repository. Rejects with a GitFailure when git cannot say. */
    async facts(dir: string): Promise<Session["git"]> {
      const info = await gitInfo(git, dir);
      return info ? { branch: info.branch, dirty: info.dirty, worktree: info.worktree } : null;
    },

    /** The top folder of the checkout `dir` is in (400 when it is in none). */
    rootOf: (dir: string): Promise<string> => guarded(async () => (await placeOf(dir)).root),

    worktrees: (dirGiven: unknown): Promise<Worktree[]> => guarded(async () => worktreesOf((await placeOf(folder(dirGiven))).root)),

    /** Local branches, the one most recently committed to first. */
    branches: (dirGiven: unknown): Promise<{ current: string | null; branches: string[] }> =>
      guarded(async () => {
        const { root } = await placeOf(folder(dirGiven));
        const [status, listed] = await Promise.all([
          gitStatus(git, root),
          git(root, ["for-each-ref", "--sort=-committerdate", `--count=${BRANCH_LIST_MAX}`, "--format=%(refname:short)", "refs/heads"]),
        ]);
        if (listed.code !== 0) throw new GitFailure(gitReason(listed));
        return { current: status.branch, branches: listed.stdout.split("\n").filter(Boolean) };
      }),

    /** `dirGiven` as in a request: "~" accepted, must exist. */
    create: (dirGiven: unknown, branch: unknown, base?: unknown): Promise<Worktree> => guarded(() => create(folder(dirGiven), branch, base)),

    remove: (path: unknown, force: boolean): Promise<void> => guarded(() => remove(path, force)),
  };
}
