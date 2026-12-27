import type { Session } from '../../../shared/api.ts';
import { deriveDisplay } from '../lib/sessionState.ts';
import type { SessionDisplay } from '../lib/sessionState.ts';
import { STALE_LOOK, lookOf } from '../components/sessionLook.ts';
import type { SessionLook } from '../components/sessionLook.ts';
import { useSessions } from '../stores/sessions.tsx';
import { useNow } from './useNow.ts';

/**
 * The display state of a session, re-derived every second so "QUIET 4m" keeps counting.
 * While the server is unreachable a live session is shown as UNKNOWN instead: the clock would
 * otherwise keep turning its last known state into BUSY / QUIET claims nobody can vouch for.
 */
export function useSessionDisplay(session: Session): { display: SessionDisplay; look: SessionLook; now: number } {
  const now = useNow(1000);
  const { link } = useSessions();
  const display = deriveDisplay(session, now);
  if (link === 'offline' && display.alive) {
    return { display: { ...display, label: 'UNKNOWN', detail: 'no signal' }, look: STALE_LOOK, now };
  }
  // By the browser's clock against the server's: a clock that is off by seconds only loses the arrival.
  const created = Date.parse(session.createdAt);
  return { display, look: lookOf(display, Number.isNaN(created) ? Infinity : Math.abs(now - created)), now };
}
