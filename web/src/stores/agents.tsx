// The agents TDZ found under the registered roots (GET /api/agents), shared by the Agents pages,
// the new-session sheet and the session cards (which show an agent's name in its colour).
// Loaded once the server is reachable, and again whenever a page asks (refresh) after changing
// something: the list is a scan of the person's own folders, so the answer is always the
// server's, never a guess kept in the browser.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AbsPath, AgentRoot, AgentSummary } from '../../../shared/api.ts';
import { errorText, listAgents } from '../api.ts';
import { useSessions } from './sessions.tsx';

export type AgentsStore = {
  roots: AgentRoot[];
  agents: AgentSummary[];
  /** True once a scan has arrived (so "no roots yet" can be told from "not loaded"). */
  loaded: boolean;
  /** Why the last load failed, when it did. */
  error: string | null;
  loading: boolean;
  /** Asks the server again; resolves when the answer (or the failure) is in. */
  refresh: () => Promise<void>;
  /** Replaces one agent in the list without a round trip (after a PATCH of its metadata). */
  putAgent: (agent: AgentSummary) => void;
};

const AgentsContext = createContext<AgentsStore | null>(null);

/** The previous value when the new one says the same, so a poll that finds nothing new re-renders nothing. */
const unlessSame = <T,>(next: T) => (prev: T): T => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next);

export function AgentsProvider({ children }: { children: ReactNode }) {
  const { link } = useSessions();
  const reachable = link === 'live' || link === 'polling';
  const [roots, setRoots] = useState<AgentRoot[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // One request at a time. A refresh asked for while one runs is answered by a fresh scan
  // after it: the running one may have started before the change the caller just made.
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef<Promise<void> | null>(null);

  const refresh = useCallback((): Promise<void> => {
    if (inFlight.current) {
      again.current ??= inFlight.current.then(() => {
        again.current = null;
        return refresh();
      });
      return again.current;
    }
    setLoading(true);
    const run = listAgents()
      .then((overview) => {
        setRoots(unlessSame(overview.roots));
        setAgents(unlessSame(overview.agents));
        setLoaded(true);
        setError(null);
      })
      .catch((err: unknown) => setError(errorText(err)))
      .finally(() => {
        inFlight.current = null;
        setLoading(false);
      });
    inFlight.current = run;
    return run;
  }, []);

  // first load, and again each time the server comes back
  useEffect(() => {
    if (reachable) void refresh();
  }, [reachable, refresh]);

  const putAgent = useCallback((agent: AgentSummary) => {
    setAgents((list) => list.map((a) => (a.path === agent.path ? agent : a)));
  }, []);

  const value = useMemo<AgentsStore>(() => ({ roots, agents, loaded, error, loading, refresh, putAgent }), [roots, agents, loaded, error, loading, refresh, putAgent]);
  return <AgentsContext.Provider value={value}>{children}</AgentsContext.Provider>;
}

export function useAgents(): AgentsStore {
  const store = useContext(AgentsContext);
  if (!store) throw new Error('useAgents must be used inside <AgentsProvider>');
  return store;
}

/** The agent whose folder is `path`, or undefined (not loaded yet, or no longer an agent). */
export function useAgentAt(path: AbsPath | null | undefined): AgentSummary | undefined {
  const { agents } = useAgents();
  return path ? agents.find((a) => a.path === path) : undefined;
}
