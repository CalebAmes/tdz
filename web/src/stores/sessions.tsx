// The live list of sessions, shared by the whole app.
// It is fed by the /ws/events socket (the server pushes the full list whenever anything
// changes). While that socket is down the list is refreshed over plain HTTP instead, and
// `link` says honestly how fresh the data is.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { EventsMessage, Session } from '../../../shared/api.ts';
import { movedPlaces } from '../../../shared/session-order.ts';
import type { Move } from '../../../shared/session-order.ts';
import { getAccounts, getUsage, listDirs, listSessions } from '../api.ts';
import { useHealthCheck } from '../hooks/useHealth.tsx';
import { openLiveSocket } from '../lib/liveSocket.ts';
import { receiveAccounts } from './accounts.ts';
import { receiveSettings } from './settings.tsx';
import { receiveUsage } from './usage.ts';

export type SessionsLink =
  | 'connecting' // nothing received yet
  | 'live' // the events socket is open: changes arrive as they happen
  | 'polling' // socket down, but the server answers HTTP: data is at most a few seconds old
  | 'offline'; // the server is not answering at all: data is whatever we last saw

const POLL_MS = 5000;
/** Where the last known home directory is kept, so paths can be shown with "~" before the server has answered (or while it is away). */
const HOME_KEY = 'tdz.home';

export type SessionsStore = {
  sessions: Session[];
  /** True once a list has arrived from the server (so "no sessions" can be told from "not loaded"). */
  loaded: boolean;
  link: SessionsLink;
  /** The server user's home directory, for showing folders as "~/…"; null until known. */
  home: string | null;
  /** Put a session the server just returned into the list without waiting for the next push. */
  upsert: (session: Session) => void;
  remove: (id: string) => void;
  /** Shows a move in the list before the server has stored it. Call the returned function with whether it did. */
  showMove: (move: Move) => (stored: boolean) => void;
  /** When a polite stop was requested for a session (Date.now()), so the UI can offer KILL a little later. */
  stopRequestedAt: ReadonlyMap<string, number>;
  markStopRequested: (id: string) => void;
};

const SessionsContext = createContext<SessionsStore | null>(null);

/** A move made in this tab. Once stored it is in the next list that arrives; until then it is put on top of the one there is (twice is as good as once). */
type OwnMove = { move: Move; stored: boolean };

function withMove(sessions: Session[], { move }: OwnMove): Session[] {
  const places = movedPlaces(sessions, move);
  return places.size === 0 ? sessions : sessions.map((s) => (places.has(s.id) ? { ...s, place: places.get(s.id)! } : s));
}

export function SessionsProvider({ children }: { children: ReactNode }) {
  /** As the server last told them. */
  const [told, setSessions] = useState<Session[]>([]);
  const [moves, setMoves] = useState<OwnMove[]>([]);
  const sessions = useMemo(() => moves.reduce(withMove, told), [told, moves]);
  const [loaded, setLoaded] = useState(false);
  const [link, setLink] = useState<SessionsLink>('connecting');
  const [home, setHome] = useState<string | null>(() => {
    try {
      return localStorage.getItem(HOME_KEY);
    } catch {
      return null; // storage can be blocked
    }
  });
  const homeAsked = useRef(false);
  const [stopRequestedAt, setStopRequestedAt] = useState<ReadonlyMap<string, number>>(new Map());
  const socketOpen = useRef(false);
  const checkHealth = useHealthCheck();

  useEffect(() => {
    let disposed = false;
    let pollTimer: number | undefined;
    const aborter = new AbortController();
    const receive = (list: Session[]) => {
      setSessions(list);
      setMoves((prev) => (prev.some((m) => m.stored) ? prev.filter((m) => !m.stored) : prev));
      setLoaded(true);
    };

    // HTTP fallback: only runs while the socket is not open.
    async function poll() {
      window.clearTimeout(pollTimer);
      if (disposed || socketOpen.current) return;
      try {
        const list = await listSessions(aborter.signal);
        if (disposed || socketOpen.current) return;
        receive(list);
        setLink('polling');
        // (an older server does not know them)
        void getUsage(aborter.signal).then(receiveUsage, () => {});
        void getAccounts(aborter.signal).then(receiveAccounts, () => {});
      } catch {
        if (disposed || socketOpen.current) return;
        setLink('offline');
      }
      pollTimer = window.setTimeout(poll, POLL_MS);
    }

    const socket = openLiveSocket({
      path: '/ws/events',
      onStatus(status) {
        const wasOpen = socketOpen.current;
        socketOpen.current = status === 'open';
        if (status === 'retrying') void poll();
        // The socket notices a dead (or returned) server at once; have the health poll look now
        // too, so every indicator changes together.
        if (wasOpen !== socketOpen.current) checkHealth();
      },
      onMessage(data) {
        if (typeof data !== 'string') return;
        let message: EventsMessage;
        try {
          message = JSON.parse(data) as EventsMessage;
        } catch {
          return; // not ours; ignore rather than break the list
        }
        if (message.t === 'usage') return receiveUsage(message.usage);
        if (message.t === 'accounts') return receiveAccounts(message.accounts);
        if (message.t === 'settings') return receiveSettings(message.settings);
        if (message.t !== 'sessions' || !Array.isArray(message.sessions)) return;
        receive(message.sessions);
        setLink('live');
      },
    });

    return () => {
      disposed = true;
      window.clearTimeout(pollTimer);
      aborter.abort();
      socket.close();
    };
  }, [checkHealth]);

  // The home directory never changes while the server runs; ask once the server is reachable. Until then
  // the one remembered from the last visit stands in (it is the same machine unless TDZ was moved).
  const reachable = link === 'live' || link === 'polling';
  useEffect(() => {
    if (!reachable || homeAsked.current) return;
    const aborter = new AbortController();
    listDirs('~', aborter.signal)
      .then((listing) => {
        homeAsked.current = true;
        setHome(listing.home);
        try {
          localStorage.setItem(HOME_KEY, listing.home);
        } catch {
          // not remembered; paths are shown in full until the server answers next time
        }
      })
      .catch(() => {
        // folders are simply shown in full until a later attempt works
      });
    return () => aborter.abort();
  }, [reachable]);

  // Forget stop requests for sessions that have ended or are gone.
  useEffect(() => {
    setStopRequestedAt((prev) => {
      const alive = new Set(sessions.filter((s) => s.status === 'running' || s.status === 'starting').map((s) => s.id));
      const kept = new Map([...prev].filter(([id]) => alive.has(id)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [sessions]);

  const upsert = useCallback((session: Session) => {
    setSessions((prev) => (prev.some((s) => s.id === session.id) ? prev.map((s) => (s.id === session.id ? session : s)) : [session, ...prev]));
  }, []);
  const remove = useCallback((id: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== id));
  }, []);
  const showMove = useCallback((move: Move) => {
    setMoves((prev) => [...prev, { move, stored: false }]);
    return (stored: boolean) => setMoves((prev) => (stored ? prev.map((m) => (m.move === move ? { move, stored } : m)) : prev.filter((m) => m.move !== move)));
  }, []);
  const markStopRequested = useCallback((id: string) => {
    setStopRequestedAt((prev) => new Map(prev).set(id, Date.now()));
  }, []);

  const value = useMemo<SessionsStore>(
    () => ({ sessions, loaded, link, home, upsert, remove, showMove, stopRequestedAt, markStopRequested }),
    [sessions, loaded, link, home, upsert, remove, showMove, stopRequestedAt, markStopRequested],
  );
  return <SessionsContext.Provider value={value}>{children}</SessionsContext.Provider>;
}

export function useSessions(): SessionsStore {
  const store = useContext(SessionsContext);
  if (!store) throw new Error('useSessions must be used inside <SessionsProvider>');
  return store;
}

/** One session from the list, or undefined when it is not (or no longer) there. */
export function useSession(id: string | undefined): Session | undefined {
  const { sessions } = useSessions();
  return id ? sessions.find((s) => s.id === id) : undefined;
}
