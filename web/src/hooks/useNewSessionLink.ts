import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Path of the new-session dialog. It is a route, so it can be linked to and the back button closes it. */
export const NEW_SESSION_PATH = '/sessions/new';

/**
 * Router state carried by the dialog's route: the page it was opened over, which stays visible
 * behind it, and the folder to start from when it was opened for one (a worktree's "open a
 * session here"); without it the sheet suggests one (`lib/startFolder.ts`). `account`: the one to
 * start in, when it was opened from that account.
 */
export type NewSessionRouteState = { background?: { pathname: string; search: string; hash: string }; cwd?: string; account?: string };

/**
 * Returns a function that opens the new-session dialog over the current page, for a folder or an account when one is
 * given. `over`: the page to have behind it instead, for a page that is about to be gone.
 */
export function useNewSessionLink(over?: { pathname: string; search: string; hash: string }): (cwd?: string, account?: string) => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (cwd?: string, account?: string) => {
      const background = over ?? { pathname: location.pathname, search: location.search, hash: location.hash };
      const state: NewSessionRouteState = { background, ...(cwd !== undefined ? { cwd } : {}), ...(account !== undefined ? { account } : {}) };
      // (the page behind is a step of its own in the history: closing the dialog goes back to it)
      if (over) navigate(over, { replace: true });
      navigate(NEW_SESSION_PATH, { state });
    },
    [navigate, location.pathname, location.search, location.hash, over?.pathname, over?.search, over?.hash],
  );
}
