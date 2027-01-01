import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Account, Session, SwitchCheck } from '../../../shared/api.ts';
import { backgroundWords, switchLines, switchOffer } from './switching.ts';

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

test('never claims that nothing runs in the background', () => {
  assert.match(backgroundWords(null), /cannot tell/);
  assert.match(backgroundWords([]), /there may be some/);
  assert.match(backgroundWords(['npm run dev', 'subagent: review']), /: npm run dev, subagent: review\.$/);
});

test('a conversation with nothing in it is not said to go anywhere', () => {
  const check: SwitchCheck = { problem: null, working: false, background: [], fresh: false, accounts: [] };
  assert.match(switchLines(check, 'Work').join(' '), /whole conversation goes to that account/);
  assert.doesNotMatch(switchLines({ ...check, fresh: true }, 'Work').join(' '), /whole conversation|copy/);
});
