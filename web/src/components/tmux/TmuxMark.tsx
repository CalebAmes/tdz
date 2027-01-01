import type { Session } from '../../../../shared/api.ts';
import { useQuiet } from '../../hooks/useTheme.ts';
import './tmux.css';

/** TMUX and the tmux session's name: this session's terminal is a tmux client. */
export function TmuxMark({ tmux }: { tmux: NonNullable<Session['tmux']> }) {
  const quiet = useQuiet();
  const title =
    tmux.role === 'attach'
      ? 'Attached to the tmux session ' + tmux.name + ': stopping here only detaches'
      : 'Runs inside tmux as ' + tmux.name + ': it can also be reached from any terminal';
  return (
    <span className={'tmuxmark tmuxmark--' + tmux.role} title={title} aria-label={title} role="img">
      {quiet ? 'tmux' : 'TMUX'}
      <span className="tmuxmark__name">{tmux.name}</span>
    </span>
  );
}
