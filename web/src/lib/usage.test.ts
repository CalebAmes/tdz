import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UsageAccount, UsageLimit } from '../../../shared/api.ts';
import { creditsWords, leadingLimit, limitTone, percentText, problemWords, resetTime, resetWords, summaryLine, summaryOf } from './usage.ts';

// a Wednesday at noon on this machine's clock, so the words are the same in every time zone
const NOW = new Date(2026, 11, 30, 12, 0).getTime();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (ms: number) => new Date(ms).toISOString();

const limit = (percent: number | null, over: Partial<UsageLimit> = {}): UsageLimit => ({ name: 'Week', percent, resetsAt: at(NOW + 2 * HOUR), severity: null, active: false, ...over });
const account = (limits: UsageLimit[] | null, over: Partial<UsageAccount> = {}, readAt = NOW): UsageAccount => ({
  id: 'a', cli: 'claude', name: 'Claude', color: null, problem: null, checking: false, reading: limits && { at: at(readAt), plan: null, limits, credits: null }, ...over,
});

test('the limit the CLI marks stands for the account, else the fullest', () => {
  const reading = (...limits: UsageLimit[]) => account(limits).reading!;
  assert.equal(leadingLimit(reading(limit(10, { active: true }), limit(90)), NOW)?.percent, 10);
  assert.equal(leadingLimit(reading(limit(10), limit(90), limit(null)), NOW)?.percent, 90);
  // what has reset says nothing about now
  assert.equal(leadingLimit(reading(limit(99, { resetsAt: at(NOW - 1) }), limit(30)), NOW)?.percent, 30);
  assert.equal(leadingLimit(reading(), NOW), null);
});

test('percents: whole ones, a dash when unknown, 100 only when all is used', () => {
  assert.deepEqual([null, 0, 0.4, 41.6, 99.7, 100, 104].map(percentText), ['-', '0%', '0%', '42%', '99%', '100%', '104%']);
});

test('how loud a limit is follows the CLI, and the percent where the CLI says nothing', () => {
  assert.deepEqual([79, 80, 94, 95].map((p) => limitTone(limit(p), NOW)), ['plain', 'warn', 'warn', 'high']);
  assert.deepEqual((['normal', 'warning', 'critical'] as const).map((severity) => limitTone(limit(85, { severity }), NOW)), ['plain', 'warn', 'high']);
  assert.equal(limitTone(limit(99, { severity: 'critical', resetsAt: at(NOW) }), NOW), 'plain');
});

test('reset times in words', () => {
  const words = (ms: number) => resetTime(at(NOW + ms), NOW).text;
  assert.deepEqual([20_000, 42 * MINUTE, 2 * HOUR, 2 * HOUR + 10 * MINUTE, 23.99 * HOUR].map(words), ['1m', '42m', '2h', '2h 10m', '23h 59m']);
  assert.equal(words(36 * HOUR), 'Fri 12 AM');
  assert.equal(words(24 * HOUR), 'Thu 12 PM');
  assert.equal(words(50.5 * HOUR), 'Fri 2:30 PM');
  assert.equal(words(7 * 24 * HOUR), 'Jan 6, 12 PM');
  assert.deepEqual([at(NOW + HOUR), at(NOW + 36 * HOUR), at(NOW - 1), null].map((resetsAt) => resetWords(limit(1, { resetsAt }), NOW)), ['resets in 1h', 'resets Fri 12 AM', 'has reset', '']);
});

test('an account in one line: every state', () => {
  const line = (a: UsageAccount) => {
    const { figure, note, tone, stale } = summaryOf(a, NOW);
    return [figure, note, tone, stale];
  };
  assert.deepEqual(line(account([limit(42)])), ['42%', '', 'plain', false]);
  assert.deepEqual(line(account([limit(84)])), ['84%', 'in 2h', 'warn', false]);
  assert.deepEqual(line(account([limit(84)], {}, NOW - 41 * MINUTE)), ['84%', '41m old', 'warn', true]);
  assert.deepEqual(line(account([limit(84, { resetsAt: at(NOW - 1) })])), ['-', 'has reset', 'plain', false]);
  assert.deepEqual(line(account([limit(null, { resetsAt: null })])), ['-', '', 'plain', false]);
  assert.deepEqual(line(account([])), ['-', 'no limits', 'plain', false]);
  assert.deepEqual(line(account(null)), ['-', 'reading', 'plain', false]);
  const kinds = ['not-found', 'signed-out', 'no-limits', 'failed'] as const;
  assert.deepEqual(kinds.map((kind) => summaryOf(account(null, { problem: { kind, detail: null } }), NOW).note), ['not found', 'not signed in', 'no limits', 'not read']);
  assert.equal(summaryOf(account([limit(84)], {}, NOW - 3 * HOUR), NOW).words, 'Claude 84%, resets in 2h, 3h old');
  assert.equal(summaryOf(account(null, { problem: { kind: 'signed-out', detail: null } }), NOW).words, 'Claude not signed in');
});

test('a short line has every account while there are two, else the fullest of each CLI', () => {
  const accounts = [account([limit(12)]), account([limit(70)], { name: 'Second' }), account(null, { cli: 'codex', name: 'Codex' }), account([limit(3)], { cli: 'codex', name: 'Other' })];
  const line = (some: UsageAccount[]) => summaryLine(some, NOW).map((s) => [s.cli, s.name, s.figure]);
  assert.deepEqual(line(accounts.slice(0, 2)), [['claude', 'Claude', '12%'], ['claude', 'Second', '70%']]);
  assert.deepEqual(line(accounts), [['claude', 'Second', '70%'], ['codex', 'Other', '3%']]);
});

test('problems and credits as sentences', () => {
  assert.equal(problemWords(account([])), null);
  assert.equal(problemWords(account(null, { cli: 'codex', problem: { kind: 'failed', detail: 'did not answer within 25 s' } })), 'Could not read it. Codex did not answer within 25 s.');
  assert.equal(problemWords(account(null, { problem: { kind: 'signed-out', detail: null } })), 'Not signed in.');
  assert.equal(creditsWords({ kind: 'spent', amount: 320, cap: 2000, currency: 'USD' }), 'Paid use: $3.20 of $20.00');
  assert.equal(creditsWords({ kind: 'spent', amount: 500, cap: null, currency: 'JPY' }), 'Paid use: ¥500');
  assert.equal(creditsWords({ kind: 'left', amount: '12.50', unlimited: false }), 'Credits left: 12.50');
});
