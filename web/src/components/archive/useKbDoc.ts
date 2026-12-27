import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, readKbDoc } from '../../api.ts';
import type { KbDocument } from '../../api.ts';

export type KbDocState = {
  /** "missing": the server has no such file (any more). */
  phase: 'loading' | 'ready' | 'failed' | 'missing';
  doc: KbDocument | null;
  error: string | null;
  /** When the text on screen was last swapped for a newer one from disk without being asked; null if never. */
  refreshedAt: number | null;
  reload: () => void;
};

type Loaded = { key: string; phase: KbDocState['phase']; doc: KbDocument | null; error: string | null; refreshedAt: number | null };

/**
 * The text of one document, kept in step with the disk: diskMtimeMs is the file's
 * modification time as the polled file list last reported it, and whenever that is no longer the
 * time of the text on screen the document is read again — quietly, the old text staying up until
 * the new one is there.
 */
export function useKbDoc(sourceId: string, path: string, diskMtimeMs: number | undefined): KbDocState {
  const key = sourceId + '\n' + path;
  const [state, setState] = useState<Loaded>({ key, phase: 'loading', doc: null, error: null, refreshedAt: null });
  const latest = useRef(0);

  const load = useCallback(
    (quiet: boolean) => {
      const mine = ++latest.current;
      if (!quiet) setState({ key, phase: 'loading', doc: null, error: null, refreshedAt: null });
      readKbDoc(sourceId, path)
        .then((doc) => {
          if (mine !== latest.current) return;
          setState((old) => ({ key, phase: 'ready', doc, error: null, refreshedAt: quiet && old.key === key && old.doc !== null && old.doc.content !== doc.content ? Date.now() : old.key === key ? old.refreshedAt : null }));
        })
        .catch((err: unknown) => {
          if (mine !== latest.current) return;
          const missing = err instanceof ApiError && err.status === 404;
          // a quiet refresh that fails for another reason (the server is restarting) keeps what is on screen
          if (quiet && !missing) return;
          setState({ key, phase: missing ? 'missing' : 'failed', doc: null, error: errorText(err), refreshedAt: null });
        });
    },
    [key, sourceId, path],
  );

  useEffect(() => {
    load(false);
    return () => {
      latest.current++;
    };
  }, [load]);

  const current = state.key === key ? state : { key, phase: 'loading' as const, doc: null, error: null, refreshedAt: null };
  const shownMtimeMs = current.doc?.entry.mtimeMs;
  useEffect(() => {
    if (diskMtimeMs !== undefined && shownMtimeMs !== undefined && diskMtimeMs !== shownMtimeMs) load(true);
    // a file that was missing and has appeared
    if (diskMtimeMs !== undefined && current.phase === 'missing') load(false);
    // only a new time on disk asks for a reload; the text arriving must not ask again
  }, [diskMtimeMs]);

  return { phase: current.phase, doc: current.doc, error: current.error, refreshedAt: current.refreshedAt, reload: () => load(false) };
}
