import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Path of the new-session dialog. It is a route, so it can be linked to and the back button closes it. */
export const NEW_SESSION_PATH = '/sessions/new';

/**
 * Router state carried by the dialog's route: the page it was opened over, which stays visible
 * behind it, and the folder to start from when it was opened for one (a worktree's "open a
 * session here"); without it the sheet starts from the folder used last.
 */
export type NewSessionRouteState = { background?: { pathname: string; search: string; hash: string }; cwd?: string };

/** Returns a function that opens the new-session dialog over the current page, for a folder when one is given. */
export function useNewSessionLink(): (cwd?: string) => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(
    (cwd?: string) => {
      const state: NewSessionRouteState = { background: { pathname: location.pathname, search: location.search, hash: location.hash }, ...(cwd !== undefined ? { cwd } : {}) };
      navigate(NEW_SESSION_PATH, { state });
    },
    [navigate, location.pathname, location.search, location.hash],
  );
}
