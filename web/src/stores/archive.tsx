// The knowledge bases TDZ found (GET /api/kb/sources): the kb folder of every agent root and
// agent, plus the folders registered on their own. Shared by the pages of the Archive.
// The list is a scan of the person's own folders, so it is asked for again while the Archive is
// on screen — a document an agent wrote a moment ago changes the counts without a reload.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { KbSource } from '../../../shared/api.ts';
import { errorText, listKbSources } from '../api.ts';
import { useVisiblePoll } from '../hooks/useVisiblePoll.ts';
import { useSessions } from './sessions.tsx';

const REFRESH_MS = 10_000;

export type ArchiveStore = {
  sources: KbSource[];
  /** True once a list has arrived (so "none yet" can be told from "not loaded"). */
  loaded: boolean;
  /** Why the last load failed, when it did. */
  error: string | null;
  /** Asks the server again; resolves when the answer (or the failure) is in. */
  refresh: () => Promise<void>;
};

const ArchiveContext = createContext<ArchiveStore | null>(null);

export function ArchiveProvider({ children }: { children: ReactNode }) {
  const { link } = useSessions();
  const reachable = link === 'live' || link === 'polling';
  const [sources, setSources] = useState<KbSource[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // one request at a time: a refresh asked for while one runs shares its answer
  const inFlight = useRef<Promise<void> | null>(null);

  const refresh = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    const run = listKbSources()
      .then((list) => {
        // keep the same array when nothing changed, so the pages do not re-render on every poll
        setSources((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list));
        setLoaded(true);
        setError(null);
      })
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => {
        inFlight.current = null;
      });
    inFlight.current = run;
    return run;
  }, []);

  // first load, and again each time the server comes back
  useEffect(() => {
    if (reachable) void refresh();
  }, [reachable, refresh]);
  useVisiblePoll(() => void refresh(), REFRESH_MS, reachable);

  const value = useMemo<ArchiveStore>(() => ({ sources, loaded, error, refresh }), [sources, loaded, error, refresh]);
  return <ArchiveContext.Provider value={value}>{children}</ArchiveContext.Provider>;
}

export function useArchive(): ArchiveStore {
  const store = useContext(ArchiveContext);
  if (!store) throw new Error('useArchive must be used inside <ArchiveProvider>');
  return store;
}
