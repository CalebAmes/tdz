import { useEffect, useState } from 'react';
import type { KbHit } from '../../../../shared/api.ts';
import { errorText, searchKb } from '../../api.ts';

/** Wait this long after the last keystroke before asking the server. */
const DEBOUNCE_MS = 220;

export type KbSearch = {
  /** The query these hits answer; "" when there is no search. */
  query: string;
  /** Null while the first answer for a new search is on its way. */
  hits: KbHit[] | null;
  /** An answer for what is typed now has not arrived yet. */
  searching: boolean;
  error: string | null;
};

const IDLE: KbSearch = { query: '', hits: null, searching: false, error: null };

/**
 * Full-text search as the person types. The previous answer stays on screen until the next one
 * arrives, so the list does not blink between keystrokes.
 */
export function useKbSearch(typed: string, sourceId?: string): KbSearch {
  const query = typed.trim();
  const [answer, setAnswer] = useState<{ query: string; sourceId: string | undefined; hits: KbHit[] | null; error: string | null } | null>(null);

  useEffect(() => {
    if (query === '') {
      setAnswer(null);
      return;
    }
    const aborter = new AbortController();
    const timer = window.setTimeout(() => {
      searchKb(query, sourceId, aborter.signal)
        .then((hits) => setAnswer({ query, sourceId, hits, error: null }))
        .catch((err: unknown) => {
          if (!aborter.signal.aborted) setAnswer({ query, sourceId, hits: null, error: errorText(err) });
        });
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      aborter.abort();
    };
  }, [query, sourceId]);

  if (query === '') return IDLE;
  // an answer for another knowledge base is never shown; one for an earlier query is, until the new one lands
  const usable = answer !== null && answer.sourceId === sourceId ? answer : null;
  const current = usable !== null && usable.query === query;
  return { query: usable?.query ?? query, hits: usable?.hits ?? null, searching: !current, error: current ? (usable?.error ?? null) : null };
}
