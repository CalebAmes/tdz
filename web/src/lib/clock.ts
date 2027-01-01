// The clock of a session in words: when its message goes out, or why none does ("The clock" in shared/api.ts).
// Plain TypeScript with no browser or React imports, so Node can run its tests directly.
import { CLOCK_AFTER_RESET_MS } from '../../../shared/api.ts';
import type { ClockInput, ClockLimit, ClockReason, Session, SessionClock, Usage } from '../../../shared/api.ts';
import { namedLimit, nextReset } from '../../../shared/limits.ts';
import { formatMoment } from '../format.ts';
import { resetTime } from './usage.ts';

const MINUTE = 60_000;

/** What a session's clock looks like: 'set' and 'claude' count down, 'limit' only informs, 'unsent' wants the person. */
export type ClockLook = {
  tone: SessionClock['state'];
  /** For a small place: "2h 10m", "limit Thu 12 AM", "not sent". */
  figure: string;
  /** All of it, in a sentence or two. */
  words: string;
};

/** "2h 10m", "42m", "38s"; the day when it is more than one away. */
const countdown = (at: number, now: number) => (at - now < MINUTE ? Math.max(1, Math.ceil((at - now) / 1000)) + 's' : resetTime(new Date(at).toISOString(), now).text);

const REASONS: Record<ClockReason, string> = {
  asking: 'it was asking something, and Enter would have answered it',
  typed: 'something was typed in its input box already',
  working: 'it was still working',
  unclear: 'its empty input box was not on the screen for certain',
  missed: 'its time passed while TDZ was not running',
  limit: 'its limit was still used up',
  unread: 'how much of its limit is used could not be read',
  unconfirmed: 'the message did not arrive as it should. Look at its input box',
  again: 'the limit was back right after the last message',
};

const limitName = ({ name, session }: ClockLimit) => (session ? 'session limit' : /^week/i.test(name) ? 'weekly limit' : name + ' limit');

export function clockLook(clock: SessionClock, now: number): ClockLook {
  const { state, message, limit, reason } = clock;
  const at = clock.at === null ? null : Date.parse(clock.at);
  const ahead = at !== null && at > now;
  const time = at === null ? '' : formatMoment(at, now);
  const why = reason === null ? '' : REASONS[reason];
  switch (state) {
    case 'set':
      return { tone: state, figure: ahead ? countdown(at, now) : 'due', words: ahead ? `Sends "${message}" at ${time}.` : `Sends "${message}" as soon as its prompt is free.` };
    case 'claude':
      return {
        tone: state,
        figure: ahead ? countdown(at, now) : 'due',
        words: `Claude Code is waiting for its ${limit ? limitName(limit) : 'limit'} to reset${time && ' at ' + time} and continues by itself.` + (clock.auto ? ' If it does not, TDZ sends the message.' : ''),
      };
    case 'limit': {
      const reset = at === null ? 'When it resets is not known.' : ahead ? `It resets at ${time}.` : `It reset at ${time}.`;
      const name = limit ? limitName(limit) : 'usage limit';
      return { tone: state, figure: at === null ? 'limit' : ahead ? 'limit ' + countdown(at, now) : 'limit reset', words: `Stopped on its ${name}. ${reset} Nothing is sent by itself${why && ': ' + why}.` };
    }
    case 'unsent':
      return { tone: state, figure: 'not sent', words: `"${message}" was not sent: ${why}.` };
  }
}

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
  when: 'reset' | 'after' | 'at';
  hours: string;
  minutes: string;
  /** As <input type="datetime-local"> has it, on this device's clock: "2027-01-31T15:45". */
  at: string;
  message: string;
};

const pad = (n: number) => String(n).padStart(2, '0');
const localMinute = (ms: number) => {
  const d = new Date(ms);
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-') + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};

/** What the form shows first: what is set, else the reset when it is known, else an hour from now. */
export function clockForm(clock: SessionClock | null, reset: ClockLimit | null, now: number, message: string): ClockForm {
  const at = clock?.state === 'set' ? Date.parse(clock.at!) : null;
  const atReset = reset !== null && (at === null || at === Date.parse(reset.resetsAt!) + CLOCK_AFTER_RESET_MS);
  return { when: atReset ? 'reset' : at === null ? 'after' : 'at', hours: '1', minutes: '0', at: localMinute(at ?? now + 60 * MINUTE), message: clock?.message ?? message };
}

/** What to send to the server, or what is missing. */
export function clockInput(form: ClockForm, now: number): ClockInput | string {
  const message = form.message.trim();
  if (message === '') return 'Write a message.';
  if (form.when === 'reset') return { atReset: true, message };
  if (form.when === 'at') {
    const at = Date.parse(form.at);
    return at > now ? { at: new Date(at).toISOString(), message } : 'Choose a time that is still to come.';
  }
  const afterMs = (Number(form.hours) * 60 + Number(form.minutes)) * MINUTE;
  return afterMs > 0 ? { afterMs, message } : 'Choose how long to wait.';
}
