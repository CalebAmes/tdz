import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClockLimit, Session, SessionClock, Usage } from '../../../shared/api.ts';
import { SAMPLE_SESSIONS } from '../mock.ts';
import { clockForm, clockInput, clockLook, clockOf, clockTime, resetFor, saysLimit, takesClock } from './clock.ts';

const NOW = new Date(2027, 0, 12, 13, 35).getTime(); // (a Tuesday, on the clock of the device)
const after = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const limit: ClockLimit = { name: 'Session', resetsAt: after(129), session: true };
const clock = (change: Partial<SessionClock>): SessionClock => ({ state: 'set', at: after(130), message: 'continue working', auto: true, limit, reason: null, stays: false, ...change });
const session = (change: Partial<Session> = {}): Session => ({ ...SAMPLE_SESSIONS[0]!, account: 'claude', ...change });

test('a message that is set says until when it waits', () => {
  assert.deepEqual(clockLook(clock({}), NOW), { tone: 'set', figure: 'continues 3:45 PM', short: '3:45 PM', words: 'Sends "continue working" at 3:45 PM' });
  assert.equal(clockLook(clock({ message: 'run the tests' }), NOW).figure, 'sends 3:45 PM');
  assert.equal(clockLook(clock({ at: after(-1) }), NOW).figure, 'continues soon');
  assert.deepEqual([11 * 60, 13 * 60, 3 * 24 * 60, 20 * 24 * 60].map((minutes) => clockTime(NOW + minutes * 60_000, NOW)), ['12:35 AM', 'Wed 2:35 AM', 'Fri 1:35 PM', 'Feb 1, 1:35 PM']);
  const own = clockLook(clock({ state: 'claude', at: after(129) }), NOW);
  assert.deepEqual([own.figure, own.words], ['continues 3:44 PM', 'Claude Code continues by itself at 3:44 PM']);
});

test('a limit says until when, and what was not sent says why', () => {
  const weekly = { name: 'Week, all models', resetsAt: after(3 * 24 * 60), session: false };
  const shown = clockLook(clock({ state: 'limit', auto: false, at: weekly.resetsAt, limit: weekly }), NOW);
  assert.deepEqual([shown.figure, shown.short, shown.words], ['limit until Fri 1:35 PM', 'limit', 'Weekly limit until Fri 1:35 PM']);
  assert.equal(clockLook(clock({ state: 'limit', at: after(-5) }), NOW).figure, 'limit has reset');
  assert.equal(clockLook(clock({ state: 'limit', at: null }), NOW).words, 'Session limit used up');
  assert.equal(clockLook(clock({ state: 'limit', reason: 'again' }), NOW).words, 'Session limit until 3:45 PM. Not continued: the limit came straight back');
  assert.equal(clockLook(clock({ state: 'unsent', reason: 'asking' }), NOW).words, 'Not sent: it was asking something');
});

test('while the session is moved to another account there is nothing to show', () => {
  const switching = (phase: 'waiting' | 'switching') => ({ from: 'claude', to: 'other', phase, at: after(0), reason: null });
  assert.equal(clockOf(session({ clock: clock({}), switching: switching('switching') })), null);
  assert.notEqual(clockOf(session({ clock: clock({}), switching: switching('waiting') })), null);
});

test('it is offered where the input box may be one TDZ knows', () => {
  const tmux = { name: 'work', role: 'attach' } as const;
  assert.deepEqual([session(), session({ agent: 'codex' }), session({ agent: 'shell' }), session({ agent: 'shell', tmux }), session({ status: 'exited' }), session({ signIn: true })].map(takesClock), [true, false, false, true, false, false]);
});

test('the reset that is offered: the one it stopped on, else what its account was last read as', () => {
  const reading = { at: after(-5), limits: [{ name: 'Session', percent: 40, resetsAt: after(60), severity: null, active: true }], credits: null };
  const usage = { fake: false, accounts: [{ id: 'claude', reading }] } as unknown as Usage;
  assert.equal(resetFor(session({ clock: clock({}) }), usage, NOW)?.resetsAt, limit.resetsAt);
  assert.equal(resetFor(session(), usage, NOW)?.resetsAt, after(60));
  assert.deepEqual([resetFor(session({ account: 'other' }), usage, NOW), resetFor(session({ fake: true }), usage, NOW), resetFor(session(), null, NOW)], [null, null, null]);
});

test('the form begins with what is set, and says what is missing', () => {
  assert.equal(clockForm(clock({}), limit, NOW).when, 'reset');
  assert.deepEqual(clockForm(clock({ at: after(200), message: 'go on' }), limit, NOW), { when: 'at', at: '2027-01-12T16:55', message: 'go on' });
  const form = clockForm(null, null, NOW);
  assert.deepEqual(form, { when: 'at', at: '2027-01-12T14:35', message: 'continue working' });
  assert.deepEqual(clockInput(form, NOW), { at: after(60), message: 'continue working' });
  assert.deepEqual(clockInput({ ...form, when: 'reset' }, NOW), { atReset: true, message: 'continue working' });
  for (const wrong of [{ ...form, at: '' }, { ...form, at: '2027-01-12T13:00' }, { ...form, message: ' ' }]) assert.equal(typeof clockInput(wrong, NOW), 'string');
});

test('what the agent said about its limit', () => {
  assert.deepEqual(["You've hit your session limit · resets 3:45pm", 'Claude needs your permission to use Bash', ''].map(saysLimit), [true, false, false]);
});
