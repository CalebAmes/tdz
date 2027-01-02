// The left column of zen mode: one quiet line per session, and at its foot the usage and the mark that
// says which mode this is and leaves it. In a narrow window only the dots show, and the pointer
// brings out the rest over the terminal (zen.css).
import { useState } from 'react';
import type { MouseEvent, RefObject } from 'react';
import { Link } from 'react-router-dom';
import type { Session } from '../../../../shared/api.ts';
import { sessionFolder, sessionName } from '../../../../shared/session-name.ts';
import { useEndedFold } from '../../hooks/useEndedFold.ts';
import { useNewSessionLink } from '../../hooks/useNewSessionLink.ts';
import { MOVE_KEYS, keepLink, useReorder } from '../../hooks/useReorder.ts';
import { useSessionDisplay } from '../../hooks/useSessionDisplay.ts';
import { useToggleZen } from '../../hooks/useZen.ts';
import { clockLook, clockOf } from '../../lib/clock.ts';
import { displayPath, endedLine, shownEnded } from '../../lib/sessionState.ts';
import { hasCommandKey } from '../../lib/shortcuts.ts';
import { plainWords } from '../../lib/words.ts';
import { useMarkedAccount } from '../../stores/accounts.ts';
import { useSessions } from '../../stores/sessions.tsx';
import { ClockMark } from '../clock/ClockMark.tsx';
import { TmuxSessions } from '../tmux/TmuxSessions.tsx';
import { UsageWidget } from '../usage/UsageWidget.tsx';
import { ZenFold } from './ZenFold.tsx';

/** A click leaves the focus in the terminal. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

function Row({ session: s, selected, held = false, movable = false }: { session: Session; selected: boolean; held?: boolean; /** it can be put in another place */ movable?: boolean }) {
  const { home } = useSessions();
  const { display, look, now } = useSessionDisplay(s);
  const account = useMarkedAccount(s.account);
  const state = plainWords(display.label);
  const clock = clockOf(s);
  const tip = [sessionName(s), [state, display.detail].filter(Boolean).join(' · '), clock && clockLook(clock, now).words, [s.agent === 'custom' ? null : s.agent, account?.name].filter(Boolean).join(' · '), displayPath(sessionFolder(s), home)];
  return (
    <li data-session={s.id} className={held ? 'is-held' : undefined}>
      <Link onDragStart={keepLink} to={'/sessions/' + s.id} className={'zrow zrow--' + look.tone + (selected ? ' is-selected' : '')} aria-current={selected ? 'page' : undefined} aria-keyshortcuts={movable ? MOVE_KEYS : undefined} data-tip={tip.filter(Boolean).join('\n')}>
        <span className="zrow__dot" />
        <span className="zrow__name">{sessionName(s)}</span>
        <span className="sr-only">{state}</span>
        <ClockMark session={s} short className="zrow__clock" />
      </Link>
    </li>
  );
}

/** What there is to know about the row under the pointer, beside the list. A row has it in data-tip: the name, then a line each. Not while a row is `held`. */
function useTip(held: boolean) {
  const [tip, setTip] = useState<{ lines: string[]; left: number; top: number } | null>(null);
  const hide = () => setTip(null);
  if (held && tip) hide();
  const show = (event: { target: EventTarget; currentTarget: HTMLElement }) => {
    const row = (event.target as Element).closest<HTMLElement>('[data-tip]');
    if (!row || held) return;
    setTip({ lines: row.dataset['tip']!.split('\n').filter(Boolean), left: event.currentTarget.getBoundingClientRect().right, top: row.getBoundingClientRect().top });
  };
  return {
    handlers: { onMouseOver: show, onMouseLeave: hide, onMouseDown: hide, onScroll: hide },
    card: tip && (
      <div className="ztip" style={{ left: tip.left, top: Math.min(tip.top, window.innerHeight - 130) }} aria-hidden="true">
        {tip.lines.map((line, i) => (
          <span key={i}>{line}</span>
        ))}
      </div>
    ),
  };
}

export type ZenListProps = { live: Session[]; detached: Session[]; ended: Session[]; selectedId?: string; rowsRef: RefObject<HTMLDivElement | null> };

export function ZenList({ live, detached, ended, selectedId, rowsRef }: ZenListProps) {
  const { link, loaded } = useSessions();
  const openNew = useNewSessionLink();
  const leave = useToggleZen();
  const fold = useEndedFold();
  const endedRows = shownEnded(ended, fold.open, selectedId);
  const { shown, held, handlers: moving, spoken } = useReorder(live);
  const { handlers, card } = useTip(held !== null);
  const lost = link === 'offline' ? 'No connection' : link === 'polling' ? 'Slow connection' : null;
  return (
    <aside className="zside" aria-label="Sessions">
      <div className="zlist">
        <button type="button" className="zlist__new" onMouseDown={keepFocus} onClick={() => openNew()} aria-label="New session" title="New session">
          <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M8 3.5v9M3.5 8h9" />
          </svg>
        </button>
        <div className="zlist__scroll" ref={rowsRef} {...handlers}>
          {live.length > 0 && (
            <ul className="zlist__rows" {...moving}>
              {shown.map((s) => (
                <Row key={s.id} session={s} selected={s.id === selectedId} held={s.id === held} movable />
              ))}
            </ul>
          )}
          {detached.length > 0 && (
            <ul className="zlist__rows">
              {detached.map((s) => (
                <Row key={s.id} session={s} selected={s.id === selectedId} />
              ))}
            </ul>
          )}
          <TmuxSessions shape="lines" />
          {ended.length > 0 && (
            <ZenFold line={endedLine(ended)} open={fold.open} onToggle={fold.toggle}>
              {endedRows.length > 0 && endedRows.map((s) => <Row key={s.id} session={s} selected={s.id === selectedId} />)}
            </ZenFold>
          )}
        </div>
        <p className="sr-only" role="status">
          {spoken}
        </p>
        {/* (at the foot, where it moves no row) */}
        {lost !== null && (loaded || link === 'offline') && (
          <p className={'zlist__lost' + (link === 'offline' ? ' zlist__lost--off' : '')} role="status">
            {lost}
          </p>
        )}
        <UsageWidget />
        <button type="button" className="zmark" onMouseDown={keepFocus} onClick={leave} aria-label="Leave zen mode" aria-keyshortcuts={hasCommandKey() ? 'Meta+.' : undefined}>
          <span className="zmark__sign" lang="ja" aria-hidden="true">
            禅
          </span>
          <span className="zmark__word">zen</span>
          <span className="zmark__tip" aria-hidden="true">
            Leave zen mode{hasCommandKey() && ' (Cmd+.)'}
          </span>
        </button>
      </div>
      {card}
    </aside>
  );
}
