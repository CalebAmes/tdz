// What you can do to a session, wired to the server, the shared list and the toaster.
// Every function resolves to true when the server accepted it, and has already told the
// person when it did not, so callers only decide what happens next on success.
import { useMemo } from 'react';
import type { Session } from '../../../shared/api.ts';
import type { Move } from '../../../shared/session-order.ts';
import { deleteSession, dismissSwitch, errorText, killSession, moveSession, renameSession, restartSession, stopSession, switchBack, switchSession } from '../api.ts';
import { useToast } from '../components/Toaster.tsx';
import { useSessions } from '../stores/sessions.tsx';

export type SessionActions = {
  /** Polite stop. The UI offers kill when the session is still running a few seconds later. */
  stop: (id: string) => Promise<boolean>;
  kill: (id: string) => Promise<boolean>;
  /** Starts a new session like the old one; resolves to the new session, or null. */
  restart: (id: string) => Promise<Session | null>;
  remove: (id: string) => Promise<boolean>;
  rename: (id: string, name: string) => Promise<boolean>;
  /** Puts it in another place in the list: shown at once, and taken back when the server did not store it. */
  move: (move: Move) => Promise<boolean>;
  /** Moves it to another account: when its turn has ended, or now. Accepted is not done: session.switching tells the rest. */
  switchTo: (id: string, account: string, when: 'turn-end' | 'now') => Promise<boolean>;
  /** Stops waiting for the turn's end, or puts away what a switch had to say. */
  dismissSwitch: (id: string) => Promise<boolean>;
  switchBack: (id: string) => Promise<boolean>;
};

/** One move is stored after the other: each was made in the order the one before it left. */
let lastMove: Promise<unknown> = Promise.resolve();

export function useSessionActions(): SessionActions {
  const { upsert, remove, showMove, markStopRequested } = useSessions();
  const notify = useToast();

  return useMemo<SessionActions>(() => {
    async function attempt<T>(what: string, call: () => Promise<T>): Promise<T | null> {
      try {
        return await call();
      } catch (err) {
        notify(what + ' failed — ' + errorText(err));
        return null;
      }
    }
    return {
      async stop(id) {
        const session = await attempt('Stop', () => stopSession(id));
        if (!session) return false;
        markStopRequested(id);
        upsert(session);
        return true;
      },
      async kill(id) {
        const session = await attempt('Kill', () => killSession(id));
        if (session) upsert(session);
        return session !== null;
      },
      async restart(id) {
        const session = await attempt('Restart', () => restartSession(id));
        if (session) upsert(session);
        return session;
      },
      async remove(id) {
        const done = await attempt('Delete', async () => {
          await deleteSession(id);
          return true;
        });
        if (done) remove(id);
        return done === true;
      },
      async rename(id, name) {
        const session = await attempt('Rename', () => renameSession(id, name));
        if (session) upsert(session);
        return session !== null;
      },
      async move(move) {
        const settle = showMove(move);
        const session = attempt('Move', () => lastMove.then(() => moveSession(move)));
        lastMove = session;
        const stored = (await session) !== null;
        settle(stored);
        return stored;
      },
      async switchTo(id, account, when) {
        const session = await attempt('Switching', () => switchSession(id, account, when));
        if (session) upsert(session);
        return session !== null;
      },
      async dismissSwitch(id) {
        const session = await attempt('That', () => dismissSwitch(id));
        if (session) upsert(session);
        return session !== null;
      },
      async switchBack(id) {
        const session = await attempt('Reopening', () => switchBack(id));
        if (session) upsert(session);
        return session !== null;
      },
    };
  }, [upsert, remove, showMove, markStopRequested, notify]);
}
