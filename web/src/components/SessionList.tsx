import { useRef } from 'react';
import { Link } from 'react-router-dom';
import type { Session } from '../../../shared/api.ts';
import { sessionByline, sessionFolder, sessionName } from '../../../shared/session-name.ts';
import { useChangeCount } from '../hooks/useChangeCount.ts';
import { useFlip } from '../hooks/useFlip.ts';
import { useFx } from '../hooks/useFx.tsx';
import { useLingering } from '../hooks/useLingering.ts';
import { useSessionDisplay } from '../hooks/useSessionDisplay.ts';
import { rememberOrigin } from '../lib/openFrom.ts';
import { saysLimit } from '../lib/clock.ts';
import { displayPath } from '../lib/sessionState.ts';
import { useSessions } from '../stores/sessions.tsx';
import { AgentTag } from './AgentTag.tsx';
import { characterOf } from './characters.ts';
import { LEAVE_MS, worthWipe } from './sessionLook.ts';
import { SessionMarks } from './SessionMarks.tsx';
import { Sprite } from './Sprite.tsx';
import { StatusLight } from './StatusLight.tsx';
import { ViewerCount } from './ViewerCount.tsx';
import { AgentName } from './agents/AgentName.tsx';
import { ClockMark } from './clock/ClockMark.tsx';
import './SessionList.css';

function Row({ session: s, selected, leaving }: { session: Session; selected: boolean; leaving: boolean }) {
  const { home } = useSessions();
  const { display, look } = useSessionDisplay(s);
  const byline = sessionByline(s);
  const wipes = useChangeCount(look.tone, worthWipe);
  return (
    <li data-flip={s.id} className={leaving ? 'is-leaving' : undefined} aria-hidden={leaving || undefined}>
      <Link to={'/sessions/' + s.id} className={'slist__item slist__item--' + look.tone + (selected ? ' is-selected' : '')} aria-current={selected ? 'page' : undefined} tabIndex={leaving ? -1 : undefined} onClick={(event) => rememberOrigin(event.currentTarget.getBoundingClientRect())}>
        {wipes > 0 && <span key={wipes} className="inkwipe" aria-hidden="true" />}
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

/** Compact list of sessions: the left pane on desktop, the whole Sessions page on a phone. */
export function SessionList({ sessions, selectedId }: { sessions: Session[]; selectedId?: string }) {
  const { calm } = useFx();
  const list = useRef<HTMLUListElement>(null);
  // a deleted session inks out where it stood, then the rows below step up into its place
  const shown = useLingering(sessions, (s) => s.id, LEAVE_MS, !calm);
  useFlip(list, shown.map((e) => e.key).join(' '), !calm);
  return (
    <ul className="slist" ref={list}>
      {shown.map(({ key, item, leaving }) => (
        <Row key={key} session={item} selected={item.id === selectedId} leaving={leaving} />
      ))}
    </ul>
  );
}
