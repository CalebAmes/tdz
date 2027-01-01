// SYSTEM → tmux: the switch for starting TDZ's new sessions inside tmux (on unless it was turned
// off), which tmux the server found (or why it has none: then sessions run without it, and the
// switch says so), and how to reach such a session from a terminal.
import { useWords } from '../../hooks/useTheme.ts';
import { useServerLink } from '../../hooks/useServerLink.ts';
import { tmuxStatusLine } from '../../lib/tmux.ts';
import { ServerSwitch } from '../ServerSwitch.tsx';
import { useTmux } from './useTmux.ts';
import './tmux.css';

export function TmuxSettings() {
  const words = useWords();
  const online = useServerLink().status === 'online';
  const { overview, error } = useTmux();
  const status = overview?.status ?? null;
  const missing = status !== null && !status.available;
  return (
    <>
      <div className="accent-steel">
        <ServerSwitch
          label="Start new sessions in tmux"
          hint="Each new session runs inside a tmux session of its own (tdz-…): it can also be reached from any terminal on this machine, and keeps running even without TDZ. Sessions that are already running are not changed."
          read={(s) => s.tmux && !missing}
          write={(tmux) => ({ tmux })}
          unavailable={missing ? 'tmux was not found, so sessions run without it.' : null}
        />
      </div>
      <p className={'sys__note mono' + (missing ? ' tmuxline--missing' : '')}>
        {status ? tmuxStatusLine(status) : error ? 'tmux: ' + error : online ? 'tmux: looking…' : 'tmux: no signal'}
        {status?.available && overview && ' · ' + overview.sessions.length + (overview.sessions.length === 1 ? ' session' : ' sessions') + ' now'}
      </p>
      {status?.available && (
        <p className="sys__note mono">
          {`from a terminal: tmux attach -t tdz-<id> — the exact command is in the session's ⋯ menu, to copy · tmux's own sessions are listed under ${words('SESSIONS')} and on the ${words('ZONE')}`}
        </p>
      )}
    </>
  );
}
