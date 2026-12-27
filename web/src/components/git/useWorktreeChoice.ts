// "Work in a new worktree": the choice as the New Session sheet and the agent start dialog
// hold it — on or off, the new branch's name, what it starts from — for whatever folder is
// typed at the moment. The drawing is WorktreeChoice.tsx.
import { useEffect, useState } from 'react';
import type { CreateSessionInput, GitInfo } from '../../../../shared/api.ts';
import { listBranches } from '../../api.ts';
import type { BranchList } from '../../api.ts';
import { branchClash, branchNameProblem, suggestBranch } from '../../lib/git.ts';
import { useGitInfo } from './useGitInfo.ts';

export type WorktreeChoice = {
  /** The checkout the folder is in; null when it is in none (or that is not known yet): then there is nothing to choose. */
  info: GitInfo | null;
  on: boolean;
  setOn: (on: boolean) => void;
  /** The new branch's name: a suggestion until the person types one. */
  branch: string;
  setBranch: (branch: string) => void;
  /** The branch to start from; "" = where the checkout is now. */
  base: string;
  setBase: (base: string) => void;
  /** The repository's branches, once asked for (only while the choice is on). */
  branches: BranchList | null;
  /** Why a launch has to wait (the name is not one git takes, or is taken); null when nothing is wrong or the choice is off. */
  problem: string | null;
  /** What goes into CreateSessionInput.worktree; undefined when off or not in a repository. */
  input: CreateSessionInput['worktree'];
  /** Counts the calls of `reveal`: the row opens and comes into view each time it grows. */
  revealed: number;
  /** Asks the row to show itself: the server refused what was chosen here. */
  reveal: () => void;
};

/**
 * `dir`: the folder as typed ("~/code/x"), or null while it is not known to exist.
 * `who`: the profile or agent that will work there, for the suggested branch name.
 */
export function useWorktreeChoice(dir: string | null, who: string): WorktreeChoice {
  const info = useGitInfo(dir);
  const [on, setOn] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [base, setBase] = useState('');
  const [branches, setBranches] = useState<{ of: string; list: BranchList } | null>(null);
  const [revealed, setRevealed] = useState(0);

  // The branches are only needed once the choice is on: for the "from" list, and to keep the
  // suggestion off names that exist.
  const repo = info?.mainRoot ?? null;
  const wanted = on && dir !== null && repo !== null;
  useEffect(() => {
    if (!wanted || dir === null) return;
    const aborter = new AbortController();
    listBranches(dir, aborter.signal)
      .then((list) => setBranches({ of: repo ?? '', list }))
      .catch(() => {
        // without the list the base stays "where it is now", and the server still checks the name
      });
    return () => aborter.abort();
    // (asked once per repository, not per sub-folder typed inside it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, repo]);

  const known = branches !== null && branches.of === repo ? branches.list : null;
  // another repository has other branches: a base picked for the last one means nothing here
  useEffect(() => setBase(''), [repo]);

  const branch = typed ?? suggestBranch(who, new Date(), known?.branches ?? []);
  let problem: string | null = null;
  if (on && info !== null) {
    problem = branchNameProblem(branch) ?? branchClash(branch, known?.branches ?? []);
  }

  return {
    info,
    on,
    setOn,
    branch,
    setBranch: setTyped,
    base,
    setBase,
    branches: known,
    problem,
    input: on && info !== null ? { branch, ...(base !== '' ? { base } : {}) } : undefined,
    revealed,
    reveal: () => setRevealed((n) => n + 1),
  };
}
