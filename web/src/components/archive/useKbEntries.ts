import { useCallback, useEffect, useRef, useState } from 'react';
import type { KbEntry } from '../../../../shared/api.ts';
import { ApiError, errorText, listKbEntries } from '../../api.ts';
import { useVisiblePoll } from '../../hooks/useVisiblePoll.ts';

/** How often the file list is asked for while the page is on screen. Each entry carries its mtime,
 *  so this one poll is what makes a change on disk (an agent writing, a save on another device)
 *  show up: in the tree, and in the open document. */
const POLL_MS = 4000;

export type KbEntries = {
  /** Null until the first answer. */
  entries: KbEntry[] | null;
  /** Why the list could not be loaded. A failed poll after a good answer is not an error: the last list stays. */
  error: string | null;
  /** The server does not know this knowledge base (forgotten, or its folder is gone). */
  unknown: boolean;
  /** Asks again now (after a change made here); resolves when the answer is in. */
  refresh: () => Promise<void>;
};

/** The files of one knowledge base, kept fresh while the page is visible. */
export function useKbEntries(sourceId: string): KbEntries {
  const [state, setState] = useState<{ for: string; entries: KbEntry[] | null; error: string | null; unknown: boolean }>({ for: sourceId, entries: null, error: null, unknown: false });
  // answers can come back out of order (a poll racing a refresh after a save): only the newest request counts
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const list = await listKbEntries(sourceId);
      if (mine !== latest.current) return;
      setState((old) => {
        // the same list again (the usual case for a poll): keep the old array so nothing re-renders
        const same = old.for === sourceId && old.entries !== null && JSON.stringify(old.entries) === JSON.stringify(list);
        return same && old.error === null ? old : { for: sourceId, entries: same ? old.entries : list, error: null, unknown: false };
      });
    } catch (err) {
      if (mine !== latest.current) return;
      const unknown = err instanceof ApiError && err.status === 404;
      setState((old) => (old.for === sourceId && old.entries !== null && !unknown ? old : { for: sourceId, entries: null, error: errorText(err), unknown }));
    }
  }, [sourceId]);

  useEffect(() => {
    void refresh();
    return () => {
      latest.current++; // an answer for the knowledge base we left is dropped
    };
  }, [refresh]);
  useVisiblePoll(() => void refresh(), POLL_MS);

  // while the first answer for a newly opened knowledge base is on its way, the previous one's list must not show
  const current = state.for === sourceId ? state : { entries: null, error: null, unknown: false };
  return { entries: current.entries, error: current.error, unknown: current.unknown, refresh };
}
