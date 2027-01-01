import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Session, UsageAccount, UsageReading } from '../../../shared/api.ts';
import { accountCliOf } from '../../../shared/command.ts';
import { liveIn, looksLikeSameLogin, markedAccount, presetAccount, sharedWords, signInOf, signInState } from './accounts.ts';

const account = (id: string, over: Partial<Account> = {}): Account => ({ id, cli: 'claude', name: id, color: null, folder: null, display: null, shared: false, ...over });
const claude = account('claude');
const work = account('work', { color: '#6fa8ff', folder: '/h/.claude-work', display: '~/.claude-work', shared: true });
const codex = account('codex', { cli: 'codex' });

test('an account is named only where its CLI has more than one', () => {
  assert.equal(markedAccount([claude, codex], 'claude'), null);
  assert.equal(markedAccount([claude, work, codex], 'claude'), claude);
  assert.equal(markedAccount([claude, work, codex], 'codex'), null);
  for (const id of [null, undefined, 'gone']) assert.equal(markedAccount([claude, work], id), null);
});

test('a start begins with what is kept, else the last one, else the first', () => {
  const choices = [claude, work];
  assert.equal(presetAccount(choices, [null, 'work'], 'claude'), work);
  assert.equal(presetAccount(choices, ['claude', 'work'], null), claude);
  assert.equal(presetAccount(choices, [undefined, null], 'work'), work);
  // removed since, or another CLI's
  assert.equal(presetAccount(choices, ['gone', 'codex'], 'gone'), claude);
  assert.equal(presetAccount([], [], null), null);
});

test('the command says which CLI, and the profile where the command does not', () => {
  assert.equal(accountCliOf('claude --continue', 'custom'), 'claude');
  assert.equal(accountCliOf('my-wrapper', 'claude'), 'claude');
  assert.equal(accountCliOf('codex', 'claude'), 'codex');
  assert.deepEqual(['htop', 'opencode', ''].map((command) => accountCliOf(command, 'custom')), [null, null, null]);
});

test('what is shared, in words', () => {
  assert.equal(sharedWords(['settings.json', 'skills', 'projects', 'CLAUDE.md']), 'settings, skills, conversations and instructions');
  assert.equal(sharedWords(['skills']), 'skills');
  assert.equal(sharedWords([]), '');
});

test('sign-ins are told apart from sessions', () => {
  const session = (over: Partial<Session>) => ({ account: 'work', signIn: false, status: 'running', ...over }) as Session;
  const signIn = session({ signIn: true });
  const sessions = [session({}), session({ status: 'exited' }), session({ account: 'claude' }), signIn];
  assert.equal(liveIn(sessions, 'work'), 1);
  assert.equal(signInOf(sessions, 'work'), signIn);
  assert.equal(signInOf(sessions, 'claude'), null);
  assert.equal(signInOf([session({ signIn: true, status: 'exited' })], 'work'), null);
});

test('how a sign-in went', () => {
  const usage = (over: Partial<UsageAccount>): UsageAccount => ({ id: 'work', cli: 'claude', name: 'Work', color: null, problem: null, checking: false, reading: null, ...over });
  const over = (exitCode: number, account?: UsageAccount) => signInState({ status: 'exited', exitCode }, account);
  const reading = { at: '', plan: null, limits: [], credits: null };
  assert.equal(signInState({ status: 'running', exitCode: null }, usage({ reading })), 'signing-in');
  assert.equal(over(0, usage({ checking: true })), 'reading');
  assert.equal(over(0, usage({ reading })), 'ready');
  assert.equal(over(0, usage({ problem: { kind: 'no-limits', detail: null } })), 'ready');
  assert.equal(over(1, usage({ problem: { kind: 'signed-out', detail: null } })), 'signed-out');
  assert.equal(over(0, usage({ problem: { kind: 'failed', detail: null } })), 'unknown');
  // usage is off for the CLI: its own exit code is all there is
  assert.deepEqual([over(0), over(1)], ['ready', 'signed-out']);
});

test('the same login twice shows in when its limits reset', () => {
  const reading = (...limits: [string, number, string | null][]): UsageReading => ({
    at: '', plan: null, credits: null, limits: limits.map(([name, percent, resetsAt]) => ({ name, percent, resetsAt, severity: null, active: false })),
  });
  const one = reading(['Session', 12, '2026-12-30T12:00:00Z'], ['Week', 40, '2027-01-03T08:00:00Z']);
  assert.equal(looksLikeSameLogin(one, reading(['Session', 13, '2026-12-30T12:00:30Z'], ['Week', 40, '2027-01-03T08:00:00Z'])), true);
  assert.equal(looksLikeSameLogin(one, reading(['Session', 12, '2026-12-30T14:00:00Z'], ['Week', 40, '2027-01-03T08:00:00Z'])), false);
  assert.equal(looksLikeSameLogin(one, reading(['Session', 60, '2026-12-30T12:00:00Z'], ['Week', 40, '2027-01-03T08:00:00Z'])), false);
  // nothing used yet says nothing
  assert.equal(looksLikeSameLogin(reading(['Session', 0, null]), reading(['Session', 0, null])), false);
});
