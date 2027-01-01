import type { Session } from '../../../../shared/api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { clockLook } from '../../lib/clock.ts';
import './clock.css';

export function ClockIcon({ size = 12 }: { size?: number }) {
  return (
    <svg className="clockicon" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.8V8l2.2 1.6" />
    </svg>
  );
}

/** A session's clock in a few characters: how long until its message goes out, or that none does. Nothing for a session without one. */
export function ClockMark({ session: { clock }, className }: { session: Pick<Session, 'clock'>; className?: string }) {
  const now = useNow(1000);
  if (!clock) return null;
  const { tone, figure, words } = clockLook(clock, now);
  return (
    <span className={'clockmark mono clockmark--' + tone + (className ? ' ' + className : '')} title={words}>
      <ClockIcon />
      <span aria-hidden="true">{figure}</span>
      <span className="sr-only">{words}</span>
    </span>
  );
}
