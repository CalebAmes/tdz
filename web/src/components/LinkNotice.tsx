import { useSessions } from '../stores/sessions.tsx';
import './LinkNotice.css';

/** Says so when the session list is not live, so stale data is never passed off as current. */
export function LinkNotice() {
  const { link, loaded } = useSessions();
  if (link === 'offline' && loaded) {
    return (
      <p className="link-notice link-notice--offline" role="status">
        <strong>OFFLINE</strong>
        <span>No signal from the server. This is the last state it reported; trying again by itself.</span>
      </p>
    );
  }
  if (link === 'polling') {
    return (
      <p className="link-notice" role="status">
        <strong>SLOW LINK</strong>
        <span>Live updates are down; refreshing every few seconds instead.</span>
      </p>
    );
  }
  return null;
}
