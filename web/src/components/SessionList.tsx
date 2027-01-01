import { useRef } from 'react';
import { Link } from 'react-router-dom';
import type { Session } from '../../../shared/api.ts';
import { sessionByline, sessionFolder, sessionName } from '../../../shared/session-name.ts';
import { useChangeCount } from '../hooks/useChangeCount.ts';
import { useFlip } from '../hooks/useFlip.ts';
import { useFx } from '../hooks/useFx.tsx';
import { useLingering } from '../hooks/useLingering.ts';
import { MOVE_KEYS, keepLink, useReorder } from '../hooks/useReorder.ts';
import { useSessionDisplay } from '../hooks/useSessionDisplay.ts';
import { rememberOrigin } from '../lib/openFrom.ts';
import { saysLimit } from '../lib/clock.ts';
import { displayPath } from '../lib/sessionState.ts';
import { useSessions } from '../stores/sessions.tsx';
import { AgentTag } from './AgentTag.tsx';
import { characterOf } from './characters.ts';
import { InkWipe } from './InkWipe.tsx';
import { LEAVE_MS, worthWipe } from './sessionLook.ts';
import { SessionMarks } from './SessionMarks.tsx';
import { Sprite } from './Sprite.tsx';
import { StatusLight } from './StatusLight.tsx';
import { ViewerCount } from './ViewerCount.tsx';
import { AgentName } from './agents/AgentName.tsx';
import { ClockMark } from './clock/ClockMark.tsx';
import './SessionList.css';

type RowProps = { session: Session; selected: boolean; leaving: boolean; held: boolean; /** it can be put in another place */ movable: boolean };

function Row({ session: s, selected, leaving, held, movable }: RowProps) {
  const { home } = useSessions();
  const { display, look } = useSessionDisplay(s);
  const byline = sessionByline(s);
  const wipes = useChangeCount(look.tone, worthWipe);
  return (
    <li data-flip={s.id} data-session={s.id} className={leaving ? 'is-leaving' : held ? 'is-held' : undefined} aria-hidden={leaving || undefined}>
      <Link onDragStart={keepLink} to={'/sessions/' + s.id} aria-keyshortcuts={movable ? MOVE_KEYS : undefined} className={'slist__item slist__item--' + look.tone + (selected ? ' is-selected' : '')} aria-current={selected ? 'page' : undefined} tabIndex={leaving ? -1 : undefined} onClick={(event) => rememberOrigin(event.currentTarget.getBoundingClientRect())}>
        <InkWipe count={wipes} />
        <Sprite character={characterOf(s.agent)} state={look.sprite} scale={2} paused={look.tone === 'stale'} className="slist__who" />
        <span className="slist__what">
          <span className="slist__row">
            <span className="slist__name" title={sessionName(s)}>
              {sessionName(s)}
            </span>
            <ViewerCount count={s.viewers} />
          </span>
          <span className="slist__row">
            <StatusLight state={look.light} label={display.label} />
            <AgentTag agent={s.agent} fake={s.fake} account={s.account} />
            {s.agentPath && s.agentName && <AgentName path={s.agentPath} name={s.agentName} link={false} />}
          </span>
          {/* what the agent said it needs belongs to its state: right under it */}
          {(look.tone === 'needs' || look.tone === 'turn') && display.detail && !saysLimit(display.detail) && (
            <span className="slist__said" title={display.detail}>
              {display.detail}
            </span>
          )}
          <SessionMarks session={s} />
          {/* the clock and the made-up name share the folder's line: a row is as tall with them as without, and never moves the others */}
          <span className="slist__path mono">
            <ClockMark session={s} className="slist__clock" />
            {byline !== null && <span className="slist__byline">{byline}</span>}
            {displayPath(sessionFolder(s), home)}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Compact list of sessions: the left pane on desktop, the whole Sessions page on a phone. `movable`: the person can put them in order. */
export function SessionList({ sessions, selectedId, movable = false }: { sessions: Session[]; selectedId?: string; movable?: boolean }) {
  const { calm } = useFx();
  const list = useRef<HTMLUListElement>(null);
  const { shown: ordered, held, handlers, spoken } = useReorder(sessions);
  // a deleted session inks out where it stood, then the rows below step up into its place
  const shown = useLingering(ordered, (s) => s.id, LEAVE_MS, !calm);
  useFlip(list, shown.map((e) => e.key).join(' '), !calm, held);
  return (
    <>
      <ul className="slist" ref={list} {...(movable ? handlers : undefined)}>
        {shown.map(({ key, item, leaving }) => (
          <Row key={key} session={item} selected={item.id === selectedId} leaving={leaving} held={item.id === held} movable={movable} />
        ))}
      </ul>
      {movable && (
        <p className="sr-only" role="status">
          {spoken}
        </p>
      )}
    </>
  );
}
