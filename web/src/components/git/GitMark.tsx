import type { Session } from '../../../../shared/api.ts';
import { branchLabel, gitMarkTitle } from '../../lib/git.ts';
import { useQuiet } from '../../hooks/useTheme.ts';
import './git.css';

/** A branching line: the mark in front of every branch name. */
export function ForkIcon({ size = 12 }: { size?: number }) {
  return (
    <svg className="fork" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="square" aria-hidden="true">
      <path d="M4 5.5v5M12 5.5v1c0 1.7-1.3 2.5-3 2.5H6.5c-1.4 0-2.5.6-2.5 2" />
      <rect x="2.5" y="2" width="3" height="3" />
      <rect x="10.5" y="2" width="3" height="3" />
      <rect x="2.5" y="11" width="3" height="3" />
    </svg>
  );
}

/**
 * A session's checkout in a few characters: the branch behind a fork mark, a dot when there
 * are uncommitted changes, WT when the folder is a worktree of its own. A long branch name is
 * cut; the whole of it is in the tooltip.
 */
export function GitMark({ git }: { git: NonNullable<Session['git']> }) {
  const title = gitMarkTitle(git);
  const quiet = useQuiet();
  return (
    <span className={'gitmark' + (git.dirty ? ' gitmark--dirty' : '')} title={title} aria-label={title} role="img">
      <ForkIcon />
      <span className="gitmark__branch">{branchLabel(git.branch)}</span>
      {git.dirty && <span className="gitmark__dot" />}
      {git.worktree && <span className="gitmark__wt">{quiet ? 'worktree' : 'WT'}</span>}
    </span>
  );
}
