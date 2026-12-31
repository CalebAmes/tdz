import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionByline, sessionLabel, sessionName } from '../../../shared/session-name.ts';
import type { NamedSession } from '../../../shared/session-name.ts';

const all = (session: NamedSession) => [sessionName(session), sessionByline(session), sessionLabel(session)];

test('a typed name wins, then the title with the made-up name beside it, then the made-up name', () => {
  assert.deepEqual(all({ name: 'mine', named: true, title: 'Fix the login' }), ['mine', null, 'mine']);
  assert.deepEqual(all({ name: 'claude · app 2', named: false, title: 'Fix the login' }), ['Fix the login', 'claude · app 2', 'Fix the login (claude · app 2)']);
  assert.deepEqual(all({ name: 'claude · app', named: false, title: null }), ['claude · app', null, 'claude · app']);
  assert.deepEqual(all({ name: 'claude · app' }), ['claude · app', null, 'claude · app'], 'an older server');
});
