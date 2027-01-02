import { Suspense, lazy, useEffect, useMemo, useRef } from 'react';
import { Link, matchPath, useNavigate, useParams } from 'react-router-dom';
import { useEndedFold } from '../hooks/useEndedFold.ts';
import { useIsDesktop } from '../hooks/useMediaQuery.ts';
import { useNewSessionLink } from '../hooks/useNewSessionLink.ts';
import { useLockedPage, useVisualViewportVars } from '../hooks/useVisualViewport.ts';
import { useZen } from '../hooks/useZen.ts';
import { groupSessions, shownEnded, sortSessions } from '../lib/sessionState.ts';
import { stepSession } from '../lib/sessionWalk.ts';
import type { Walk } from '../lib/sessionWalk.ts';
import { arrowsTaken, hasCommandKey, useCommandKey } from '../lib/shortcuts.ts';
import { useSessions } from '../stores/sessions.tsx';
import { Button } from '../components/Button.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { EndedFold } from '../components/EndedFold.tsx';
import { LinkNotice } from '../components/LinkNotice.tsx';
import { Misprint } from '../components/Misprint.tsx';
import { SessionList } from '../components/SessionList.tsx';
import { TmuxSessions } from '../components/tmux/TmuxSessions.tsx';
import { ZenList } from '../components/zen/ZenList.tsx';
import './Sessions.css';

// The terminal (xterm.js) is most of the app's code, and only this view needs it: load it on demand.
const SessionView = lazy(() => import('../components/terminal/SessionView.tsx').then((m) => ({ default: m.SessionView })));
const loadingTerminal = (
  <div className="spage__loading skeleton" role="status">
    <span className="mono dim cursor">loading terminal</span>
  </div>
);

function NewSessionButton({ short }: { /** the compact form for the list header */ short?: boolean }) {
  const openNew = useNewSessionLink();
  return (
    <Button variant="primary" size={short ? 'sm' : 'md'} onClick={() => openNew()} aria-label="New session">
      {short ? '+ New' : '+ New session'}
    </Button>
  );
}

/** What the list shows when there is nothing to list. */
function NoSessions() {
  const { loaded, link } = useSessions();
  if (!loaded && link === 'offline') return <p className="spage__nosignal dim">No signal from the server.</p>;
  if (!loaded) {
    return (
      <div className="spage__skeletons" role="status" aria-label="Reading the session list">
        <div className="skeleton" />
        <div className="skeleton" />
        <div className="skeleton" />
      </div>
    );
  }
  return (
    <EmptyState title="No sessions yet" jp="セッションなし" size="slim">
      Start an agent in a folder and it is listed here.
    </EmptyState>
  );
}

/**
 * /sessions and /sessions/:id.
 * Desktop: the list on the left, the selected session's terminal on the right.
 * Phone: /sessions is the list; /sessions/:id is the terminal on the whole screen.
 * Zen mode: the same two panes at any width, with a list of its own. The terminal keeps its place in
 * the page, so switching to zen mode and back does not touch it.
 */
export function Sessions({ dialogOpen = false }: { /** the new-session dialog is open over this page */ dialogOpen?: boolean }) {
  const { id } = useParams();
  const zen = useZen();
  const desktop = useIsDesktop() || zen;
  const navigate = useNavigate();
  const { sessions, loaded, link } = useSessions();
  const sorted = useMemo(() => sortSessions(sessions), [sessions]);
  const { live, detached, ended } = groupSessions(sorted);
  const fold = useEndedFold();
  const endedRows = shownEnded(ended, fold.open, id);
  useVisualViewportVars(!desktop && id !== undefined);
  useLockedPage(!desktop && id !== undefined);

  // Desktop, arriving on the page with nothing chosen: open the most recent live session.
  // Once, on arrival only. A session that appears later is not opened by itself: attaching
  // resizes its terminal, and an idle window must not do that to a session someone just
  // started on their phone. And not while the new-session dialog is open over this page
  // (/sessions/new opened directly): navigating away would close it.
  const arrivalHandled = useRef(false);
  const firstId = sorted[0] && (sorted[0].status === 'running' || sorted[0].status === 'starting') ? sorted[0].id : null;
  useEffect(() => {
    if (id !== undefined) arrivalHandled.current = true;
    if (arrivalHandled.current || dialogOpen || !desktop || !loaded) return;
    arrivalHandled.current = true;
    if (firstId) navigate('/sessions/' + firstId, { replace: true });
  }, [id, dialogOpen, desktop, loaded, firstId, navigate]);

  // Desktop: Cmd+Down and Cmd+Up open the next and the previous live session (SessionView gives
  // the new terminal the focus). Once per press: every switch attaches a terminal.
  const walk = useRef<Walk | null>(null);
  function openNeighbor(step: 1 | -1) {
    // from the address, not `id`: quick presses come before this page is drawn with the new one
    const current = matchPath('/sessions/:id', window.location.pathname)?.params.id;
    walk.current = stepSession(live.map((s) => s.id), current, step, walk.current, Date.now());
    if (walk.current) navigate('/sessions/' + walk.current.at);
  }
  useCommandKey('arrowdown', desktop ? () => openNeighbor(1) : null, arrowsTaken);
  useCommandKey('arrowup', desktop ? () => openNeighbor(-1) : null, arrowsTaken);

  // the row of the session that was just opened may be outside the part of the list on screen
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rows.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  }, [id]);

  // The phone's back arrow really goes back when the page before this one is part of the app
  // (dashboard → ATTACH → back returns to the dashboard). The router numbers the entries it
  // creates in history.state.idx; 0 means this page was opened directly, so there is nothing
  // of ours to go back to and the list takes this entry's place.
  function goBack() {
    const inAppEntriesBefore = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (inAppEntriesBefore > 0) navigate(-1);
    else navigate('/sessions', { replace: true });
  }

  if (!desktop && id) {
    return (
      <div className="spage spage--solo">
        <Suspense fallback={loadingTerminal}>
          <SessionView key={id} sessionId={id} listPath="/sessions" onBack={goBack} />
        </Suspense>
      </div>
    );
  }

  const list = (
    <>
      <header className="spage__head">
        <h1 className="spage__title">
          <Misprint text="Sessions" />
        </h1>
        <span className="page-head__jp jp">セッション</span>
        {desktop && live.length > 1 && hasCommandKey() && (
          <kbd className="spage__keys mono" title="Previous and next session">
            ⌘↑ ⌘↓
          </kbd>
        )}
        <NewSessionButton short />
      </header>
      <LinkNotice />
      {/* one scrolling column (desktop): the live sessions and those that run on in tmux, the machine's tmux sessions
          (absent without tmux, or without any), then the ended sessions, folded to a line */}
      <div className="spage__rows" ref={rows}>
        {sorted.length === 0 && <NoSessions />}
        {live.length > 0 && <SessionList sessions={live} selectedId={id} movable />}
        {detached.length > 0 && <SessionList sessions={detached} selectedId={id} />}
        <TmuxSessions shape="rows" />
        {ended.length > 0 && (
          <EndedFold ended={ended} open={fold.open} onToggle={fold.toggle}>
            {/* (the key: rows that are folded away go at once, they do not leave like deleted ones) */}
            {endedRows.length > 0 && <SessionList key={fold.open ? 'all' : id} sessions={endedRows} selectedId={id} />}
          </EndedFold>
        )}
      </div>
    </>
  );

  if (!desktop) return <div className="spage spage--list">{list}</div>;

  return (
    <div className="spage spage--panes">
      {zen ? <ZenList live={live} detached={detached} ended={ended} selectedId={id} rowsRef={rows} /> : <aside className="spage__list">{list}</aside>}
      <div className="spage__main">
        {id ? (
          <Suspense fallback={loadingTerminal}>
            <SessionView key={id} sessionId={id} listPath="/sessions" />
          </Suspense>
        ) : !loaded && link === 'offline' ? (
          <EmptyState className="spage__hint" title="No signal" jp="信号なし" state="waiting">
            The TDZ server is not answering. The list fills in by itself when it does.
          </EmptyState>
        ) : (
          <EmptyState
            className="spage__hint"
            title={loaded && sorted.length === 0 ? 'Nothing running' : 'Pick a session'}
            jp={loaded && sorted.length === 0 ? '待機中' : undefined}
            action={
              <>
                <NewSessionButton />
                {!zen && (
                  <Link to="/" className="spage__hint-link">
                    back to the Zone
                  </Link>
                )}
              </>
            }
          >
            {sorted.length === 0 ? 'Start an agent in a folder and its terminal opens here.' : 'Choose one on the left to see its final screen, or start a new one.'}
          </EmptyState>
        )}
      </div>
    </div>
  );
}
