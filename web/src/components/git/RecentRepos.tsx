// SYSTEM → Worktrees: the git repositories among the folders sessions were started in lately,
// each a way into its worktrees. Nothing is scanned: only the remembered locations are asked about.
import { useEffect, useState } from 'react';
import { useWords } from '../../hooks/useTheme.ts';
import type { GitInfo } from '../../../../shared/api.ts';
import { errorText, getGitInfo, listLocations } from '../../api.ts';
import { useServerLink } from '../../hooks/useServerLink.ts';
import { displayPath } from '../../lib/sessionState.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { Button } from '../Button.tsx';
import { PathText } from '../agents/PathText.tsx';
import { ForkIcon } from './GitMark.tsx';
import { WorktreesDialog } from './WorktreesDialog.tsx';
import './git.css';

/** Only the most recent locations are asked about: each is one git call on the server. */
const MAX_LOCATIONS = 16;

/** The distinct repositories of some folders, in the folders' order (most recently used first). */
async function reposOf(dirs: string[], signal: AbortSignal): Promise<GitInfo[]> {
  const infos = await Promise.all(dirs.map((dir) => getGitInfo(dir, signal).catch(() => null)));
  const repos: GitInfo[] = [];
  for (const info of infos) {
    if (info !== null && !repos.some((r) => r.mainRoot === info.mainRoot)) repos.push(info);
  }
  return repos;
}

export function RecentRepos() {
  const words = useWords();
  const online = useServerLink().status === 'online';
  const { home } = useSessions();
  const [repos, setRepos] = useState<GitInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!online) return;
    const aborter = new AbortController();
    listLocations(aborter.signal)
      .then((locations) => reposOf(locations.filter((l) => l.exists).slice(0, MAX_LOCATIONS).map((l) => l.path), aborter.signal))
      .then((found) => {
        setRepos(found);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!aborter.signal.aborted) setError(errorText(err));
      });
    return () => aborter.abort();
  }, [online]);

  return (
    <>
      <p className="sys__lead dim">
        {`A session can start in a new worktree of its folder's repository (${words('NEW SESSION')}, under the folder). They are made next to the repository, in `}<span className="mono">&lt;repo&gt;.worktrees/</span>, and are never removed by themselves.
      </p>
      {error && <p className="dim">Could not look for repositories — {error}</p>}
      {!error && repos === null && <p className={'dim' + (online ? ' cursor' : '')}>{online ? 'looking' : 'Not known while the server cannot be reached.'}</p>}
      {repos !== null && repos.length === 0 && <p className="dim">None of the folders used lately is in a git repository.</p>}
      {repos !== null && repos.length > 0 && (
        <ul className="repos">
          {repos.map((repo) => (
            <li key={repo.mainRoot} className="repos__row">
              <span className="repos__name">
                <ForkIcon size={14} />
                {repo.repoName}
              </span>
              <PathText path={displayPath(repo.mainRoot, home)} className="repos__path" />
              <Button size="sm" onClick={() => setOpen(repo.mainRoot)} aria-label={'Worktrees of ' + repo.repoName}>
                Worktrees
              </Button>
            </li>
          ))}
        </ul>
      )}
      {open !== null && <WorktreesDialog dir={open} onClose={() => setOpen(null)} />}
    </>
  );
}
