// Keeps the git facts on the session cards (branch, uncommitted changes, worktree or not) fresh:
// every so often each live session's folder is looked at again — one after the other, in the
// background, so that no request ever waits for git and git never runs in parallel with itself.
import type { Session } from "../../../shared/api.ts";

export type GitFacts = Session["git"];

export type GitFactsDeps = {
  /** Asks git; rejects when git cannot say (then what was known stays). */
  facts: (dir: string) => Promise<GitFacts>;
  intervalMs: number;
  /** The folders to look at now: one per live session. */
  live: () => { id: string; dir: string }[];
  /** Called with each answer; the receiver decides whether it is news. */
  found: (id: string, facts: GitFacts, dir: string) => void;
};

/** How long a starting session waits for its first git facts. */
const START_PATIENCE_MS = 400;

export const sameGitFacts = (a: GitFacts, b: GitFacts) =>
  a === b || (a !== null && b !== null && a.branch === b.branch && a.dirty === b.dirty && a.worktree === b.worktree);

export function createGitFacts(deps: GitFactsDeps) {
  let round: Promise<void> | null = null;

  /** Looks at every live session once. A round still going is not started twice. */
  function refresh(): Promise<void> {
    round ??= (async () => {
      for (const { id, dir } of deps.live()) {
        try {
          deps.found(id, await deps.facts(dir), dir);
        } catch {
          // git timed out or is missing: no news
        }
      }
    })().finally(() => {
      round = null;
    });
    return round;
  }

  const timer = setInterval(() => void refresh(), deps.intervalMs);
  timer.unref(); // never the reason the server stays up

  return {
    refresh,
    /**
     * The facts for a session about to start, if git says them quickly: a session's start does not
     * wait for a slow repository. Undefined: not known yet (a refresh will tell).
     */
    soon(dir: string): Promise<GitFacts | undefined> {
      let timer: NodeJS.Timeout | undefined;
      const patience = new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, START_PATIENCE_MS, undefined);
      });
      return Promise.race([deps.facts(dir).catch(() => undefined), patience]).finally(() => clearTimeout(timer));
    },
    close: () => clearInterval(timer),
  };
}
