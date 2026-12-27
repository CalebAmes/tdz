import { useEffect, useState } from 'react';
import type { GitInfo } from '../../../../shared/api.ts';
import { getGitInfo } from '../../api.ts';

/** A moment after the last keystroke: the folder box asks the server on its own clock, and this waits for that to settle. */
const DEBOUNCE_MS = 250;

type Answer = { dir: string; info: GitInfo | null };

/**
 * The checkout a typed folder is in; null while that is not known — no folder, the answer still
 * on its way, not a repository, or the server refusing the folder. (None of those is worth a
 * word in the sheet: a folder that is not in a repository simply has no git line.)
 */
export function useGitInfo(dir: string | null): GitInfo | null {
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (dir === null) return;
    const aborter = new AbortController();
    const timer = window.setTimeout(() => {
      getGitInfo(dir, aborter.signal)
        .then((info) => setAnswer({ dir, info }))
        .catch(() => {
          if (!aborter.signal.aborted) setAnswer({ dir, info: null });
        });
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      aborter.abort();
    };
  }, [dir]);

  return answer !== null && answer.dir === dir ? answer.info : null;
}
