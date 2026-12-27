// Polls GET /api/health and shares the result with the whole app.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { getHealth } from '../api.ts';
import type { Health } from '../api.ts';

const POLL_MS = 5000;

export type Link =
  | { status: 'connecting'; health: null; at: null }
  | { status: 'online'; health: Health; /** Date.now() when this answer arrived */ at: number }
  | { status: 'offline'; health: Health | null; at: number | null };

type HealthValue = { link: Link; /** Ask the server again right now instead of waiting for the next poll. */ checkNow: () => void };
const HealthContext = createContext<HealthValue>({ link: { status: 'connecting', health: null, at: null }, checkNow: () => {} });

export function HealthProvider({ children }: { children: ReactNode }) {
  const [link, setLink] = useState<Link>({ status: 'connecting', health: null, at: null });
  const checkNowRef = useRef<() => void>(() => {});

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let asked = 0; // counts requests, so a slow old answer cannot overwrite a newer one
    const controller = new AbortController();

    async function tick() {
      window.clearTimeout(timer);
      const mine = ++asked;
      try {
        const health = await getHealth(controller.signal);
        if (!stopped && mine === asked) setLink({ status: 'online', health, at: Date.now() });
      } catch {
        if (!stopped && mine === asked) setLink((prev) => ({ status: 'offline', health: prev.health, at: prev.at }));
      }
      if (!stopped && mine === asked) timer = window.setTimeout(tick, POLL_MS);
    }
    void tick();
    checkNowRef.current = () => {
      if (!stopped) void tick();
    };

    // Ask again right away when the tab comes back (phones pause timers in the background).
    function onVisible() {
      if (document.visibilityState === 'visible' && !stopped) void tick();
    }
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      stopped = true;
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // the same function for the provider's whole life, so effects that use it do not re-run
  const checkNow = useCallback(() => checkNowRef.current(), []);
  const value = useMemo<HealthValue>(() => ({ link, checkNow }), [link, checkNow]);
  return <HealthContext.Provider value={value}>{children}</HealthContext.Provider>;
}

/** What the last health check said. For "is the server there?" use useServerLink, which also listens to the live socket. */
export function useHealth(): Link {
  return useContext(HealthContext).link;
}

/** Triggers a health check now. The live socket calls this the moment it drops or comes back, so the two never disagree for long. */
export function useHealthCheck(): () => void {
  return useContext(HealthContext).checkNow;
}
