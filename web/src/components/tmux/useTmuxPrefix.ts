import { useEffect, useState } from 'react';
import { getTmux } from '../../api.ts';

/**
 * The person's tmux prefix key as tmux names it ("C-b", "C-a"), for the key bar of a terminal
 * that is a tmux client. Asked once per terminal; null until known and when the server cannot
 * say — the key bar then sends tmux's default, Ctrl-b.
 */
export function useTmuxPrefix(wanted: boolean): string | null {
  const [prefix, setPrefix] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const aborter = new AbortController();
    getTmux(aborter.signal)
      .then((overview) => setPrefix(overview.status.prefix))
      .catch(() => {
        // the default stands
      });
    return () => aborter.abort();
  }, [wanted]);
  return wanted ? prefix : null;
}
