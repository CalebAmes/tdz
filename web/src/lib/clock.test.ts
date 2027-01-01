import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClockLimit, Session, SessionClock, Usage } from '../../../shared/api.ts';
import { SAMPLE_SESSIONS } from '../mock.ts';
import { clockForm, clockInput, clockLook, resetFor, saysLimit, takesClock } from './clock.ts';

const NOW = new Date(2027, 0, 12, 13, 35).getTime(); // (a Tuesday, on the clock of the device)
const after = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const limit: ClockLimit = { name: 'Session', resetsAt: after(129), session: true };
const clock = (change: Partial<SessionClock>): SessionClock => ({ state: 'set', at: after(130), message: 'continue working', auto: true, limit, reason: null, ...change });
const session = (change: Partial<Session> = {}): Session => ({ ...SAMPLE_SESSIONS[0]!, account: 'claude', ...change });

test('a message that is set counts down, and says what goes out when', () => {
  assert.deepEqual(clockLook(clock({}), NOW), { tone: 'set', figure: '2h 10m', words: 'Sends "continue working" at 15:45.' });
  assert.equal(clockLook(clock({ at: after(0.5) }), NOW).figure, '30s');
  assert.equal(clockLook(clock({ at: after(-1) }), NOW).figure, 'due');
  assert.equal(clockLook(clock({ at: after(3 * 24 * 60) }), NOW).figure, 'Fri 1:35 PM');
});

test('a limit says when it resets and that nothing is sent, and why not', () => {
  const weekly = { name: 'Week, all models', resetsAt: after(3 * 24 * 60), session: false };
  const shown = clockLook(clock({ state: 'limit', auto: false, at: weekly.resetsAt, limit: weekly }), NOW);
  assert.deepEqual([shown.figure, shown.words], ['limit Fri 1:35 PM', 'Stopped on its weekly limit. It resets at 2027-01-15 13:35. Nothing is sent by itself.']);
  assert.equal(clockLook(clock({ state: 'limit', at: after(-5) }), NOW).figure, 'limit reset');
  assert.match(clockLook(clock({ state: 'limit', at: null, reason: 'again' }), NOW).words, /is not known\. Nothing is sent by itself: the limit was back/);
  assert.match(clockLook(clock({ state: 'unsent', reason: 'asking' }), NOW).words, /was not sent: it was asking something/);
  assert.match(clockLook(clock({ state: 'claude', at: after(129) }), NOW).words, /session limit to reset at 15:44 and continues by itself\. If it does not/);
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
  assert.equal(clockForm(clock({}), limit, NOW, 'x').when, 'reset');
  assert.deepEqual(clockForm(clock({ at: after(200), message: 'go on' }), limit, NOW, 'x'), { when: 'at', hours: '1', minutes: '0', at: '2027-01-12T16:55', message: 'go on' });
  const form = clockForm(null, null, NOW, 'x');
  assert.deepEqual([form.when, clockInput(form, NOW)], ['after', { afterMs: 3_600_000, message: 'x' }]);
  assert.deepEqual(clockInput({ ...form, when: 'at' }, NOW), { at: after(60), message: 'x' });
  assert.deepEqual(clockInput({ ...form, when: 'reset' }, NOW), { atReset: true, message: 'x' });
  for (const wrong of [{ ...form, hours: '', minutes: '' }, { ...form, when: 'at', at: '' } as const, { ...form, when: 'at', at: '2027-01-12T13:00' } as const, { ...form, message: ' ' }]) assert.equal(typeof clockInput(wrong, NOW), 'string');
});

test('what the agent said about its limit', () => {
  assert.deepEqual(["You've hit your session limit · resets 3:45pm", 'Claude needs your permission to use Bash', ''].map(saysLimit), [true, false, false]);
});
