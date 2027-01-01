import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Session } from '../../../shared/api.ts';
import { shortProblem, switchLine, switchOffer } from './switching.ts';

const account = (id: string, cli: 'claude' | 'codex' = 'claude'): Account => ({ id, cli, name: id, color: null, folder: null, display: null, shared: true });
const session = (more: Partial<Session> = {}) => ({ id: 's', status: 'running', account: 'a', signIn: false, tmux: null, switching: null, ...more }) as Session;

test('offered on a running Claude session, when there is another account to go to', () => {
  const two = [account('a'), account('b'), account('c', 'codex')];
  assert.equal(switchOffer(session(), two), 'yes');
  assert.equal(switchOffer(session({ tmux: { name: 'tdz-s', role: 'launch' } }), two), 'yes');
  assert.equal(switchOffer(session(), [account('a'), account('c', 'codex')]), null);
  for (const more of [{ status: 'exited' as const }, { signIn: true }, { account: null }, { account: 'c' }]) assert.equal(switchOffer(session(more), two), null);
  assert.equal(switchOffer(session({ account: null, tmux: { name: 'mine', role: 'attach' } }), two), 'attached');
});

test('says what stops, by name where Claude gave names, and never that nothing does', () => {
  const unnamed = 'Claude restarts with this conversation. Background tasks and unsent text are lost.';
  assert.equal(switchLine({ fresh: false, background: null }), unnamed);
  assert.equal(switchLine({ fresh: false, background: [] }), unnamed);
  assert.equal(switchLine({ fresh: false, background: ['npm run dev', 'subagent: review'] }), 'Claude restarts with this conversation. This stops: npm run dev, subagent: review. Unsent text is lost.');
  assert.equal(switchLine({ fresh: true, background: null }), 'Claude restarts. Unsent text is lost.');
});

test('shortens what the server says stands in the way, and keeps what it does not know', () => {
  assert.equal(shortProblem('Send it one message first. TDZ does not know yet which conversation it is in.'), 'Send it one message first');
  assert.equal(shortProblem('Work keeps its conversations to itself.'), "Doesn't share conversations");
  assert.equal(shortProblem('Its folder is gone: ~/code/site'), 'Folder is gone');
  assert.equal(shortProblem('tmux did not answer.'), 'tmux did not answer');
});
