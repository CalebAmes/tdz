// Git said no: what that means for the person. Refusals we know become a 400 or 409 with a plain
// sentence; anything else is a 500 "git failed" with git's first line — never its whole output.
import type { RunResult } from "../child.ts";
import { ApiFailure, badInput, wrongState } from "../errors.ts";
import { gitReason } from "./run.ts";

const branch = (ref: string) => ref.replace(/^refs\/heads\//, "");

/** In order: the first pattern found in git's reason decides. */
const KNOWN: readonly [RegExp, (match: RegExpExecArray, reason: string) => ApiFailure][] = [
  // Branches are files in folders: "feature" and "feature/login" cannot both exist.
  [/cannot lock ref '[^']*': '([^']+)' exists; cannot create '([^']+)'/, (m) => wrongState(`a branch named ${branch(m[1]!)} already exists, so ${branch(m[2]!)} cannot be created`)],
  [/cannot lock ref '([^']+)': there are still refs under '[^']*'|cannot lock ref '([^']+)': unable to resolve reference/, (m) => wrongState(`other branches' names begin with ${branch(m[1] ?? m[2]!)}/, so it cannot be created`)],
  [/a branch named '([^']+)' already exists/i, (m) => wrongState(`the branch ${m[1]} already exists`)],
  [/'([^']+)' already exists/, (m) => wrongState(`${m[1]} already exists`)],
  [/is already (checked out|used by worktree) at/, (_m, reason) => wrongState(reason)],
  [/contains modified or untracked files/, () => wrongState("it has uncommitted changes or untracked files")],
  [/cannot remove a locked working tree|is locked/, (_m, reason) => wrongState(reason.replace(/;?\s*use '[^']*' to override.*$/s, ""))],
  [/is a main working tree/, () => wrongState("this is the main checkout; TDZ only removes worktrees")],
  [/is not a working tree/, (_m, reason) => badInput(reason)],
  [/invalid reference|not a valid object name|not a valid branch name|is not a commit/, (_m, reason) => badInput(reason)],
];

/** The API failure for a git command that did not succeed. `doing`: what was being done, for the failures nobody foresaw. */
export function gitRefusal(result: RunResult, doing = "git failed"): ApiFailure {
  const reason = gitReason(result);
  if (result.problem === null) {
    for (const [pattern, refusal] of KNOWN) {
      const match = pattern.exec(reason);
      if (match) return refusal(match, reason);
    }
  }
  return new ApiFailure(500, doing, reason);
}
