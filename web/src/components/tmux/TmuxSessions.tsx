// "TMUX": the tmux sessions on the server's machine, between TDZ's live sessions and its ended
// ones — in the left list of the Sessions page (rows) and on the Zone (cards; rows on a phone).
// ATTACH opens one in a TDZ terminal (a tmux client); one that is a TDZ session already opens
// that session. END ends the tmux session itself, after a question. The heading folds the
// section away (remembered on this device). In zen mode it is one faint line that opens to plain
// names, without END. The whole section is absent while the machine has
// no tmux or no tmux session: it is an extra, and the SYSTEM page is where its absence is explained.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { attachTmux, errorText, killTmux } from '../../api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { useDevicePref, writeDevicePref } from '../../lib/devicePrefs.ts';
import { tmuxView } from '../../lib/tmux.ts';
import type { TmuxRow } from '../../lib/tmux.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { Button } from '../Button.tsx';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { useToast } from '../Toaster.tsx';
import { estimateTerminalSize } from '../terminal/estimate.ts';
import { ZenFold } from '../zen/ZenFold.tsx';
import { useTmux } from './useTmux.ts';
import './tmux.css';

/** A terminal split into panes: the mark of a tmux session, where a TDZ session has its character. */
function PanesIcon({ size = 20 }: { size?: number }) {
  return (
    <svg className="panes" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" aria-hidden="true">
      <path d="M3 4h18v16H3zM12 4v16M12 12h9" />
    </svg>
  );
}

export type TmuxSessionsProps = {
  /** 'rows': the compact list beside a terminal; 'cards': the group on the Zone; 'lines': a name each, for zen mode. */
  shape: 'rows' | 'cards' | 'lines';
};

export function TmuxSessions({ shape }: TmuxSessionsProps) {
  const { overview, refresh } = useTmux();
  const { home, upsert, sessions } = useSessions();
  const folded = useDevicePref('tdz.tmux.folded') === '1';
  const [linesOpen, setLinesOpen] = useState(false);
  const navigate = useNavigate();
  const notify = useToast();
  const now = useNow(15_000);
  const [attaching, setAttaching] = useState<string | null>(null);
  const [ending, setEnding] = useState<TmuxRow | null>(null);
  const [showMirrored, setShowMirrored] = useState(false);

  if (overview === null || !overview.status.available || overview.sessions.length === 0) return null;
  const { rows, mirrored } = tmuxView(overview.sessions, now, home, sessions);
  const shown = showMirrored ? [...rows, ...mirrored] : rows;

  async function open(row: TmuxRow) {
    // it is a TDZ session already (attached to, or one TDZ started inside tmux): that session, not a second one.
    // Unless TDZ is detached from it: then the row attaches — the server brings that same session
    // back, and its page (also when it is the one on screen already) gets a live terminal again.
    if (row.opens !== null && !row.detached) {
      navigate('/sessions/' + row.opens);
      return;
    }
    setAttaching(row.session.name);
    try {
      const session = await attachTmux(row.session.name, estimateTerminalSize() ?? {});
      upsert(session);
      refresh();
      navigate('/sessions/' + session.id);
    } catch (err) {
      notify('Could not attach to ' + row.name + ' — ' + errorText(err));
    }
    setAttaching(null);
  }

  async function end(row: TmuxRow) {
    setEnding(null);
    try {
      await killTmux(row.session.name);
    } catch (err) {
      notify('Could not end ' + row.name + ' — ' + errorText(err));
    }
    refresh();
  }

  if (shape === 'lines') {
    if (rows.length === 0) return null;
    return (
      <ZenFold line={rows.length + ' in tmux'} open={linesOpen} onToggle={() => setLinesOpen(!linesOpen)}>
        {linesOpen && rows.map((row) => (
          <li key={row.session.name}>
            <button type="button" className="zrow zrow--off" onClick={() => void open(row)} disabled={attaching === row.session.name} data-tip={[row.name, row.activity, row.command, row.where].filter(Boolean).join('\n')}>
              <span className="zrow__dot" />
              <span className="zrow__name">{row.name}</span>
            </button>
          </li>
        ))}
      </ZenFold>
    );
  }

  return (
    <section className={'tmx tmx--' + shape} aria-label="tmux sessions">
      <h2 className="tmx__head">
        <button type="button" className="section-title tmx__title" aria-expanded={!folded} onClick={() => writeDevicePref('tdz.tmux.folded', folded ? null : '1')}>
          <span>tmux</span>
          <span className="jp">ティーマックス</span>
          <span className="tag tag--dim">{overview.sessions.length}</span>
          <svg className="tmx__fold" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </h2>
      {!folded && shown.length > 0 && (
        <ul className="tmx__list">
          {shown.map((row) => (
            <TmuxItem key={row.session.name} row={row} shape={shape} busy={attaching === row.session.name} onOpen={() => void open(row)} onEnd={() => setEnding(row)} />
          ))}
        </ul>
      )}
      {!folded && mirrored.length > 0 && (
        <button type="button" className="tmx__more mono" aria-expanded={showMirrored} onClick={() => setShowMirrored(!showMirrored)}>
          {showMirrored ? 'hide' : '+ ' + mirrored.length} {mirrored.length === 1 ? "TDZ session's own tmux session" : "TDZ sessions' own tmux sessions"}
        </button>
      )}

      {ending && (
        <ConfirmDialog title="End tmux session" confirmLabel="End it" onCancel={() => setEnding(null)} onConfirm={() => void end(ending)}>
          <p>
            End <strong className="mono">{ending.name}</strong>
            {ending.byline && <span className="dim"> ({ending.byline})</span>}? This ends the tmux session and everything running in it
            {ending.session.windows > 1 ? ' (' + ending.windows + ')' : ''}
            {ending.session.command ? ', now ' + ending.session.command : ''}. It cannot be undone.
          </p>
          {ending.session.clients > 0 && <p>{ending.clients} attached to it will be cut off.</p>}
        </ConfirmDialog>
      )}
    </section>
  );
}

type ItemProps = { row: TmuxRow; shape: 'rows' | 'cards'; busy: boolean; onOpen: () => void; onEnd: () => void };

function TmuxItem({ row, shape, busy, onOpen, onEnd }: ItemProps) {
  const { session } = row;
  const opens = row.opens !== null && !row.detached;
  const verb = opens ? 'Open' : row.detached ? 'Re-attach' : 'Attach';
  const does = verb + (opens ? ' the TDZ session ' : ' to the tmux session ') + row.name + (row.byline ? ' (' + row.byline + ')' : '');
  // (what else it is called is on the line that is there anyway: the row keeps its height)
  const facts = [row.byline, row.windows, row.clients, row.activity].filter(Boolean).join(' · ');
  const what = (
    <>
      <span className="tmx__line">
        <span className="tmx__name" title={row.name}>
          {row.name}
        </span>
        {/* (called like its TDZ session, its tdz-… name is on the line below, and the title gets the room) */}
        {session.byTdz && !row.byline && (
          <span className="tag tag--dim" title="Started by TDZ">
            TDZ
          </span>
        )}
        {opens && (
          <span className="tag accent-jade" title="It is open as a TDZ session">
            open
          </span>
        )}
        {row.detached && (
          <span className="tag tag--dim" title="TDZ has no terminal on it right now; it runs on in tmux">
            detached
          </span>
        )}
      </span>
      <span className="tmx__facts mono" title={row.byline ? facts : undefined}>
        {facts}
      </span>
      <span className="tmx__where mono" title={session.cwd}>
        <span className="tmx__cwd">{row.where}</span>
        {row.command && <span className="tmx__cmd">$ {row.command}</span>}
      </span>
    </>
  );

  if (shape === 'rows') {
    // the row is the way in, as a session's row is; ending it is the small button at its end
    return (
      <li className="tmx__item">
        <button type="button" className="tmx__open" onClick={onOpen} disabled={busy} aria-busy={busy || undefined} aria-label={does}>
          <PanesIcon />
          <span className="tmx__what">{what}</span>
        </button>
        <button type="button" className="tmx__end" onClick={onEnd} aria-label={'End the tmux session ' + row.name + (row.byline ? ' (' + row.byline + ')' : '')} title="End this tmux session and everything running in it">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </li>
    );
  }
  return (
    <li className="tmx__item">
      <div className="tmx__body">
        <PanesIcon size={28} />
        <span className="tmx__what">{what}</span>
      </div>
      <div className="tmx__actions">
        <Button size="sm" variant="danger" onClick={onEnd} aria-label={'End the tmux session ' + row.name + (row.byline ? ' (' + row.byline + ')' : '')} title="End this tmux session and everything running in it">
          End
        </Button>
        <Button size="sm" variant="primary" onClick={onOpen} busy={busy} aria-label={does}>
          {verb}
        </Button>
      </div>
    </li>
  );
}
