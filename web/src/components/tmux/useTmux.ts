// The tmux sessions on the server's machine, read again every few seconds while the page that
// shows them is on screen (GET /api/tmux). An answer equal to the last one keeps the same
// objects, so nothing is redrawn.
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText, getTmux } from '../../api.ts';
import type { TmuxOverview } from '../../api.ts';
import { useServerLink } from '../../hooks/useServerLink.ts';
import { useVisiblePoll } from '../../hooks/useVisiblePoll.ts';
import { sameTmuxList } from '../../lib/tmux.ts';

const POLL_MS = 3000;

export type TmuxState = {
  /** Null until the server has answered once. */
  overview: TmuxOverview | null;
  /** Why the last read failed; the previous list stays on screen meanwhile. */
  error: string | null;
  /** Reads again now (after attaching or ending one). */
  refresh: () => void;
};

export function useTmux(): TmuxState {
  const online = useServerLink().status === 'online';
  const [overview, setOverview] = useState<TmuxOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  // only the newest question's answer counts: a slow one must not undo what a later one showed
  const asked = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++asked.current;
    getTmux()
      .then((next) => {
        if (mine !== asked.current) return;
        setOverview((prev) => (prev !== null && JSON.stringify(prev.status) === JSON.stringify(next.status) && sameTmuxList(prev.sessions, next.sessions) ? prev : next));
        setError(null);
      })
      .catch((err: unknown) => {
        if (mine === asked.current) setError(errorText(err));
      });
  }, []);

  useEffect(() => {
    if (online) refresh();
  }, [online, refresh]);
  useVisiblePoll(refresh, POLL_MS, online);

  return { overview, error, refresh };
}
