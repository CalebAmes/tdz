import type { Session } from '../../../../shared/api.ts';
import { useNow } from '../../hooks/useNow.ts';
import { clockLook, clockOf } from '../../lib/clock.ts';
import './clock.css';

export function ClockIcon({ size = 12 }: { size?: number }) {
  return (
    <svg className="clockicon" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.8V8l2.2 1.6" />
    </svg>
  );
}

/** When a session goes on, or that it does not: "continues 3:10 PM". `short`: only the time, where there is little room. Nothing for a session without a clock. */
export function ClockMark({ session, short = false, className }: { session: Pick<Session, 'clock' | 'switching'>; short?: boolean; className?: string }) {
  const now = useNow(1000);
  const clock = clockOf(session);
  if (!clock) return null;
  const look = clockLook(clock, now);
  return (
    <span className={'clockmark clockmark--' + look.tone + (className ? ' ' + className : '')} title={short ? undefined : look.words}>
      <ClockIcon />
      <span aria-hidden="true">{short ? look.short : look.figure}</span>
      <span className="sr-only">{look.words}</span>
    </span>
  );
}
