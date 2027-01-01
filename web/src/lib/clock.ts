// The clock of a session in words: when its message goes out, or why none does ("The clock" in shared/api.ts).
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.
import { CLOCK_AFTER_RESET_MS, CLOCK_MESSAGE } from '../../../shared/api.ts';
import type { ClockInput, ClockLimit, ClockReason, Session, SessionClock, Usage } from '../../../shared/api.ts';
import { namedLimit, nextReset } from '../../../shared/limits.ts';

const pad = (n: number) => String(n).padStart(2, '0');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** What a session's clock looks like: 'set' and 'claude' will go on, 'limit' only informs, 'unsent' wants the person. */
export type ClockLook = {
  tone: SessionClock['state'];
  /** "continues 3:10 PM", "limit until Fri 12 AM", "not sent" */
  figure: string;
  /** For a narrow place, beside the clock's icon: "3:10 PM", "limit", "not sent". */
  short: string;
  /** In a sentence, without the full stop. */
  words: string;
};

/** "3:10 PM"; with the day when it is not in the next hours: "Fri 3:10 PM", "Jan 14, 3:10 PM". */
export function clockTime(at: number, now: number): string {
  const date = new Date(at);
  const time = (date.getHours() % 12 || 12) + ':' + pad(date.getMinutes()) + (date.getHours() < 12 ? ' AM' : ' PM');
  if (Math.abs(at - now) < 12 * HOUR || date.toDateString() === new Date(now).toDateString()) return time;
  const soon = Math.abs(at - now) < 6 * 24 * HOUR;
  return date.toLocaleDateString('en-US', soon ? { weekday: 'short' } : { month: 'short', day: 'numeric' }) + (soon ? ' ' : ', ') + time;
}

const REASONS: Record<ClockReason, string> = {
  asking: 'it was asking something',
  typed: 'there was text in its input box',
  working: 'it was busy',
  unclear: 'its input box was not on the screen',
  missed: 'TDZ was off or asleep',
  limit: 'the limit was still used up',
  unread: 'its usage could not be read',
  unconfirmed: 'check its input box',
  again: 'the limit came straight back',
};

const limitName = ({ name, session }: ClockLimit) => (session ? 'session limit' : /^week/i.test(name) ? 'weekly limit' : name + ' limit');

export function clockLook(clock: SessionClock, now: number): ClockLook {
  const { state, message, limit, reason } = clock;
  const at = clock.at === null ? null : Date.parse(clock.at);
  const time = at === null || at <= now ? null : clockTime(at, now);
  const soon = at === null ? 'later' : (time ?? 'soon');
  const why = reason === null ? '' : ': ' + REASONS[reason];
  switch (state) {
    case 'set':
      return { tone: state, figure: (message === CLOCK_MESSAGE ? 'continues ' : 'sends ') + soon, short: soon, words: `Sends "${message}" ${time ? 'at ' + time : 'soon'}` };
    case 'claude':
      return { tone: state, figure: 'continues ' + soon, short: soon, words: `Claude Code continues by itself ${time ? 'at ' + time : soon}` };
    case 'limit': {
      const name = limit ? limitName(limit) : 'usage limit';
      const reset = at === null ? name + ' used up' : time ? `${name} until ${time}` : name + ' has reset';
      return { tone: state, figure: at === null ? 'limit' : time ? 'limit until ' + time : 'limit has reset', short: 'limit', words: reset.charAt(0).toUpperCase() + reset.slice(1) + (why && '. Not continued' + why) };
    }
    case 'unsent':
      return { tone: state, figure: 'not sent', short: 'not sent', words: 'Not sent' + why };
  }
}

/** What there is to show of it now: nothing while the session is being moved to another account. */
export const clockOf = ({ clock, switching }: Pick<Session, 'clock' | 'switching'>): SessionClock | null => (switching?.phase === 'switching' ? null : clock);

/** Can a message be set for it? TDZ has to know the agent's input box: Claude Code's, also in a tmux session it is attached to (there the server looks). */
export const takesClock = ({ agent, status, tmux, signIn }: Session) => status === 'running' && !signIn && (agent === 'claude' || agent === 'custom' || tmux?.role === 'attach');

/** The reset to offer as a time; null when none is known. */
export function resetFor({ clock, account, fake }: Session, usage: Usage | null, now: number): ClockLimit | null {
  if (clock?.limit?.resetsAt && Date.parse(clock.limit.resetsAt) > now) return clock.limit;
  const reading = usage?.fake === fake ? usage.accounts.find(({ id }) => id === account)?.reading : null;
  return nextReset(reading ?? null, now);
}

/** Is this what the agent said when it stopped on a limit? A list leaves that to the clock, so that its rows keep their height. */
export const saysLimit = (detail: string) => namedLimit(detail) !== null;

// ---- the form ----------------------------------------------------------------------------------
export type ClockForm = {
  when: 'reset' | 'at';
  /** As <input type="datetime-local"> has it, on this device's clock: "2027-01-31T15:45". */
  at: string;
  message: string;
};

const localMinute = (ms: number) => {
  const d = new Date(ms);
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-') + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};

/** What the form shows first: what is set, else the reset when it is known, else an hour from now. */
export function clockForm(clock: SessionClock | null, reset: ClockLimit | null, now: number): ClockForm {
  const at = clock?.state === 'set' ? Date.parse(clock.at!) : null;
  const atReset = reset !== null && (at === null || at === Date.parse(reset.resetsAt!) + CLOCK_AFTER_RESET_MS);
  return { when: atReset ? 'reset' : 'at', at: localMinute(at ?? now + HOUR), message: clock?.message ?? CLOCK_MESSAGE };
}

/** What to send to the server, or what is missing. */
export function clockInput(form: ClockForm, now: number): ClockInput | string {
  const message = form.message.trim();
  if (message === '') return 'Write a message';
  if (form.when === 'reset') return { atReset: true, message };
  const at = Date.parse(form.at);
  return at > now ? { at: new Date(at).toISOString(), message } : 'Choose a later time';
}
