import type { Session } from '../../../shared/api.ts';
import { truncateMiddle } from '../lib/agents.ts';
import { displayPath } from '../lib/sessionState.ts';
import { useSessions } from '../stores/sessions.tsx';
import { GitMark } from './git/GitMark.tsx';
import { TmuxMark } from './tmux/TmuxMark.tsx';
import './SessionMarks.css';

/** How much of a project's folder a mark shows; the whole of it is in the tooltip. */
const PROJECT_MAX = 34;

/** "on ~/code/neon-market": the folder an agent was told to work in, which is not the folder it started in. */
function ProjectMark({ project }: { project: string }) {
  const { home } = useSessions();
  const shown = displayPath(project, home);
  return (
    <span className="projmark" title={'Told to work in ' + shown}>
      on <span className="projmark__path">{truncateMiddle(shown, PROJECT_MAX)}</span>
    </span>
  );
}

/**
 * Where a session works, as small marks for its card, row and header: the project an agent was
 * started on, the git branch there (with a dot for uncommitted changes and WT for a worktree),
 * and TMUX when its terminal is a tmux client. Nothing at all for a session that has none.
 */
export function SessionMarks({ session, className }: { session: Pick<Session, 'project' | 'git' | 'tmux'>; className?: string }) {
  if (!session.project && session.git === null && session.tmux === null) return null;
  return (
    <span className={'smarks' + (session.project ? '' : ' smarks--line') + (className ? ' ' + className : '')}>
      {session.project && <ProjectMark project={session.project} />}
      {session.git && <GitMark git={session.git} />}
      {session.tmux && <TmuxMark tmux={session.tmux} />}
    </span>
  );
}
