import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TmuxSession } from '../../../shared/api.ts';
import { sameTmuxList, stopOnlyDetaches, tmuxAttachCommand, tmuxStatusLine, tmuxView } from './tmux.ts';

const NOW = Date.parse('2026-12-02T10:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function tm(over: Partial<TmuxSession> = {}): TmuxSession {
  return { name: 'work', windows: 1, clients: 0, createdAt: ago(3_600_000), activityAt: ago(1000), cwd: '/Users/kai/code/x', command: 'zsh', sessionId: null, byTdz: false, ...over };
}

test('a row says windows, clients, folder, program and how quiet it is', () => {
  const { rows } = tmuxView([tm({ windows: 3, clients: 2, command: 'top', activityAt: ago(5 * 60_000) })], NOW, '/Users/kai');
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.windows, '3 windows');
  assert.equal(row.clients, '2 clients');
  assert.equal(row.where, '~/code/x');
  assert.equal(row.command, 'top');
  assert.equal(row.activity, 'quiet 5m');
  assert.equal(row.opens, null);
});

test('singular words, nobody attached, activity within the last minute', () => {
  const row = tmuxView([tm({ clients: 1 })], NOW, null).rows[0]!;
  assert.equal(row.windows, '1 window');
  assert.equal(row.clients, '1 client');
  assert.equal(row.where, '/Users/kai/code/x');
  assert.equal(row.activity, 'active');
  assert.equal(tmuxView([tm()], NOW, null).rows[0]!.clients, '');
  // a clock that is off, or a date tmux did not give: never "quiet -3s"
  assert.equal(tmuxView([tm({ activityAt: ago(-5000) })], NOW, null).rows[0]!.activity, 'active');
  assert.equal(tmuxView([tm({ activityAt: '' })], NOW, null).rows[0]!.activity, 'active');
});

test('listed by name like tmux ls, numbers in order', () => {
  const { rows } = tmuxView([tm({ name: 'work' }), tm({ name: '10' }), tm({ name: '2' }), tm({ name: 'api' })], NOW, null);
  assert.deepEqual(rows.map((r) => r.session.name), ['2', '10', 'api', 'work']);
});

test("TDZ's own tmux sessions that are open as TDZ sessions are kept apart; a TDZ one nobody holds is listed", () => {
  const view = tmuxView([tm({ name: 'tdz-abc', byTdz: true, sessionId: 'abc' }), tm({ name: 'tdz-old', byTdz: true }), tm({ name: 'work', sessionId: 's9' })], NOW, null);
  assert.deepEqual(view.rows.map((r) => r.session.name), ['tdz-old', 'work']);
  assert.deepEqual(view.mirrored.map((r) => r.session.name), ['tdz-abc']);
  // one a TDZ session is attached to is opened, not attached a second time
  assert.equal(view.rows[1]!.opens, 's9');
  assert.equal(view.rows[0]!.opens, null);
});

test('a tdz-… tmux session belongs to the TDZ session it is, also while its client is gone', () => {
  const known = [
    { id: 'abc', tmux: { name: 'tdz-abc', role: 'launch' as const } },
    { id: 'w1', tmux: { name: 'work', role: 'attach' as const } },
    { id: 'plain', tmux: null },
  ];
  // the server names no attached session in that moment (or for the "detached" fallback): the list still knows whose it is
  const view = tmuxView([tm({ name: 'tdz-abc', byTdz: true }), tm({ name: 'tdz-gone', byTdz: true }), tm({ name: 'work' })], NOW, null, known);
  assert.deepEqual(view.mirrored.map((r) => [r.session.name, r.opens]), [['tdz-abc', 'abc']]);
  // a tdz-… session whose TDZ session was deleted is the person's to attach; an attach-role record does not claim a tmux session the server says it is not on
  assert.deepEqual(view.rows.map((r) => [r.session.name, r.opens]), [['tdz-gone', null], ['work', null]]);
});

test('a TDZ session that is only detached from its tmux session: the row is still its own, and attaches again instead of opening', () => {
  const known = [
    { id: 'abc', tmux: { name: 'tdz-abc', role: 'launch' as const }, status: 'exited' as const, lastLine: 'detached — still running in tmux as tdz-abc (its tmux client keeps ending)' },
    { id: 'def', tmux: { name: 'tdz-def', role: 'launch' as const }, status: 'running' as const, lastLine: '> ' },
  ];
  const view = tmuxView([tm({ name: 'tdz-abc', byTdz: true }), tm({ name: 'tdz-def', byTdz: true, sessionId: 'def' }), tm({ name: 'work' })], NOW, null, known);
  assert.deepEqual(view.mirrored.map((r) => [r.session.name, r.opens, r.detached]), [['tdz-abc', 'abc', true], ['tdz-def', 'def', false]]);
  assert.deepEqual(view.rows.map((r) => [r.session.name, r.opens, r.detached]), [['work', null, false]]);
  // a list from a moment before TDZ gave up still names the session as attached: what the session itself says now counts
  assert.equal(tmuxView([tm({ name: 'tdz-abc', byTdz: true, sessionId: 'abc', clients: 1 })], NOW, null, known).mirrored[0]!.detached, true);
  // attached again: the server names it, and the row opens it like any other
  const back = tmuxView([tm({ name: 'tdz-abc', byTdz: true, sessionId: 'abc' })], NOW, null, [{ ...known[0]!, status: 'running' as const, lastLine: '' }]);
  assert.deepEqual(back.mirrored.map((r) => [r.opens, r.detached]), [['abc', false]]);
});

test('an unchanged poll is recognised', () => {
  assert.equal(sameTmuxList([tm()], [tm()]), true);
  assert.equal(sameTmuxList([tm()], [tm({ clients: 1 })]), false);
  assert.equal(sameTmuxList([tm()], []), false);
  assert.equal(sameTmuxList([], []), true);
});

test('STOP only detaches for a session attached to a tmux session that was there before', () => {
  assert.equal(stopOnlyDetaches({ tmux: { name: 'work', role: 'attach' } }), true);
  assert.equal(stopOnlyDetaches({ tmux: { name: 'tdz-abc', role: 'launch' } }), false);
  assert.equal(stopOnlyDetaches({ tmux: null }), false);
});

test('the command to reach a tmux session from a terminal', () => {
  assert.equal(tmuxAttachCommand('tdz-k3x9'), 'tmux attach -t tdz-k3x9');
  assert.equal(tmuxAttachCommand('my work'), "tmux attach -t 'my work'");
  assert.equal(tmuxAttachCommand("it's"), "tmux attach -t 'it'\\''s'");
  assert.equal(tmuxAttachCommand('$(rm -rf)'), "tmux attach -t '$(rm -rf)'");
});

test('the status line names the tmux in use, or says why there is none', () => {
  const found = { available: true, version: 'tmux 3.5a', path: '/opt/homebrew/bin/tmux', reason: null, prefix: 'C-b' };
  assert.equal(tmuxStatusLine(found), 'tmux 3.5a at /opt/homebrew/bin/tmux · prefix C-b');
  assert.equal(tmuxStatusLine({ ...found, version: '3.5a', prefix: 'C-a' }), 'tmux 3.5a at /opt/homebrew/bin/tmux · prefix C-a');
  assert.equal(tmuxStatusLine({ ...found, version: null, path: null, prefix: null }), 'tmux');
  const none = { available: false, version: null, path: null, reason: 'tmux was not found on the PATH of /bin/zsh', prefix: null };
  assert.equal(tmuxStatusLine(none), 'tmux is not available — tmux was not found on the PATH of /bin/zsh');
  assert.equal(tmuxStatusLine({ ...none, reason: null }), "tmux is not available — it was not found on your login shell's PATH");
});

test('a row that stands for a TDZ session is called what the session is called, with the tmux name in small', () => {
  const launched = (id: string, over: object) => ({ id, name: 'claude · app', named: false, title: null, tmux: { name: 'tdz-' + id, role: 'launch' as const }, ...over });
  const known = [
    launched('a', { title: 'Fix the login' }),
    launched('b', { name: 'claude · app 2' }),
    launched('c', { name: 'mine', named: true, title: 'Fix the login' }),
    { id: 'w1', name: 'tmux · work', named: false, title: null, tmux: { name: 'work', role: 'attach' as const } },
    { id: 'w2', name: 'tmux · api', named: false, title: 'Write the tests', tmux: { name: 'api', role: 'attach' as const } },
  ];
  const list = [...['a', 'b', 'c'].map((id) => tm({ name: 'tdz-' + id, byTdz: true, sessionId: id })), tm({ name: 'work', sessionId: 'w1' }), tm({ name: 'api', sessionId: 'w2' }), tm({ name: 'zed' })];
  const { rows, mirrored } = tmuxView(list, NOW, null, known);
  assert.deepEqual(mirrored.map((r) => [r.name, r.byline]), [['Fix the login', 'claude · app · tdz-a'], ['claude · app 2', 'tdz-b'], ['mine', 'tdz-c']]);
  assert.deepEqual(rows.map((r) => [r.name, r.byline]), [['Write the tests', 'api'], ['work', ''], ['zed', '']]);
});
