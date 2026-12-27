// What git knows about a folder: which checkout it is in, which repository that belongs to, the
// branch, and whether anything is uncommitted.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { GitInfo } from "../../../shared/api.ts";
import type { Git } from "./run.ts";
import { gitReason } from "./run.ts";
import { parseWorktreeList } from "./worktree-list.ts";

/** How much of a commit id is shown. */
export const SHORT_HEAD_LENGTH = 8;

export type GitStatus = {
  branch: string | null;
  head: string;
  dirty: boolean;
  /** The first few changed or untracked paths, for telling the person what "dirty" means here. */
  changed: string[];
  /** Only when asked for: the first few paths git ignores (they are deleted with a worktree all the same), and how many there are. */
  ignored: string[];
  ignoredCount: number;
};

/** How many paths a status names. */
const NAMED_PATHS = 5;

/** The path of a "git status --porcelain=v2" entry line; null for anything else. */
function pathOf(line: string): string | null {
  const kind = line[0];
  if (kind === "?" || kind === "!") return line.slice(2);
  const fields = line.split(" ");
  if (kind === "1") return fields.slice(8).join(" ");
  if (kind === "2") return fields.slice(9).join(" ").split("\t")[0] ?? null;
  if (kind === "u") return fields.slice(10).join(" ");
  return null;
}

/** Git could not answer (it timed out, is not installed, the repository is broken) — as opposed to "this is not a repository". */
export class GitFailure extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "GitFailure";
  }
}

/**
 * True when `dir` or a folder above it has a ".git" entry. Asking git itself costs a process;
 * this answers "no" for the many folders that are in no repository without starting one.
 */
export function mayBeInRepository(dir: string): boolean {
  for (let level = dir; ; level = dirname(level)) {
    if (existsSync(join(level, ".git"))) return true;
    if (dirname(level) === level) return false;
  }
}

const realOr = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/**
 * Branch, commit and "anything uncommitted?" of the checkout `dir` is in, from one run of git
 * status. Untracked files count as uncommitted: removing a worktree would lose them.
 */
export async function gitStatus(git: Git, dir: string, options: { ignored?: boolean } = {}): Promise<GitStatus> {
  const result = await git(dir, ["status", "--porcelain=v2", "--branch", "--untracked-files=normal", ...(options.ignored ? ["--ignored"] : [])]);
  if (result.code !== 0) throw new GitFailure(gitReason(result));
  const status: GitStatus = { branch: null, head: "", dirty: result.truncated, changed: [], ignored: [], ignoredCount: 0 }; // (cut-off output had more lines than fit — and the branch lines come first)
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("# branch.head ")) status.branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.oid ")) status.head = line.slice(13) === "(initial)" ? "" : line.slice(13, 13 + SHORT_HEAD_LENGTH);
    else if (line.startsWith("! ")) {
      status.ignoredCount += 1;
      if (status.ignored.length < NAMED_PATHS) status.ignored.push(line.slice(2));
    } else if (line !== "" && !line.startsWith("#")) {
      status.dirty = true;
      const path = pathOf(line);
      if (path !== null && status.changed.length < NAMED_PATHS) status.changed.push(path);
    }
  }
  return status;
}

/** Where the checkout around `dir` is and which repository it belongs to; null when `dir` is not inside a checkout. */
export type GitPlace = Pick<GitInfo, "root" | "mainRoot" | "repoName" | "worktree"> & {
  /** The repository's own folder (".git" of the main checkout, or the bare repository): where commands about the repository as a whole are aimed. */
  commonDir: string;
};

export async function gitPlace(git: Git, dir: string): Promise<GitPlace | null> {
  if (!mayBeInRepository(dir)) return null;
  const result = await git(dir, ["rev-parse", "--show-toplevel", "--git-common-dir", "--git-dir"]);
  if (result.code !== 0) {
    // Not a repository at all, or inside a repository but not in a checkout (a bare one, the .git folder itself).
    if (result.problem === null && /not a git repository|must be run in a work tree|cannot use bare repository/.test(result.stderr)) return null;
    throw new GitFailure(gitReason(result));
  }
  const [top, common, own] = result.stdout.split("\n");
  if (!top || !common || !own) throw new GitFailure("git rev-parse gave an answer TDZ does not understand");
  const root = realOr(top);
  // Older gits print these two relative to the folder they were asked in.
  const commonDir = realOr(resolve(dir, common));
  const worktree = realOr(resolve(dir, own)) !== commonDir;
  return { root, ...(await mainCheckout(git, root, commonDir)), worktree, commonDir };
}

/**
 * The main checkout a repository's worktrees belong to. Normally the folder holding ".git"; for
 * other layouts (a bare repository with worktrees beside it, a submodule) it is what git lists first.
 */
async function mainCheckout(git: Git, root: string, commonDir: string): Promise<Pick<GitInfo, "mainRoot" | "repoName">> {
  let mainRoot = dirname(commonDir);
  if (basename(commonDir) !== ".git") {
    const listed = await git(root, ["worktree", "list", "--porcelain"]);
    mainRoot = (listed.code === 0 ? parseWorktreeList(listed.stdout)[0]?.path : undefined) ?? commonDir;
  }
  return { mainRoot, repoName: basename(mainRoot).replace(/\.git$/, "") || basename(mainRoot) };
}

export async function gitInfo(git: Git, dir: string): Promise<GitInfo | null> {
  const place = await gitPlace(git, dir);
  if (!place) return null;
  const { branch, head, dirty } = await gitStatus(git, dir);
  return { root: place.root, mainRoot: place.mainRoot, repoName: place.repoName, worktree: place.worktree, branch, head, dirty };
}
