// What a session's own button and dialog say about its account: how full it is, and what happens next ("Usage" and "The clock"
// in shared/api.ts). Plain TypeScript with no browser or React imports, so Node can run its tests directly.
import type { Account, AtLimitChoice, Session, SessionClock, Settings, UsageLimit, UsageReading } from '../../../shared/api.ts';
import { atLimitNow, stopsAll } from '../../../shared/limits.ts';
import { clockLook, clockOf, clockTime } from './clock.ts';
import { limitTone, percentText, usedPercent } from './usage.ts';
import type { UsageTone } from './usage.ts';

const HOUR = 60 * 60_000;
/** That a session was moved stays beside its account's name this long: for who comes back in the morning. */
const MOVED_MS = 12 * HOUR;

const isLive = ({ status }: Session) => status === 'running' || status === 'starting';

/** What a session's dialog is about: its account, or only a message for later (Claude Code in a tmux session TDZ is attached to). Null: no dialog. */
export function usageOffer(session: Session, accounts: readonly Account[]): 'account' | 'later' | null {
  if (!isLive(session) || session.signIn) return null;
  if (accounts.some(({ id }) => id === session.account)) return 'account';
  return session.tmux?.role === 'attach' || session.clock !== null ? 'later' : null;
}

/** The limits worth a line where there is little room: those that stop all of the account's sessions, and any other that is nearly full. */
export function mainLimits({ limits }: UsageReading, now: number): UsageLimit[] {
  // ("Week, Opus" and "Reviews, week" are about a part of it)
  return limits.filter((limit) => stopsAll(limit) || !limit.name.includes(',') || limitTone(limit, now) !== 'plain');
}

/** The one limit for a single bar: the session's, unless another that stops everything is nearly full and fuller. */
export function barLimit(reading: UsageReading, now: number): UsageLimit | null {
  const all = reading.limits.some(stopsAll) ? reading.limits.filter(stopsAll) : reading.limits;
  const full = (limit: UsageLimit) => usedPercent(limit, now) ?? 0;
  return all.reduce<UsageLimit | null>((top, limit) => (top === null || (limitTone(limit, now) !== 'plain' && full(limit) > full(top)) ? limit : top), null);
}

const limitWord = ({ name }: UsageLimit) => (name === 'Session' ? 'session limit' : /^week/i.test(name) ? 'weekly limit' : name + ' limit');
/** "Week, all models" is the week. */
export const limitLabel = ({ name }: UsageLimit) => (stopsAll({ name }) ? name.replace(/,.*/, '') : name);

export type ButtonLook = {
  percent: number | null;
  tone: UsageTone;
  /** Beside the name: when it goes on, that nothing was sent, or that it was moved. `quiet`: nothing will happen; the first to go where it is narrow. */
  beside: { text: string; tone: 'set' | 'quiet' | 'unsent' | 'moved' } | null;
  /** All of it, for the tooltip and for who cannot see it. */
  words: string;
};

export function buttonLook(session: Session, account: Account | undefined, reading: UsageReading | null, now: number): ButtonLook {
  const limit = reading && barLimit(reading, now);
  const percent = limit && usedPercent(limit, now);
  const clock = clockOf(session);
  const look = clock && clockLook(clock, now);
  const moved = session.moved !== null && now - Date.parse(session.moved.at) < MOVED_MS ? 'switched ' + clockTime(Date.parse(session.moved.at), now) : null;
  const beside = clock && look ? { text: look.short, tone: clock.state === 'unsent' ? ('unsent' as const) : clock.state === 'limit' ? ('quiet' as const) : ('set' as const) } : moved ? { text: moved, tone: 'moved' as const } : null;
  const used = limit && percent !== null ? `${percentText(percent)} of the ${limitWord(limit)} used` : null;
  const words = [account ? 'Account ' + account.name : 'Send later', used, look?.words, moved].filter(Boolean).join(', ');
  return { percent, tone: limit ? limitTone(limit, now) : 'plain', beside, words };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export type LimitNews = {
  key: 'clock' | 'stays' | 'moved';
  text: string;
  warn?: boolean;
  /** There is a clock that can be taken off. */
  off?: 'Turn off' | 'Dismiss';
};
/** What happens at the limit of this session, or has happened. A message the person set belongs to "Send later" instead. */
export function limitNews({ clock: kept, switching, moved }: Pick<Session, 'clock' | 'switching' | 'moved'>, nameOf: (account: string) => string, now: number): LimitNews[] {
  const news: LimitNews[] = [];
  const clock = clockOf({ clock: kept, switching });
  if (clock && !isOwn(clock)) {
    const { words } = clockLook(clock, now);
    const waits = clock.state === 'set' || clock.state === 'claude';
    // (what it sends is the same every time)
    const text = clock.state === 'set' ? capital(clockLook(clock, now).figure) : words;
    news.push({ key: 'clock', text, warn: clock.state === 'unsent', ...(clock.state !== 'limit' && { off: waits ? 'Turn off' : 'Dismiss' }) });
    if (clock.stays) news.push({ key: 'stays', text: 'Not switched: something runs in the background' });
  }
  if (moved) news.push({ key: 'moved', text: `Switched from ${nameOf(moved.from)} ${clockTime(Date.parse(moved.at), now)}` });
  return news;
}

/** Was it set by the person? */
export const isOwn = ({ state, auto }: SessionClock) => !auto && (state === 'set' || state === 'unsent');

/** Does this session do something else at a limit than the default says? */
export const differs = (settings: Settings | null, session: Pick<Session, 'atLimit'>, keys: readonly (keyof AtLimitChoice)[]) =>
  settings !== null && keys.some((key) => atLimitNow(settings, session)[key] !== settings[key]);
