import { useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Session } from '../../../shared/api.ts';
import { sessionByline, sessionFolder, sessionLabel, sessionName } from '../../../shared/session-name.ts';
import type { NamedSession } from '../../../shared/session-name.ts';
import { useChangeCount } from '../hooks/useChangeCount.ts';
import { useSessionActions } from '../hooks/useSessionActions.ts';
import { useSessionDisplay } from '../hooks/useSessionDisplay.ts';
import { rememberOrigin } from '../lib/openFrom.ts';
import { saysLimit } from '../lib/clock.ts';
import { displayPath, isTmuxDetached, runSeconds } from '../lib/sessionState.ts';
import { stopOnlyDetaches } from '../lib/tmux.ts';
import { useSessions } from '../stores/sessions.tsx';
import { useQuiet, useWords } from '../hooks/useTheme.ts';
import { formatDuration } from '../format.ts';
import { AgentTag } from './AgentTag.tsx';
import { characterOf } from './characters.ts';
import { worthWipe } from './sessionLook.ts';
import { Button } from './Button.tsx';
import { InkWipe } from './InkWipe.tsx';
import { SessionMarks } from './SessionMarks.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { Sprite } from './Sprite.tsx';
import { StatusLight } from './StatusLight.tsx';
import { StopButton, stopWords } from './StopButton.tsx';
import { ViewerCount } from './ViewerCount.tsx';
import { AgentName } from './agents/AgentName.tsx';
import { ClockMark } from './clock/ClockMark.tsx';
import './SessionCard.css';

export type SessionCardProps = {
  session: Session;
  /** position in the list, for the staggered entrance */
  index?: number;
  /** style-guide sample: looks real, but the buttons do nothing */
  sample?: boolean;
  /** The session is gone; the card is only still drawn to leave (see useLingering). */
  leaving?: boolean;
};

/** One session on the dashboard: who it is, what state it is in, and what you can do about it. */
export function SessionCard({ session: s, index = 0, sample = false, leaving = false }: SessionCardProps) {
  const { home } = useSessions();
  const { display, look, now } = useSessionDisplay(s);
  const actions = useSessionActions();
  const navigate = useNavigate();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [restarting, setRestarting] = useState(false);
  /** Everything it is called, for the labels of its buttons. */
  const label = sessionLabel(s);
  const byline = sessionByline(s);
  const folder = sessionFolder(s);
  const wipes = useChangeCount(look.tone, worthWipe);
  // what the agent itself said it needs is a sentence, not a word beside the light: it gets a line of its own
  const saidByAgent = look.tone === 'needs' || look.tone === 'turn';
  // TDZ has no terminal on it, but it runs on in tmux (and may well be saying that it needs the person)
  const detached = isTmuxDetached(s);

  // it comes in once: moving the card among the others would play that again
  const [arrived, setArrived] = useState(false);

  const card = useRef<HTMLElement>(null);
  const words = useWords();
  const open = () => {
    // the terminal unfolds from this card (SessionView)
    if (card.current) rememberOrigin(card.current.getBoundingClientRect());
    navigate('/sessions/' + s.id);
  };
  async function restart() {
    setRestarting(true);
    const fresh = await actions.restart(s.id);
    setRestarting(false);
    if (fresh) navigate('/sessions/' + fresh.id);
  }

  return (
    <article
      className={'scard scard--' + look.tone + (arrived ? '' : ' rise') + (leaving ? ' is-leaving' : '')}
      style={{ '--i': index } as CSSProperties}
      aria-label={label}
      aria-hidden={leaving || undefined}
      onAnimationEnd={(event) => event.animationName === 'rise' && setArrived(true)}
      data-flip={s.id}
      ref={card}
    >
      <InkWipe count={wipes} />
      <div className="scard__top">
        <div className="scard__stage">
          <Sprite character={characterOf(s.agent)} state={look.sprite} scale={3} paused={look.tone === 'stale'} />
        </div>
        <div className="scard__id">
          <div className="scard__status">
            <StatusLight state={look.light} label={display.label} />
            {display.detail && !saidByAgent && <span className="scard__detail">{display.detail}</span>}
            <ViewerCount count={s.viewers} />
          </div>
          {saidByAgent && display.detail && !saysLimit(display.detail) && (
            <p className="scard__said" title={display.detail}>
              {display.detail}
            </p>
          )}
          <h3 className="scard__name" title={sessionName(s)}>
            {sessionName(s)}
          </h3>
          <div className="scard__meta mono">
            <AgentTag agent={s.agent} fake={s.fake} account={s.account} />
            {/* where it runs: the agent's name, then as much of the folder as there is room for */}
            <span className="scard__where">
              {s.agentPath && s.agentName && <AgentName path={s.agentPath} name={s.agentName} link={!sample} />}
              {/* (called by its title, the made-up name comes before the folder: on the line that is there anyway, so the card keeps its height) */}
              <span className="scard__path" title={byline === null ? folder : byline + ' in ' + folder}>
                <span className="scard__path-text">
                  {byline !== null && <span className="scard__byline">{byline}</span>}
                  {displayPath(folder, home)}
                </span>
              </span>
            </span>
          </div>
          {/* its branch, and TMUX when the terminal is a tmux client: only on the cards that have either */}
          <SessionMarks session={s} className="scard__marks" />
        </div>
      </div>

      <div className="scard__line mono" title={s.lastLine}>
        <span className="scard__prompt" aria-hidden="true">
          {'>'}
        </span>
        <span className={'scard__text' + (look.tone === 'busy' || look.tone === 'needs' ? ' cursor' : '')}>{s.lastLine || '\u00a0'}</span>
        {/* (on this line, which every card has: the card keeps its height) */}
        <ClockMark session={s} className="scard__clock" />
      </div>

      <div className="scard__foot">
        <div className="scard__up mono">
          <span className="scard__up-label">{words(display.alive ? 'UP' : 'RAN')}</span>
          <span className="scard__up-value">{s.status === 'lost' ? '--:--:--' : formatDuration(runSeconds(s, now))}</span>
        </div>
        <div className="scard__actions">
          {display.alive ? (
            <>
              {sample ? (
                <Button size="sm" variant="danger" disabled>
                  {stopWords(stopOnlyDetaches(s)).verb}
                </Button>
              ) : (
                <StopButton sessionId={s.id} sessionName={label} detaches={stopOnlyDetaches(s)} confirm />
              )}
              <Button size="sm" variant="primary" onClick={open} disabled={sample} aria-label={'Attach to ' + label}>
                Attach
              </Button>
            </>
          ) : detached ? (
            // Nothing ended. First what brings it back: the same call attaches a new terminal to
            // what is still running in tmux. Forgetting it comes last, and says what it does not do.
            <>
              <Button size="sm" variant="primary" onClick={() => void restart()} disabled={sample} busy={restarting} aria-label={'Attach to ' + label + ' again'}>
                Re-attach
              </Button>
              <Button size="sm" variant="ghost" onClick={open} disabled={sample} title="Look at what it showed last" aria-label={'View what ' + label + ' showed last'}>
                View
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(true)} disabled={sample} aria-label={'Delete ' + label}>
                Delete
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="danger" onClick={() => setConfirmingDelete(true)} disabled={sample} aria-label={'Delete ' + label}>
                Delete
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void restart()} disabled={sample} busy={restarting} aria-label={'Restart ' + label}>
                Restart
              </Button>
              <Button size="sm" variant="ghost" onClick={open} disabled={sample} title="Look at the final screen" aria-label={'View the final screen of ' + label}>
                View
              </Button>
            </>
          )}
        </div>
      </div>

      {confirmingDelete && (
        <ConfirmDialog
          title="Delete session"
          confirmLabel="Delete"
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setConfirmingDelete(false);
            void actions.remove(s.id);
          }}
        >
          <DeleteWarning session={s} tmuxName={detached ? s.tmux?.name : undefined} />
        </ConfirmDialog>
      )}
    </article>
  );
}

/**
 * The text of the delete confirmation; shared with the terminal view. `tmuxName`: the session is
 * only detached — what runs in it goes on in that tmux session, and deleting does not end it.
 */
export function DeleteWarning({ session, tmuxName }: { session: NamedSession; tmuxName?: string }) {
  const quiet = useQuiet();
  const byline = sessionByline(session);
  const name = (
    <>
      <strong className="mono">{sessionName(session)}</strong>
      {byline !== null && <span className="dim"> ({byline})</span>}
    </>
  );
  if (tmuxName !== undefined) {
    return (
      <>
        <p>
          {name} is still running in tmux — deleting only forgets it here: its card and its saved output go, what runs in it does not stop.
        </p>
        <p>
          {`It stays in the ${quiet ? 'tmux' : 'TMUX'} list as `}<strong className="mono">{tmuxName}</strong>, where it can be attached to again, or ended. This cannot be undone.
        </p>
      </>
    );
  }
  return (
    <p>
      Remove {name} and its saved output? The folder it ran in is not touched. This cannot be undone.
    </p>
  );
}
