import { useSessions } from '../stores/sessions.tsx';
import { useHealth } from './useHealth.tsx';
import type { Link } from './useHealth.tsx';

/**
 * Whether the server is there, as one answer for every indicator in the app. The health poll
 * and the live session socket can notice a dead server seconds apart; whichever says "gone"
 * first wins, so the top strip never says ONLINE next to a panel that says OFFLINE.
 */
export function useServerLink(): Link {
  const health = useHealth();
  const { link: sessionsLink } = useSessions();
  if (health.status === 'online' && sessionsLink === 'offline') return { status: 'offline', health: health.health, at: health.at };
  return health;
}
