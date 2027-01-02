import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Session, SessionClock, UsageLimit, UsageReading } from '../../../shared/api.ts';
import { SAMPLE_SESSIONS } from '../mock.ts';
import { barLimit, buttonLook, differs, isOwn, limitLabel, limitNews, mainLimits, usageOffer } from './sessionUsage.ts';

const NOW = new Date(2027, 0, 12, 13, 35).getTime(); // (a Tuesday, on the clock of the device)
const after = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const account = (id: string, cli: 'claude' | 'codex' = 'claude'): Account => ({ id, cli, name: id === 'a' ? 'Work' : id, color: null, folder: null, display: null, shared: true });
const accounts = [account('a'), account('b'), account('x', 'codex')];
const session = (change: Partial<Session> = {}): Session => ({ ...SAMPLE_SESSIONS[0]!, account: 'a', ...change });
const limit = (name: string, percent: number | null, minutes = 90): UsageLimit => ({ name, percent, resetsAt: after(minutes), severity: null, active: false });
const reading = (...limits: UsageLimit[]): UsageReading => ({ at: after(0), plan: null, credits: null, limits });
const clock = (change: Partial<SessionClock> = {}): SessionClock => ({ state: 'set', at: after(91), message: 'continue working', auto: true, limit: { name: 'Session', resetsAt: after(90), session: true }, reason: null, stays: false, ...change });

test('a session has the dialog when it runs in an account, or when a message can wait for it', () => {
  assert.equal(usageOffer(session(), accounts), 'account');
  assert.equal(usageOffer(session(), [account('a')]), 'account', 'with one account too');
  assert.equal(usageOffer(session({ agent: 'codex', account: 'x' }), accounts), 'account');
  assert.equal(usageOffer(session({ agent: 'custom', account: null, tmux: { name: 'mine', role: 'attach' } }), accounts), 'later');
  for (const change of [{ account: null }, { account: null, agent: 'opencode' as const }, { status: 'exited' as const }, { signIn: true }]) assert.equal(usageOffer(session(change), accounts), null);
});

test('the limits shown: the session and the week, and another one only when it is nearly full', () => {
  const full = reading(limit('Session', 64), limit('Week, all models', 31), limit('Week, Opus', 12));
  assert.deepEqual(mainLimits(full, NOW).map(limitLabel), ['Session', 'Week']);
  assert.deepEqual(mainLimits(reading(limit('Session', 64), limit('Week, Opus', 97)), NOW).map(limitLabel), ['Session', 'Week, Opus']);
  assert.equal(mainLimits(reading(limit('5 hours', 10), limit('Week', 20), limit('Reviews, week', 5)), NOW).length, 2);
});

test('the bar is about the session, unless the week is nearly full and fuller', () => {
  const of = (...limits: UsageLimit[]) => barLimit(reading(...limits), NOW)?.name;
  assert.equal(of(limit('Session', 20), limit('Week, all models', 70)), 'Session');
  assert.equal(of(limit('Session', 20), limit('Week, all models', 96)), 'Week, all models');
  assert.equal(of(limit('Session', 99), limit('Week, all models', 96)), 'Session');
  assert.equal(of(limit('Session', 20), limit('Week, Opus', 100)), 'Session');
  assert.equal(of(), undefined);
});

test('the button: how full, what comes next, and all of it in words', () => {
  const look = (change: Partial<Session>, used: UsageReading | null = reading(limit('Session', 42))) => buttonLook(session(change), accounts[0], used, NOW);
  assert.deepEqual(look({}), { percent: 42, tone: 'plain', beside: null, words: 'Account Work, 42% of the session limit used' });
  assert.deepEqual(look({}, null), { percent: null, tone: 'plain', beside: null, words: 'Account Work' });
  assert.equal(look({}, reading(limit('Session', 86))).tone, 'warn');
  assert.deepEqual(look({ clock: clock() }).beside, { text: '3:06 PM', tone: 'set' });
  assert.match(look({ clock: clock() }).words, /^Account Work, 42% of the session limit used, Sends "continue working" at 3:06 PM$/);
  assert.deepEqual(look({ clock: clock({ state: 'unsent', reason: 'asking' }) }).beside, { text: 'not sent', tone: 'unsent' });
  assert.deepEqual(look({ clock: clock({ state: 'limit' }) }).beside, { text: 'limit', tone: 'quiet' });
  const moved = { from: 'b', to: 'a', at: after(-25) };
  assert.deepEqual(look({ moved }).beside, { text: 'switched 1:10 PM', tone: 'moved' });
  assert.equal(look({ moved, clock: clock() }).beside?.tone, 'set');
  assert.equal(look({ moved: { ...moved, at: after(-13 * 60) } }).beside, null);
  assert.equal(buttonLook(session({ account: null }), undefined, null, NOW).words, 'Send later');
});

test('what is said about the limit: what happens next, why it stayed, and that it was moved', () => {
  const news = (change: Partial<Session>) => limitNews(session(change), (id) => (id === 'b' ? 'Home' : id), NOW);
  assert.deepEqual(news({}), []);
  assert.deepEqual(news({ clock: clock({ stays: true }) }).map(({ text, off }) => [text, off]), [['Continues 3:06 PM', 'Turn off'], ['Not switched: something runs in the background', undefined]]);
  assert.deepEqual(news({ clock: clock({ state: 'limit', at: after(90), auto: false }) }).map(({ text, off }) => [text, off]), [['Session limit until 3:05 PM', undefined]]);
  assert.deepEqual(news({ clock: clock({ state: 'unsent', reason: 'asking' }) }), [{ key: 'clock', text: 'Not sent: it was asking something', warn: true, off: 'Dismiss' }]);
  assert.deepEqual(news({ moved: { from: 'b', to: 'a', at: after(-25) } }).map(({ text }) => text), ['Switched from Home 1:10 PM']);
  // what the person set is under "Send later"
  assert.deepEqual(news({ clock: clock({ auto: false }) }), []);
  assert.deepEqual([clock({ auto: false }), clock({ auto: false, state: 'unsent' }), clock({ auto: false, state: 'limit' }), clock()].map(isOwn), [true, true, false, false]);
});

test('a choice of its own is one that says something else than the setting, now', () => {
  const settings = { autoSwitch: true, autoContinue: false } as Parameters<typeof differs>[0];
  const own = (autoSwitch: boolean | null, autoContinue: boolean | null) => differs(settings, { atLimit: { autoSwitch, autoContinue } }, ['autoSwitch', 'autoContinue']);
  assert.deepEqual([own(null, null), own(false, null), own(null, true), own(true, false)], [false, true, true, false]);
  assert.equal(differs(null, { atLimit: { autoSwitch: true, autoContinue: null } }, ['autoSwitch']), false);
});
