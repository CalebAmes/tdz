// The live list of sessions, shared by the whole app.
// It is fed by the /ws/events socket (the server pushes the full list whenever anything
// changes). While that socket is down the list is refreshed over plain HTTP instead, and
// `link` says honestly how fresh the data is.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { EventsMessage, Session } from '../../../shared/api.ts';
import { getAccounts, getUsage, listDirs, listSessions } from '../api.ts';
import { useHealthCheck } from '../hooks/useHealth.tsx';
import { openLiveSocket } from '../lib/liveSocket.ts';
import { receiveAccounts } from './accounts.ts';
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
  /** When a polite stop was requested for a session (Date.now()), so the UI can offer KILL a little later. */
  stopRequestedAt: ReadonlyMap<string, number>;
  markStopRequested: (id: string) => void;
};

const SessionsContext = createContext<SessionsStore | null>(null);

export function SessionsProvider({ children }: { children: ReactNode }) {
  const [sessions, setSessions] = useState<Session[]>([]);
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

    // HTTP fallback: only runs while the socket is not open.
    async function poll() {
      window.clearTimeout(pollTimer);
      if (disposed || socketOpen.current) return;
      try {
        const list = await listSessions(aborter.signal);
        if (disposed || socketOpen.current) return;
        setSessions(list);
        setLoaded(true);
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
        if (message.t !== 'sessions' || !Array.isArray(message.sessions)) return;
        setSessions(message.sessions);
        setLoaded(true);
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
  const markStopRequested = useCallback((id: string) => {
    setStopRequestedAt((prev) => new Map(prev).set(id, Date.now()));
  }, []);

  const value = useMemo<SessionsStore>(
    () => ({ sessions, loaded, link, home, upsert, remove, stopRequestedAt, markStopRequested }),
    [sessions, loaded, link, home, upsert, remove, stopRequestedAt, markStopRequested],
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
