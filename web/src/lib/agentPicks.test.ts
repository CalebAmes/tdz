import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstPicks } from './agentPicks.ts';

const agent = (path: string, over: { liveSessions?: number; profileId?: string | null; command?: string | null } = {}) => ({ path, liveSessions: 0, profileId: null, command: null, ...over });
const paths = (list: { path: string }[]) => list.map((a) => a.path);

test('a short list is returned whole, in its order', () => {
  const list = [agent('/a'), agent('/b'), agent('/c')];
  assert.deepEqual(paths(firstPicks(list, null, 6)), ['/a', '/b', '/c']);
});

test('the likeliest are kept: selected, running, launch set, then the rest', () => {
  const list = [agent('/a'), agent('/b'), agent('/c', { profileId: 'claude' }), agent('/d'), agent('/e', { liveSessions: 2 }), agent('/f'), agent('/g', { command: 'aider' })];
  assert.deepEqual(paths(firstPicks(list, '/f', 1)), ['/f']);
  assert.deepEqual(paths(firstPicks(list, '/f', 2)), ['/e', '/f']);
  assert.deepEqual(paths(firstPicks(list, '/f', 4)), ['/c', '/e', '/f', '/g']);
  assert.deepEqual(paths(firstPicks(list, '/f', 5)), ['/a', '/c', '/e', '/f', '/g']);
});

test('the picks keep the order of the list, whatever earned them their place', () => {
  const list = [agent('/a'), agent('/b', { liveSessions: 1 }), agent('/c'), agent('/d', { profileId: 'codex' })];
  assert.deepEqual(paths(firstPicks(list, null, 3)), ['/a', '/b', '/d']);
});

test('an empty command is not a launch', () => {
  const list = [agent('/a', { command: '  ' }), agent('/b'), agent('/c', { command: 'aider' })];
  assert.deepEqual(paths(firstPicks(list, null, 1)), ['/c']);
});

test('no room means no picks', () => {
  assert.deepEqual(firstPicks([agent('/a')], null, 0), []);
});
